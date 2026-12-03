#include <gtest/gtest.h>

#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <vector>

#include "od/mm_engine.hpp"
#include "od/surface.hpp"

namespace {

constexpr std::int64_t kBaseMs = 1'790'000'000'000;           // exchange clock at start
constexpr std::int64_t kExpiryMs = kBaseMs + 30LL * 86'400'000;  // 30 days out
constexpr double kF = 80000.0;

struct Market {
    od::InstrumentTable table;
    std::vector<od::TickerUpdate> quotes;  // one per instrument
};

// One expiry, puts and calls 70k..90k, priced off a smile, one tick either side of theo.
Market make_market() {
    Market m;
    const double T = 30.0 / 365.0;
    for (int K = 70000; K <= 90000; K += 2000) {
        for (auto type : {od::OptionType::Put, od::OptionType::Call}) {
            const std::string name = "BTC-9NOV26-" + std::to_string(K) + (type == od::OptionType::Put ? "-P" : "-C");
            const auto id = m.table.add({name, kExpiryMs, double(K), type});
            const double k = std::log(K / kF);
            const double iv = 0.45 + 0.6 * k * k - 0.1 * k;
            const double theo = od::usd_to_coin(od::black76_price(type, kF, K, T, iv), kF);
            od::TickerUpdate u;
            u.instrument = id;
            u.bid = od::round_to_tick(theo - od::option_tick(theo), true);
            u.ask = od::round_to_tick(theo + od::option_tick(theo), false);
            u.bid_amount = u.ask_amount = 5.0;
            u.mark = theo;
            u.mark_iv = iv;
            u.underlying = u.index_price = kF;
            m.quotes.push_back(u);
        }
    }
    return m;
}

od::MmConfig config(double expiry_vega_limit = 0.0) {
    od::MmConfig c;
    c.limits.max_abs_vega_per_expiry_usd = expiry_vega_limit;
    c.expiries = {"9NOV26"};
    c.max_moneyness = 0.15;
    c.quote.half_spread_vol = 0.004;
    return c;
}

struct Outcome {
    std::uint64_t fills = 0, trades_quoted = 0, trades_at_quote = 0;
    double volume = 0, pnl = 0, edge = 0;
    std::size_t quoted = 0;
    double max_abs_expiry_vega = 0;  // final, USD per vol point
};

// The engine on the simulated exchange with synchronous refits, driven 100 ms at a
// time: the whole book every step, and every 5 s a seller hits the bid of each put,
// with enough size to get through the displayed queue.
struct Rig {
    Market m = make_market();
    od::SimGateway gw;
    std::FILE* sink = std::fopen("/dev/null", "w");
    std::unique_ptr<od::MarketMaker> mm;

    explicit Rig(od::MmConfig cfg) {
        mm = std::make_unique<od::MarketMaker>(
            std::move(cfg), m.table, "BTC", gw, &gw,
            [this](od::OptionChain chain) {
                const auto fits = od::build_surface(chain);
                mm->set_view(std::make_shared<const od::MarketView>(od::MarketView::build(chain, fits)));
            },
            sink, 0);
    }
    ~Rig() { std::fclose(sink); }
    Rig(const Rig&) = delete;
    Rig& operator=(const Rig&) = delete;

