#include "od/mm_control.hpp"

#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <regex>
#include <sstream>
#include <stdexcept>

#include "od/mm_engine.hpp"

extern char** environ;

namespace od::mmctl {

namespace fs = std::filesystem;
using json = nlohmann::json;

namespace {

std::int64_t now_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}

void add_dir(std::vector<Preset>& out, const std::string& dir, bool builtin) {
    std::error_code ec;
    if (dir.empty() || !fs::is_directory(dir, ec)) return;
    std::vector<Preset> found;
    for (const auto& e : fs::directory_iterator(dir, ec)) {
        const auto p = e.path();
        if (!e.is_regular_file() || p.extension() != ".json") continue;
        const auto stem = p.stem().string();
        if (builtin && stem.rfind("mm_", 0) != 0) continue;  // examples/ also holds other files
        if (!valid_name(stem)) continue;
        found.push_back({(builtin ? "builtin:" : "user:") + stem, stem, fs::absolute(p).string(), builtin});
    }
    std::sort(found.begin(), found.end(), [](const Preset& a, const Preset& b) { return a.name < b.name; });
    out.insert(out.end(), found.begin(), found.end());
}

std::string read_tail(const std::string& path, std::size_t max) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return {};
    in.seekg(0, std::ios::end);
    const auto size = static_cast<std::size_t>(in.tellg());
    in.seekg(static_cast<std::streamoff>(size > max ? size - max : 0));
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

}  // namespace

bool valid_name(const std::string& name) {
    static const std::regex re("[A-Za-z0-9_-]{1,40}");
    return std::regex_match(name, re);
}

std::vector<Preset> list_presets(const std::string& builtin_dir, const std::string& user_dir) {
    std::vector<Preset> out;
    add_dir(out, builtin_dir, true);
    add_dir(out, user_dir, false);
    return out;
}

std::optional<Preset> find_preset(const std::string& builtin_dir, const std::string& user_dir, const std::string& id) {
    for (auto& p : list_presets(builtin_dir, user_dir))
        if (p.id == id) return p;
    return std::nullopt;
}

json presets_json(const std::string& builtin_dir, const std::string& user_dir) {
    auto out = json::array();
    for (const auto& p : list_presets(builtin_dir, user_dir)) {
        json j{{"id", p.id}, {"name", p.name}, {"builtin", p.builtin}, {"path", p.path}};
        try {
            std::ifstream in(p.path);
            j["config"] = json::parse(in);
            (void)load_mm_config(p.path);  // the engine's own checks, flow prior included
            j["ok"] = true;
        } catch (const std::exception& e) {
            j["ok"] = false;
            j["error"] = e.what();
            if (!j.contains("config")) j["config"] = nullptr;
        }
        out.push_back(std::move(j));
    }
    return out;
}

Preset save_preset(const std::string& user_dir, const std::string& name, json config, const std::string& base_dir,
                   bool overwrite) {
    if (!valid_name(name)) throw std::invalid_argument("a preset name is 1-40 letters, digits, _ or -");
    if (!config.is_object()) throw std::invalid_argument("the config must be a JSON object");
    if (const auto fp = config.find("flow_prior"); fp != config.end() && fp->is_string()) {
        fs::path p = fp->get<std::string>();
        if (p.is_relative()) *fp = fs::weakly_canonical(fs::path(base_dir) / p).string();
    }
    std::error_code ec;
    fs::create_directories(user_dir, ec);
    const auto path = fs::path(user_dir) / (name + ".json");
    if (fs::exists(path) && !overwrite) throw std::invalid_argument("a preset named " + name + " exists");

    // Check with the engine's loader before anything replaces the real file.
    const auto tmp = fs::path(user_dir) / ("." + name + ".json.tmp");
    {
        std::ofstream out(tmp);
        out << config.dump(2) << "\n";
        if (!out) throw std::invalid_argument("cannot write " + tmp.string());
    }
    try {
        (void)load_mm_config(tmp.string());
    } catch (const std::exception& e) {
        fs::remove(tmp, ec);
        throw std::invalid_argument(std::string("the engine refuses this config: ") + e.what());
    }
    fs::rename(tmp, path);
    return {"user:" + name, name, fs::absolute(path).string(), false};
}

