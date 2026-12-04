#include <gtest/gtest.h>
#include <sys/stat.h>
#include <unistd.h>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <thread>

#include "od/mm_control.hpp"

namespace fs = std::filesystem;
using nlohmann::json;
namespace ctl = od::mmctl;

namespace {

struct TempDir {
    fs::path path;
    explicit TempDir(const char* tag)
        : path(fs::temp_directory_path() / ("od_mmctl_" + std::to_string(::getpid()) + "_" + tag)) {
        fs::remove_all(path);
        fs::create_directories(path);
    }
    ~TempDir() { fs::remove_all(path); }
};

void write(const fs::path& p, const std::string& text) {
    fs::create_directories(p.parent_path());
    std::ofstream(p) << text;
}

// A stand-in for od_mm: a copy of /bin/sh named od_mm (interrupt_od_mm checks the
// executable's name), running a script that prints its arguments, exits 0 on
// SIGINT, or exits 3 at once if its first argument is "fail".
struct FakeOdMm {
    fs::path bin, script;
};
FakeOdMm fake_od_mm(const fs::path& dir) {
    FakeOdMm f{dir / "od_mm", dir / "fake.sh"};
    fs::copy_file("/bin/sh", f.bin);
    fs::permissions(f.bin, fs::perms::owner_all);
    write(f.script,
          "echo \"args: $*\"\n"
          "[ \"$1\" = fail ] && { echo 'error: bad config'; exit 3; }\n"
          "trap 'echo stopped; exit 0' INT\n"
          "while :; do sleep 0.05; done\n");
    return f;
}

template <class F>
bool eventually(F f) {
    for (int i = 0; i < 100; ++i) {
        if (f()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    return false;
}

}  // namespace

TEST(MmPresets, ListsBuiltInsThenTheUsersAndChecksEachWithTheEngine) {
    TempDir d("list");
    write(d.path / "examples/mm_btc.json", R"({"half_spread_vol": 0.015})");
    write(d.path / "examples/portfolio_btc.json", "{}");  // not a preset: no mm_ prefix
    write(d.path / "examples/mm_broken.json", R"({"flow_prior": "missing.json"})");
    write(d.path / "user/wide.json", R"({"quote": {"half_spread_vol": 0.03}})");

    const auto list = ctl::list_presets((d.path / "examples").string(), (d.path / "user").string());
    ASSERT_EQ(list.size(), 3u);
    EXPECT_EQ(list[0].id, "builtin:mm_broken");
    EXPECT_EQ(list[1].id, "builtin:mm_btc");
    EXPECT_EQ(list[2].id, "user:wide");
    EXPECT_FALSE(list[2].builtin);

    const auto j = ctl::presets_json((d.path / "examples").string(), (d.path / "user").string());
    EXPECT_FALSE(j[0]["ok"].get<bool>());  // its flow prior doesn't exist
    EXPECT_NE(j[0]["error"].get<std::string>().find("missing.json"), std::string::npos);
    EXPECT_TRUE(j[1]["ok"].get<bool>());
    EXPECT_EQ(j[2]["config"]["quote"]["half_spread_vol"], 0.03);

    EXPECT_TRUE(ctl::find_preset((d.path / "examples").string(), (d.path / "user").string(), "user:wide"));
    EXPECT_FALSE(ctl::find_preset((d.path / "examples").string(), (d.path / "user").string(), "../etc/passwd"));
}

TEST(MmPresets, SaveChecksTheNameAndTheConfigAndKeepsTheFlowPriorReachable) {
    TempDir d("save");
    write(d.path / "data/prior.json",
          R"({"days_edges": [0, null], "moneyness_edges": [0, null], "rate_per_min": [[0.1]]})");
    write(d.path / "examples/mm_btc.json", R"({"flow_prior": "../data/prior.json"})");
    const auto user = (d.path / "user").string();
    const auto base = (d.path / "examples").string();
    const json cfg{{"flow_prior", "../data/prior.json"}, {"quote", {{"half_spread_vol", 0.02}}}};

    EXPECT_THROW(ctl::save_preset(user, "../evil", cfg, base, false), std::invalid_argument);
    EXPECT_THROW(ctl::save_preset(user, "", cfg, base, false), std::invalid_argument);
    EXPECT_THROW(ctl::save_preset(user, "arr", json::array(), base, false), std::invalid_argument);
    EXPECT_THROW(ctl::save_preset(user, "bad", json{{"flow_prior", "nope.json"}}, base, false), std::invalid_argument);
    EXPECT_FALSE(fs::exists(d.path / "user/bad.json"));  // refused configs leave nothing behind

    const auto p = ctl::save_preset(user, "wide", cfg, base, false);
    EXPECT_EQ(p.id, "user:wide");
    std::ifstream in(p.path);
    const auto saved = json::parse(in);
    EXPECT_TRUE(fs::path(saved["flow_prior"].get<std::string>()).is_absolute());
    EXPECT_TRUE(fs::exists(saved["flow_prior"].get<std::string>()));

    EXPECT_THROW(ctl::save_preset(user, "wide", cfg, base, false), std::invalid_argument);  // exists
    EXPECT_NO_THROW(ctl::save_preset(user, "wide", cfg, base, true));
    EXPECT_EQ(ctl::list_presets(base, user).size(), 2u);
}

TEST(MmProcess, StartsLogsAndStopsWithSigint) {
    TempDir d("proc");
    const auto fake = fake_od_mm(d.path);
    ctl::Process proc(fake.bin.string(), (d.path / "logs").string());
    const pid_t pid = proc.start({fake.script.string(), "--config", "x.json"}, "builtin:mm_btc");
    ASSERT_GT(pid, 0);
    EXPECT_TRUE(proc.running());
    EXPECT_THROW(proc.start({}, "again"), std::runtime_error);  // one at a time
    EXPECT_TRUE(eventually([&] {
        return proc.state()["log_tail"].get<std::string>().find("args: --config x.json") != std::string::npos;
    }));

    EXPECT_EQ(::getsid(pid), pid);  // its own session
    EXPECT_EQ(ctl::interrupt_od_mm(pid), "");
    EXPECT_TRUE(eventually([&] { return !proc.running(); }));
    const auto s = proc.state();
    EXPECT_EQ(s["exit_code"], 0);
    EXPECT_NE(s["log_tail"].get<std::string>().find("stopped"), std::string::npos);
    EXPECT_EQ(s["label"], "builtin:mm_btc");
}

TEST(MmProcess, ReportsAnEarlyExitWithItsLog) {
    TempDir d("fail");
    const auto fake = fake_od_mm(d.path);
    ctl::Process proc(fake.bin.string(), (d.path / "logs").string());
    proc.start({fake.script.string(), "fail"}, "user:x");
    EXPECT_TRUE(eventually([&] { return !proc.running(); }));
    const auto s = proc.state();
    EXPECT_EQ(s["exit_code"], 3);
    EXPECT_NE(s["log_tail"].get<std::string>().find("error: bad config"), std::string::npos);
    EXPECT_NO_THROW(proc.start({fake.script.string()}, "again"));  // free to start another
}

TEST(MmProcess, InterruptOnlyTouchesOdMm) {
    EXPECT_NE(ctl::interrupt_od_mm(::getpid()), "");  // the test binary is not od_mm
    EXPECT_NE(ctl::interrupt_od_mm(1), "");
    EXPECT_NE(ctl::interrupt_od_mm(0), "");
    EXPECT_NE(ctl::interrupt_od_mm(999999), "");
}