    void step(int step) {
        const std::int64_t ns = 1'000'000'000'000 + step * 100'000'000LL;  // steady clock, arbitrary origin
        for (auto u : m.quotes) {
            u.exch_ts_ms = kBaseMs + step * 100;
            u.recv_ns = ns;
            mm->on_ticker(u);
        }
        if (step > 0 && step % 50 == 0) {
            for (const auto& u : m.quotes) {
                if (m.table[u.instrument].type != od::OptionType::Put) continue;
                od::TradeUpdate t;
                t.instrument = u.instrument;
                t.taker_buy = 0;
                t.price = u.bid;
                t.amount = 20.0;
                t.exch_ts_ms = kBaseMs + step * 100;
                mm->on_trade(t);
            }
        }
        mm->on_timer(od::Clock::time_point(std::chrono::nanoseconds(ns)));
    }
    void run(int from, int to) {
        for (int s = from; s <= to; ++s) step(s);
    }
};

// 60 simulated seconds.
Outcome run_once(double expiry_vega_limit = 0.0) {
    Rig rig(config(expiry_vega_limit));
    rig.run(0, 600);
    auto& mm = rig.mm;
    mm->finish();

    Outcome o;
    o.fills = mm->orders().fills();
    o.volume = mm->orders().volume();
    o.pnl = mm->pnl_coin();
    o.trades_quoted = mm->stats().trades_quoted;
    o.trades_at_quote = mm->stats().trades_at_quote;
    o.edge = mm->stats().edge_vol_qty;
    o.quoted = mm->quoted();
    // Value the final book the way the engine's risk does.
    const auto pf = mm->orders().portfolio();
    const auto chain = mm->book().to_chain("BTC");
    const auto view = od::MarketView::build(chain, od::build_surface(chain));
    for (const auto& [_, v] : od::compute_risk(pf, view).vega_by_expiry)
        o.max_abs_expiry_vega = std::max(o.max_abs_expiry_vega, std::abs(v));
    return o;
}

}  // namespace

TEST(MmEngine, QuotesSelectedInstrumentsAndFillsFromTrades) {
    const auto o = run_once();
    EXPECT_GT(o.quoted, 5u);         // OTM options within 15% moneyness
    EXPECT_GT(o.trades_quoted, 0u);  // the engine saw trades in what it quotes
    EXPECT_GT(o.fills, 0u);          // and the queue model turned some into fills
    EXPECT_GT(o.volume, 0.0);
}

// The whole point of replay: same inputs, same decisions, bit for bit.
TEST(MmEngine, ReplayIsDeterministic) {
    const auto a = run_once();
    const auto b = run_once();
    EXPECT_EQ(a.fills, b.fills);
    EXPECT_EQ(a.trades_at_quote, b.trades_at_quote);
    EXPECT_EQ(a.volume, b.volume);
    EXPECT_EQ(a.pnl, b.pnl);
    EXPECT_EQ(a.edge, b.edge);
}

// Sellers keep hitting the put bids, so the book accumulates long vega in the one
// expiry. With a per-expiry limit the engine stops adding once the worst case
// (position plus resting orders) would breach it.
TEST(MmEngine, PerExpiryVegaLimitBoundsTheBook) {
    const auto free_run = run_once(0.0);
    const auto limited = run_once(150.0);
    EXPECT_GT(free_run.max_abs_expiry_vega, 150.0);  // without a limit it grows past it
    EXPECT_GT(limited.fills, 0u);
    EXPECT_LE(limited.max_abs_expiry_vega, 150.0 * 1.05);  // 5%: theo vs fitted-smile vega
    EXPECT_LT(limited.volume, free_run.volume);
}

// --- Flow prior -----------------------------------------------------------------

TEST(FlowPrior, BucketLookupIncludingOpenEnds) {
    od::FlowPrior p;
    p.days_edges = {0, 1, 2};          // [0,1) [1,2) [2,inf)
    p.moneyness_edges = {0, 0.02};     // [0,0.02) [0.02,inf)
    p.rate_per_min = {{0.15, 0.003}, {0.14, 0.002}, {0.01, 0.001}};
    EXPECT_DOUBLE_EQ(p.rate(0.5, 0.01), 0.15);
    EXPECT_DOUBLE_EQ(p.rate(1.0, 0.01), 0.14);   // lower edge belongs to the bucket
    EXPECT_DOUBLE_EQ(p.rate(1.5, 0.05), 0.002);
    EXPECT_DOUBLE_EQ(p.rate(400, 0.9), 0.001);   // open-ended last buckets
    EXPECT_DOUBLE_EQ(od::FlowPrior{}.rate(1, 0.01), 0.0);  // no prior: zero
}

