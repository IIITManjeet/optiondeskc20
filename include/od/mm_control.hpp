#pragma once
// What od_web needs to run the market maker from the web UI: presets (configs to
// start with) and the od_mm process it starts and stops. No HTTP here; od_web does
// the request checks and the audit log.
//
// Presets: the built-in examples (<builtin_dir>/mm_*.json, read-only) and the user's
// own (<user_dir>/*.json, written by save_preset). Only these can be started: a
// request names a preset id, never a path.

#include <sys/types.h>

#include <cstdint>
#include <mutex>
#include <nlohmann/json.hpp>
#include <optional>
#include <string>
#include <vector>

namespace od::mmctl {

struct Preset {
    std::string id;    // "builtin:mm_btc" or "user:wide"
    std::string name;  // file stem
    std::string path;
    bool builtin = false;
};

// Built-ins first, each group sorted by name. Missing directories are empty.
std::vector<Preset> list_presets(const std::string& builtin_dir, const std::string& user_dir);
std::optional<Preset> find_preset(const std::string& builtin_dir, const std::string& user_dir, const std::string& id);

// Every preset with its contents and whether the engine accepts it:
// [{id, name, builtin, path, ok, error?, config}].
nlohmann::json presets_json(const std::string& builtin_dir, const std::string& user_dir);

// 1 to 40 of A-Z a-z 0-9 _ -: a file name that can't escape the directory.
bool valid_name(const std::string& name);

// Writes `config` as <user_dir>/<name>.json after the engine's own loader accepts
// it. A relative flow_prior is resolved against `base_dir` (the directory of the
// preset it was copied from), since the copy lives elsewhere. Refuses an existing
// file unless `overwrite`. Throws std::invalid_argument with the reason.
Preset save_preset(const std::string& user_dir, const std::string& name, nlohmann::json config,
                   const std::string& base_dir, bool overwrite);

// The od_mm that od_web started: one at a time, in its own session (so a Ctrl-C
// to od_web doesn't reach it), output to a log file. It keeps running if od_web
// exits. Thread-safe.
class Process {
public:
    Process(std::string bin, std::string log_dir) : bin_(std::move(bin)), log_dir_(std::move(log_dir)) {}

    // Starts `bin args...`. Throws std::runtime_error if one is still running or
    // the spawn fails.
    pid_t start(const std::vector<std::string>& args, const std::string& label);
    // Collects the exit status if it has ended. Call now and then (no zombies).
    void reap();
    bool running();
    // {running, pid, label, started_ms, exit_code | exit_signal, log, log_tail}
    nlohmann::json state();

private:
    void reap_locked();
    std::mutex m_;
    std::string bin_, log_dir_;
    pid_t pid_ = 0;
    bool running_ = false;
    std::string label_, log_;
    std::int64_t started_ms_ = 0;
    std::optional<int> exit_code_, exit_signal_;
};

// SIGINT to `pid` (od_mm's clean shutdown: cancel everything, final report), but
// only if it is a process named od_mm owned by this user. Returns the reason it
// refused, or an empty string once the signal is sent.
std::string interrupt_od_mm(pid_t pid);

}  // namespace od::mmctl
