// od_replay: run the market maker over a recorded journal, as fast as possible.
//
//   od_replay --journal data/btc.odj --config examples/mm_btc.json
//   od_replay --journal data/btc.odj --config a.json --config b.json   compare configs
//   od_replay ... --json out.json   also write the summary tables as JSON (Research page)
//   od_replay ... --status-out s.json   the first config's final market maker status (UI fixture)
//
// The engine sees exactly what it would have seen live: the same events in the
// same order, and a clock that is the recorded receive time of each event.
// Surface refits run synchronously at the moment they are requested, so a replay
// is deterministic: same journal + same config = same fills, every time.
//
// What a replay can't reproduce: our orders never existed in the real book, so the
// market didn't react to them. Fills come from the queue model (see SimGateway).

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <memory>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>
#include <vector>

#include "od/journal.hpp"
#include "od/mm_engine.hpp"
#include "od/surface.hpp"

namespace {

struct Result {
    std::string config;
    std::uint64_t events = 0;
    double wall_s = 0, sim_s = 0;
    od::MmStats stats;
    std::uint64_t fills = 0;
    double volume = 0, pnl = 0, fees = 0;
    nlohmann::json status;  // the engine's status_json() at the end, before the final cancel
};

Result run(const std::string& journal_path, const std::string& config_path, bool verbose,
           int status_ms) {
    od::journal::Reader j(journal_path);
    const auto cfg = od::load_mm_config(config_path);
    od::SimGateway gw;
    std::FILE* out = verbose ? stdout : std::fopen("/dev/null", "w");

    std::unique_ptr<od::MarketMaker> mm;
    mm = std::make_unique<od::MarketMaker>(
        cfg, j.instruments(), j.currency(), gw, &gw,
        [&mm](od::OptionChain chain) {
            const auto fits = od::build_surface(chain);
            mm->set_view(std::make_shared<const od::MarketView>(od::MarketView::build(chain, fits)));
        },
        out, status_ms);

    Result r;
    r.config = config_path;
    const auto wall0 = std::chrono::steady_clock::now();
    od::journal::Event e;
    std::int64_t first_ts = 0, last_ts = 0;
    auto tick = [&](std::int64_t ts) { mm->on_timer(od::Clock::time_point(std::chrono::nanoseconds(ts))); };
    while (j.next(e)) {
        // Everything recorded at one instant (e.g. the opening snapshot) is applied
        // before the clock moves, as it would have been live.
        if (first_ts == 0) first_ts = e.ts_ns;
        else if (e.ts_ns != last_ts) tick(last_ts);
        last_ts = e.ts_ns;
        if (e.type == od::journal::RecordType::Ticker) mm->on_ticker(e.ticker);
        else mm->on_trade(e.trade);
        ++r.events;
    }
    if (r.events > 0) tick(last_ts);
    r.status = mm->status_json();
    mm->finish();
    r.wall_s = std::chrono::duration<double>(std::chrono::steady_clock::now() - wall0).count();
    r.sim_s = (last_ts - first_ts) / 1e9;
    r.stats = mm->stats();
    r.fills = mm->orders().fills();
    r.volume = mm->orders().volume();
    r.pnl = mm->pnl_coin();
    r.fees = mm->orders().fees_paid();
    if (!verbose) std::fclose(out);
    if (j.truncated()) std::fprintf(stderr, "note: journal ends in a truncated record (ignored)\n");
    return r;
}

std::string base_name(const std::string& path) {
    const auto slash = path.find_last_of('/');
    return slash == std::string::npos ? path : path.substr(slash + 1);
}

// The two summary tables printed by main(), one object per config, in the same units
// (shares as fractions, not %).
nlohmann::json results_json(const std::string& journal, const std::vector<Result>& results) {
    auto runs = nlohmann::json::array();
    for (const auto& r : results) {
        const auto& s = r.stats;
        runs.push_back({{"config", base_name(r.config)},
                        {"events", r.events},
                        {"sim_s", r.sim_s},
                        {"trades_quoted", s.trades_quoted},
                        {"trades_at_quote", s.trades_at_quote},
                        {"fills", r.fills},
                        {"volume", r.volume},
                        {"pnl_coin", r.pnl},
                        {"fees_coin", r.fees},
                        {"edge_at_fill_vol", s.edge_qty > 0 ? s.edge_vol_qty / s.edge_qty : 0.0},
                        {"markout_5s_vol", s.mark_qty[1] > 0 ? s.mark_vol_qty[1] / s.mark_qty[1] : 0.0},
                        {"quotes_up", s.quotes_up()},
                        {"off_target_vol", s.avg_off_target_vol()},
                        {"too_generous", s.adverse_share()},
                        {"deferred", s.deferred},
                        {"requests", s.requests},
                        {"short_dated_share", s.short_dated_share()}});
    }
    return {{"journal", base_name(journal)}, {"runs", runs}};
}

}  // namespace