TEST(FlowPrior, LoadsTheFileJournalStatsWrites) {
    const auto path = (std::filesystem::temp_directory_path() / "od_flow_prior_test.json").string();
    {
        std::ofstream f(path);
        f << R"({"days_edges": [0, 1, null], "moneyness_edges": [0, 0.02, null],
                 "rate_per_min": [[0.15, 0.003], [0.01, 0.001]]})";
    }
    const auto p = od::load_flow_prior(path);
    EXPECT_EQ(p.days_edges.size(), 2u);
    EXPECT_DOUBLE_EQ(p.rate(0.2, 0.0), 0.15);
    EXPECT_DOUBLE_EQ(p.rate(3.0, 0.5), 0.001);

    {
        std::ofstream f(path);  // rows don't match the edges
        f << R"({"days_edges": [0, 1, null], "moneyness_edges": [0, null], "rate_per_min": [[0.1]]})";
    }
    EXPECT_THROW(od::load_flow_prior(path), std::runtime_error);
    std::filesystem::remove(path);
}

// --- Status and control ---------------------------------------------------------

TEST(MmControl, StatusReportsQuotesPositionsAndFillsWithMarkouts) {
    Rig rig(config());
    rig.run(0, 600);
    const auto s = rig.mm->status_json();
    EXPECT_EQ(s["type"], "mm_status");
    EXPECT_TRUE(s["ready"].get<bool>());
    EXPECT_FALSE(s["killed"].get<bool>());
    EXPECT_TRUE(s["index"].is_number());
    EXPECT_TRUE(s["pnl"]["usd"].is_number());

    ASSERT_EQ(s["quotes"].size(), rig.mm->quoted());
    for (const auto& q : s["quotes"]) {
        EXPECT_GT(q["theo"].get<double>(), 0.0);
        EXPECT_GT(q["vega_coin"].get<double>(), 0.0);
    }
    EXPECT_FALSE(s["positions"].empty());  // sellers hit our put bids

    // Every option fill is listed (fewer than kRecentFills here); hedge fills in the
    // perpetual are not, so the contracts add up to the option volume.
    const auto& fills = s["fills"];
    ASSERT_FALSE(fills.empty());
    double qty = 0;
    for (const auto& f : fills) {
        qty += f["qty"].get<double>();
        for (const auto& m : f["mark_vol"]) EXPECT_TRUE(m.is_number());  // all settled by now
    }
    EXPECT_DOUBLE_EQ(qty, rig.mm->orders().volume());
    EXPECT_EQ(fills.front()["side"], "buy");
    EXPECT_TRUE(s["quality"]["markouts"][0]["vol"].is_number());
}

// Mark-outs arrive 1, 5 and 30 s after the fill; until then they are null.
TEST(MmControl, MarkoutsAreNullUntilTheySettle) {
    Rig rig(config());
    rig.run(0, 52);  // first fills at 5.0 s
    auto s = rig.mm->status_json();
    ASSERT_FALSE(s["fills"].empty());
    for (const auto& m : s["fills"][0]["mark_vol"]) EXPECT_TRUE(m.is_null());
    rig.run(53, 100);  // 10 s: the 1 s and 5 s mark-outs are in, the 30 s one isn't
    s = rig.mm->status_json();
    EXPECT_TRUE(s["fills"][0]["mark_vol"][0].is_number());
    EXPECT_TRUE(s["fills"][0]["mark_vol"][1].is_number());
    EXPECT_TRUE(s["fills"][0]["mark_vol"][2].is_null());
}