pid_t Process::start(const std::vector<std::string>& args, const std::string& label) {
    std::lock_guard lk(m_);
    reap_locked();
    if (running_) throw std::runtime_error("od_mm (pid " + std::to_string(pid_) + ") started from here is still running");

    std::error_code ec;
    fs::create_directories(log_dir_, ec);
    char stamp[32];
    const std::time_t t = std::time(nullptr);
    std::strftime(stamp, sizeof stamp, "%Y%m%d_%H%M%S", std::gmtime(&t));
    const auto log = (fs::path(log_dir_) / (std::string("od_mm_") + stamp + ".log")).string();
    const int fd = ::open(log.c_str(), O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
    if (fd < 0) throw std::runtime_error("cannot open " + log + ": " + std::strerror(errno));

    posix_spawn_file_actions_t fa;
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0);
    posix_spawn_file_actions_adddup2(&fa, fd, 1);
    posix_spawn_file_actions_adddup2(&fa, fd, 2);
    posix_spawnattr_t at;
    posix_spawnattr_init(&at);
    // Own session: a Ctrl-C in od_web's terminal must not stop the market maker.
    // Default signal handling: od_web ignores SIGPIPE, od_mm shouldn't inherit that.
    sigset_t def;
    sigemptyset(&def);
    sigaddset(&def, SIGPIPE);
    sigaddset(&def, SIGINT);
    sigaddset(&def, SIGTERM);
    posix_spawnattr_setsigdefault(&at, &def);
    posix_spawnattr_setflags(&at, POSIX_SPAWN_SETSID | POSIX_SPAWN_SETSIGDEF);

    std::vector<std::string> argv_s{bin_};
    argv_s.insert(argv_s.end(), args.begin(), args.end());
    std::vector<char*> argv;
    for (auto& s : argv_s) argv.push_back(s.data());
    argv.push_back(nullptr);

    pid_t pid = 0;
    const int rc = ::posix_spawn(&pid, bin_.c_str(), &fa, &at, argv.data(), environ);
    posix_spawn_file_actions_destroy(&fa);
    posix_spawnattr_destroy(&at);
    ::close(fd);
    if (rc != 0) throw std::runtime_error("cannot start " + bin_ + ": " + std::strerror(rc));

    pid_ = pid;
    running_ = true;
    label_ = label;
    log_ = log;
    started_ms_ = now_ms();
    exit_code_.reset();
    exit_signal_.reset();
    return pid;
}

void Process::reap_locked() {
    if (!running_) return;
    int st = 0;
    if (::waitpid(pid_, &st, WNOHANG) != pid_) return;
    running_ = false;
    if (WIFEXITED(st)) exit_code_ = WEXITSTATUS(st);
    if (WIFSIGNALED(st)) exit_signal_ = WTERMSIG(st);
}

void Process::reap() {
    std::lock_guard lk(m_);
    reap_locked();
}

bool Process::running() {
    std::lock_guard lk(m_);
    reap_locked();
    return running_;
}

json Process::state() {
    std::lock_guard lk(m_);
    reap_locked();
    if (pid_ == 0) return {{"running", false}, {"pid", nullptr}};
    json j{{"running", running_}, {"pid", pid_},       {"label", label_},
           {"started_ms", started_ms_}, {"log", log_}, {"log_tail", read_tail(log_, 4000)}};
    if (exit_code_) j["exit_code"] = *exit_code_;
    if (exit_signal_) j["exit_signal"] = *exit_signal_;
    return j;
}

std::string interrupt_od_mm(pid_t pid) {
    if (pid <= 1) return "no such process";
    const auto dir = "/proc/" + std::to_string(pid);
    struct stat st {};
    if (::stat(dir.c_str(), &st) != 0) return "no such process";
    if (st.st_uid != ::getuid()) return "pid " + std::to_string(pid) + " belongs to another user";
    // The executable, not /proc/<pid>/comm: od_mm renames its main thread
    // ("od-strategy"), and comm is the main thread's name.
    std::error_code ec;
    auto exe = fs::read_symlink(dir + "/exe", ec).filename().string();
    if (ec) return "cannot inspect pid " + std::to_string(pid);
    constexpr std::string_view kDeleted = " (deleted)";  // rebuilt while it runs
    if (exe.size() > kDeleted.size() && exe.ends_with(kDeleted)) exe.resize(exe.size() - kDeleted.size());
    if (exe != "od_mm") return "pid " + std::to_string(pid) + " is " + exe + ", not od_mm";
    if (::kill(pid, SIGINT) != 0) return std::string("kill failed: ") + std::strerror(errno);
    return {};
}

}  // namespace od::mmctl