int main(int argc, char** argv) {
    std::string journal;
    std::vector<std::string> configs;
    std::string json_out;
    std::string status_out;
    int status_ms = 60000;
    bool quiet = false;
    for (int i = 1; i < argc; ++i) {
        const std::string f = argv[i];
        if (f == "--quiet") quiet = true;
        else if (i + 1 >= argc) break;
        else if (f == "--journal") journal = argv[++i];
        else if (f == "--config") configs.push_back(argv[++i]);
        else if (f == "--status-ms") status_ms = std::atoi(argv[++i]);
        else if (f == "--json") json_out = argv[++i];
        else if (f == "--status-out") status_out = argv[++i];
    }
    if (journal.empty() || configs.empty()) {
        std::puts("usage: od_replay --journal FILE --config FILE [--config FILE ...] [--status-ms N] [--quiet]\n"
                  "                 [--json OUT] [--status-out OUT]");
        return 2;
    }
    try {
        std::vector<Result> results;
        for (const auto& c : configs) {
            if (!quiet) std::printf("=== %s\n", c.c_str());
            results.push_back(run(journal, c, !quiet, status_ms));
        }
        std::printf("\n%-18s %8s %6s %7s %7s %6s %7s %10s %9s %13s %13s\n", "config", "events",
                    "x real", "trades", "at_px", "fills", "volume", "pnl(coin)", "fees", "edge@fill",
                    "markout 5s");
        for (const auto& r : results) {
            const auto& s = r.stats;
            const double edge = s.edge_qty > 0 ? s.edge_vol_qty / s.edge_qty : 0.0;
            const double m5 = s.mark_qty[1] > 0 ? s.mark_vol_qty[1] / s.mark_qty[1] : 0.0;
            const std::string name = base_name(r.config);
            std::printf("%-18s %8llu %6.0f %7llu %7llu %6llu %7.1f %+10.5f %9.5f %+9.2f vol %+9.2f vol\n",
                        name.c_str(), static_cast<unsigned long long>(r.events),
                        r.wall_s > 0 ? r.sim_s / r.wall_s : 0.0,
                        static_cast<unsigned long long>(s.trades_quoted),
                        static_cast<unsigned long long>(s.trades_at_quote),
                        static_cast<unsigned long long>(r.fills), r.volume, r.pnl, r.fees, edge, m5);
        }
        std::printf("\ntrades = public trades in quoted instruments; at_px = at one of our resting prices\n");

        std::printf("\n%-18s %10s %16s %14s %10s %10s %16s\n", "quote quality", "quotes up",
                    "off target (vol)", "too generous", "deferred", "requests", "to <2-day opts");
        for (const auto& r : results) {
            const auto& s = r.stats;
            const std::string name = base_name(r.config);
            std::printf("%-18s %9.1f%% %16.2f %13.1f%% %10llu %10llu %15.1f%%\n", name.c_str(),
                        100 * s.quotes_up(), s.avg_off_target_vol(), 100 * s.adverse_share(),
                        static_cast<unsigned long long>(s.deferred),
                        static_cast<unsigned long long>(s.requests), 100 * s.short_dated_share());
        }
        std::printf("\nsampled every requote over every side we want to show: share with a quote up, average\n"
                    "distance of the resting price from the wanted one, share resting on the generous side\n");
        if (!json_out.empty()) {
            std::ofstream f(json_out);
            f << results_json(journal, results).dump(1) << "\n";
            if (!f) throw std::runtime_error("can't write " + json_out);
        }
        if (!status_out.empty()) {
            std::ofstream f(status_out);
            f << results.front().status.dump(1) << "\n";
            if (!f) throw std::runtime_error("can't write " + status_out);
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "error: %s\n", e.what());
        return 1;
    }
    return 0;
}