TEST(MmControl, SetIsRangeCheckedAllOrNothingAndCappedByTheRiskGate) {
    Rig rig(config());
    auto& mm = *rig.mm;
    const auto before = mm.params_json();
    auto set = [&](nlohmann::json params) { return mm.apply_command({{"cmd", "set"}, {"params", params}}); };

    // size above the gate's max_order_qty (1.0): refused, and the valid key in the
    // same command is not applied either.
    auto r = set({{"half_spread_vol", 0.02}, {"size", 5.0}});
    EXPECT_FALSE(r["ok"].get<bool>());
    EXPECT_EQ(mm.params_json(), before);

    EXPECT_FALSE(set({{"max_position", 10.0}})["ok"].get<bool>());   // above the gate's 3.0
    EXPECT_FALSE(set({{"half_spread_vol", -1.0}})["ok"].get<bool>());
    EXPECT_FALSE(set({{"requote_ms", 10}})["ok"].get<bool>());
    EXPECT_FALSE(set({{"requote_ms", 250.5}})["ok"].get<bool>());
    EXPECT_FALSE(set({{"allocate_requests", "yes"}})["ok"].get<bool>());
    EXPECT_FALSE(set({{"max_abs_vega_usd", 1e9}})["ok"].get<bool>());  // limits aren't tunable
    EXPECT_FALSE(set(nlohmann::json::object())["ok"].get<bool>());
    EXPECT_EQ(mm.params_json(), before);

    r = set({{"half_spread_vol", 0.02}, {"size", 1.0}, {"requote_ms", 500}, {"allocate_requests", false}});
    ASSERT_TRUE(r["ok"].get<bool>()) << r.dump();
    EXPECT_DOUBLE_EQ(r["params"]["half_spread_vol"].get<double>(), 0.02);
    EXPECT_DOUBLE_EQ(mm.params_json()["size"].get<double>(), 1.0);
    EXPECT_EQ(mm.params_json()["requote_ms"], 500);
    EXPECT_EQ(mm.params_json()["allocate_requests"], false);
}

TEST(MmControl, UnknownAndMalformedCommandsAreRefused) {
    Rig rig(config());
    EXPECT_FALSE(rig.mm->apply_command({{"cmd", "launch"}})["ok"].get<bool>());
    EXPECT_FALSE(rig.mm->apply_command({{"nocmd", 1}})["ok"].get<bool>());
    EXPECT_FALSE(rig.mm->apply_command(nlohmann::json::array())["ok"].get<bool>());
    const auto r = rig.mm->apply_command({{"cmd", "status"}});
    EXPECT_TRUE(r["ok"].get<bool>());
    EXPECT_EQ(r["status"]["type"], "mm_status");
}

TEST(MmControl, KillCancelsEverythingAndStopsQuoting) {
    Rig rig(config());
    rig.run(0, 100);
    ASSERT_FALSE(rig.mm->orders().live_orders().empty());
    EXPECT_TRUE(rig.mm->apply_command({{"cmd", "kill"}})["ok"].get<bool>());
    rig.run(101, 300);
    const auto s = rig.mm->status_json();
    EXPECT_TRUE(s["killed"].get<bool>());
    EXPECT_EQ(s["orders"]["live"], 0);
    for (const auto& q : s["quotes"]) {
        EXPECT_TRUE(q["our_bid"].is_null());
        EXPECT_TRUE(q["our_ask"].is_null());
    }
}

// A wider spread, set live, is what the engine then quotes.
TEST(MmControl, LiveTuningChangesTheQuotes) {
    Rig rig(config());
    rig.run(0, 40);
    // At the money, where a tick is a small fraction of a vol point.
    auto atm_bid_edge = [&] {
        const auto s = rig.mm->status_json();  // not a temporary: the loop reads into it
        for (const auto& q : s["quotes"])
            if (q["instrument"] == "BTC-9NOV26-80000-C" && q["our_bid"].is_number())
                return (q["theo"].get<double>() - q["our_bid"].get<double>()) / q["vega_coin"].get<double>();
        return -1.0;
    };
    const double narrow = atm_bid_edge();
    ASSERT_GT(narrow, 0.0);
    ASSERT_LT(narrow, 1.0);  // half_spread_vol 0.004: 0.4 vol points
    ASSERT_TRUE(rig.mm->apply_command({{"cmd", "set"}, {"params", {{"half_spread_vol", 0.03}}}})["ok"].get<bool>());
    rig.run(41, 80);
    EXPECT_GT(atm_bid_edge(), 2.5);  // about 3 vol points
}
