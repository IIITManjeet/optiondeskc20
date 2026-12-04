// od_web: the live desk in a browser.
//
//   od_feedd --currency BTC
//   od_web --static ui/dist                 then open http://localhost:8090
//
// Reads the shared-memory buses published by od_feedd (tickers, and trades if
// present), refits the vol surface every --refresh-ms on its own thread, and
// pushes each result as one JSON snapshot to every WebSocket client on /ws.
//
//   GET /ws             WebSocket: a snapshot per refresh (see od/web_snapshot.hpp)
//   GET /ws/mm          WebSocket, read-only: od_mm's status (see below)
//   POST /api/mm        a market maker command: kill, set, start (a preset, sim only), stop
//   GET /api/mm/process the od_mm started from here: pid, preset, exit, log tail
//   GET /api/presets    presets to start with (built-in and the user's), checked by the engine
//   POST /api/presets   {"cmd":"save",...}: an edited copy, into --user-presets
//   GET /api/snapshot   the latest snapshot, once
//   GET /*              files from --static (the built UI), index.html otherwise
//
// It can start before od_feedd and survives od_feedd restarts: until a bus is
// attached the snapshot says "feed": null, and a stale heartbeat triggers a reattach.
//
// One thread per HTTP connection: a dashboard has a handful of clients, and a
// blocking session that waits for the next snapshot and writes it is easy to follow.
//
// The market maker (--mm, od_mm's control socket, default /tmp/od_mm_BTC.sock;
// "none" turns both endpoints off). /ws/mm passes on od_mm's status and reports
// whether od_mm is up. Every control action is a POST to /api/mm, relayed only when
// od_web is bound to a loopback address, the page's Origin matches its Host, and the
// body is application/json (a cross-site fetch then needs a CORS preflight, which
// od_web never grants), so no other web site open in the same browser can send one.
// Only kill and set get through. Every POST, accepted or refused, is a line in the
// audit log (--audit, JSON lines, default ~/.local/state/optionsdesk/audit.jsonl).

#include <signal.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/local/stream_protocol.hpp>
#include <boost/asio/read_until.hpp>
#include <boost/asio/steady_timer.hpp>
#include <boost/asio/streambuf.hpp>
#include <boost/asio/write.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/http.hpp>
#include <boost/beast/websocket.hpp>
#include <chrono>
#include <condition_variable>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <filesystem>
#include <nlohmann/json.hpp>
#include <fstream>
#include <memory>
#include <mutex>
#include <optional>
#include <sstream>
#include <string>
#include <thread>

#include "od/feed_bus.hpp"
#include "od/histogram.hpp"
#include "od/mm_control.hpp"
#include "od/mm_engine.hpp"
#include "od/surface.hpp"
#include "od/thread_util.hpp"
#include "od/web_snapshot.hpp"

namespace {

namespace net = boost::asio;
namespace beast = boost::beast;
namespace http = beast::http;
namespace websocket = beast::websocket;
namespace fs = std::filesystem;
using tcp = net::ip::tcp;

std::atomic<bool> g_stop{false};
void on_signal(int) { g_stop.store(true); }

struct Args {
    std::string bus = "od_feed_BTC";
    std::string trades_bus;  // default od_trades_<CCY>
    std::string bind = "127.0.0.1";
    int port = 8090;
    int refresh_ms = 1000;
    std::string static_dir;
    std::string mm = "/tmp/od_mm_BTC.sock";  // od_mm's control socket; "none" disables /ws/mm
    std::string audit;  // default ~/.local/state/optionsdesk/audit.jsonl
    std::string presets = "examples";  // built-in presets: mm_*.json, read-only
    std::string user_presets;          // default ~/.config/optionsdesk/presets
    std::string mm_bin;                // default: od_mm next to this executable
    std::string log_dir;               // od_mm logs; default ~/.local/state/optionsdesk/logs
};

bool parse(int argc, char** argv, Args& a) {
    for (int i = 1; i < argc; ++i) {
        const std::string f = argv[i];
        const char* v = i + 1 < argc ? argv[++i] : nullptr;
        if (!v) return false;
        if (f == "--bus") a.bus = v;
        else if (f == "--trades-bus") a.trades_bus = v;
        else if (f == "--bind") a.bind = v;
        else if (f == "--port") a.port = std::atoi(v);
        else if (f == "--refresh-ms") a.refresh_ms = std::atoi(v);
        else if (f == "--static") a.static_dir = v;
        else if (f == "--mm") a.mm = v;
        else if (f == "--audit") a.audit = v;
        else if (f == "--presets") a.presets = v;
        else if (f == "--user-presets") a.user_presets = v;
        else if (f == "--mm-bin") a.mm_bin = v;
        else if (f == "--log-dir") a.log_dir = v;
        else return false;
    }
    return a.port > 0 && a.refresh_ms >= 100;
}

std::int64_t system_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}

// Latest snapshot, versioned, shared by every session thread. Leaked on purpose:
// detached session threads may still be waiting on it while main() returns.
class Hub {
public:
    void publish(std::string s) {
        {
            std::lock_guard lk(m_);
            latest_ = std::make_shared<const std::string>(std::move(s));
            ++version_;
        }
        cv_.notify_all();
    }
    // Waits up to `timeout` for a version newer than `seen`.
    std::shared_ptr<const std::string> wait(std::uint64_t& seen, std::chrono::milliseconds timeout) {
        std::unique_lock lk(m_);
        cv_.wait_for(lk, timeout, [&] { return version_ != seen || g_stop.load(); });
        if (version_ == seen) return nullptr;
        seen = version_;
        return latest_;
    }
    std::shared_ptr<const std::string> latest() {
        std::lock_guard lk(m_);
        return latest_;
    }
    void wake() { cv_.notify_all(); }
    std::atomic<int> clients{0};

private:
    std::mutex m_;
    std::condition_variable cv_;
    std::shared_ptr<const std::string> latest_;
    std::uint64_t version_ = 0;
};

Hub& hub() {
    static Hub* h = new Hub;
    return *h;
}

// --- Snapshot ---------------------------------------------------------------

using Job = od::web::SnapshotInput;
using Trade = od::web::Trade;

// Latest-wins worker: fits and serialises off the reader thread, so a slow fit
// never stalls the bus drain.
class SnapshotWorker {
public:
    SnapshotWorker() : thread_([this] { loop(); }) {}
    ~SnapshotWorker() {
        {
            std::lock_guard lk(m_);
            stop_ = true;
        }
        cv_.notify_one();
        thread_.join();
    }
    void post(Job job) {
        {
            std::lock_guard lk(m_);
            pending_ = std::move(job);
        }
        cv_.notify_one();
    }

private:
    void loop() {
        od::name_current_thread("od-web-snap");
        for (;;) {
            Job job;
            {
                std::unique_lock lk(m_);
                cv_.wait(lk, [&] { return stop_ || pending_; });
                if (stop_) return;
                job = std::move(*pending_);
                pending_.reset();
            }
            const auto t0 = od::now_ns();
            std::vector<od::SmileFit> fits;
            if (job.chain) fits = od::build_surface(*job.chain);
            const double fit_ms = (od::now_ns() - t0) / 1e6;
            hub().publish(od::web::snapshot_json(job, fits, fit_ms, system_ms()).dump());
        }
    }
    std::mutex m_;
    std::condition_variable cv_;
    std::optional<Job> pending_;
    bool stop_ = false;
    std::thread thread_;  // last
};

// --- HTTP / WebSocket --------------------------------------------------------

std::string mime(const fs::path& p) {
    const auto e = p.extension().string();
    if (e == ".html") return "text/html; charset=utf-8";
    if (e == ".js" || e == ".mjs") return "text/javascript";
    if (e == ".css") return "text/css";
    if (e == ".json") return "application/json";
    if (e == ".svg") return "image/svg+xml";
    if (e == ".png") return "image/png";
    if (e == ".ico") return "image/x-icon";
    if (e == ".woff2") return "font/woff2";
    return "application/octet-stream";
}

// Resolves a request target under the static root, refusing anything that escapes it.
std::optional<fs::path> static_file(const std::string& root, std::string_view target) {
    if (root.empty()) return std::nullopt;
    target = target.substr(0, target.find('?'));
    if (target.find("..") != std::string_view::npos) return std::nullopt;
    fs::path p = fs::path(root) / fs::path(std::string(target)).relative_path();
    std::error_code ec;
    if (fs::is_directory(p, ec)) p /= "index.html";
    if (!fs::is_regular_file(p, ec)) p = fs::path(root) / "index.html";  // client-side routes
    if (!fs::is_regular_file(p, ec)) return std::nullopt;
    return p;
}

void serve_websocket(tcp::socket sock, http::request<http::string_body>& req) {
    websocket::stream<tcp::socket> ws(std::move(sock));
    ws.set_option(websocket::stream_base::decorator(
        [](websocket::response_type& r) { r.set(http::field::server, "od_web"); }));
    ws.accept(req);
    ws.text(true);
    ++hub().clients;
    struct Count {
        ~Count() { --hub().clients; }
    } count;
    std::uint64_t seen = 0;
    if (auto s = hub().latest()) ws.write(net::buffer(*s));
    while (!g_stop.load()) {
        // A client that went away shows up as a failed write on the next snapshot.
        if (auto s = hub().wait(seen, std::chrono::milliseconds(1000))) ws.write(net::buffer(*s));
    }
    beast::error_code ec;
    ws.close(websocket::close_code::going_away, ec);
}

// --- Market maker relay (/ws/mm) ------------------------------------------------

bool loopback(const std::string& addr) {
    beast::error_code ec;
    const auto a = net::ip::make_address(addr, ec);
    return !ec && a.is_loopback();
}

// Browsers send Origin on every WebSocket handshake and every POST, and a page from
// another site sends its own. Requiring Origin to match Host stops other sites'
// pages from commanding the market maker through the user's browser. No Origin
// means not a browser (a script on this machine): allowed.
bool same_origin(const http::request<http::string_body>& req) {
    const std::string origin(req[http::field::origin]);
    if (origin.empty()) return true;
    const std::string host(req[http::field::host]);
    return !host.empty() && (origin == "http://" + host || origin == "https://" + host);
}

// One browser session following od_mm's control socket, read-only: od_mm's status
// lines go to the browser as they are. Commands are POSTs (see post_mm). Reconnects
// to od_mm every second while it is down, and tells the browser with
// {"type":"mm_link","up":...,"commands":...}, where "commands" says whether this
// od_web would accept a POST from this page. Single-threaded on its own io_context.
class MmRelay : public std::enable_shared_from_this<MmRelay> {
public:
    static constexpr std::size_t kMaxQueued = 32;  // to the browser; more: too slow, drop it

    MmRelay(net::io_context& ioc, tcp::socket sock, std::string path, bool commands)
        : ws_(std::move(sock)), mm_(ioc), retry_(ioc), tick_(ioc), path_(std::move(path)),
          commands_(commands) {}

    void start(http::request<http::string_body>& req) {
        ws_.set_option(websocket::stream_base::decorator(
            [](websocket::response_type& r) { r.set(http::field::server, "od_web"); }));
        ws_.read_message_max(64 * 1024);
        ws_.accept(req);
        ws_.text(true);
        read_ws();
        connect();
        watch_stop();
    }

private:
    using json = nlohmann::json;

    void connect() {
        mm_.async_connect(net::local::stream_protocol::endpoint(path_), [self = shared_from_this()](auto ec) {
            if (self->closing_) return;
            if (ec) {
                self->mm_down();
                return;
            }
            self->mm_up_ = true;
            self->send_link();
            self->read_mm();
        });
    }

    void mm_down() {
        mm_up_ = false;
        beast::error_code ec;
        mm_.close(ec);
        mm_in_.consume(mm_in_.size());
        send_link();
        retry_.expires_after(std::chrono::seconds(1));
        retry_.async_wait([self = shared_from_this()](auto ec) {
            if (!ec && !self->closing_) self->connect();
        });
    }

    void send_link() {
        if (link_sent_ == static_cast<int>(mm_up_)) return;
        link_sent_ = mm_up_;
        ws_send(json{{"type", "mm_link"}, {"up", mm_up_}, {"commands", commands_}, {"socket", path_}}.dump());
    }

    void read_mm() {
        net::async_read_until(mm_, mm_in_, '\n', [self = shared_from_this()](auto ec, std::size_t n) {
            if (self->closing_) return;
            if (ec) {
                self->mm_down();
                return;
            }
            const auto begin = net::buffers_begin(self->mm_in_.data());
            std::string line(begin, begin + static_cast<std::ptrdiff_t>(n - 1));
            self->mm_in_.consume(n);
            self->ws_send(std::move(line));
            self->read_mm();
        });
    }

    void read_ws() {
        ws_.async_read(in_, [self = shared_from_this()](auto ec, std::size_t) {
            if (ec) {
                self->close();
                return;
            }
            // Read-only: anything the browser sends is ignored (commands are POSTs).
            self->in_.consume(self->in_.size());
            self->read_ws();
        });
    }

    void ws_send(std::string s) {
        if (closing_) return;
        if (ws_q_.size() >= kMaxQueued) {
            close();  // the browser isn't keeping up
            return;
        }
        ws_q_.push_back(std::move(s));
        if (!ws_writing_) write_ws();
    }

    void write_ws() {
        ws_writing_ = true;
        ws_.async_write(net::buffer(ws_q_.front()), [self = shared_from_this()](auto ec, std::size_t) {
            self->ws_writing_ = false;
            if (ec) {
                self->close();
                return;
            }
            self->ws_q_.pop_front();
            if (!self->ws_q_.empty() && !self->closing_) self->write_ws();
        });
    }

    void watch_stop() {
        tick_.expires_after(std::chrono::milliseconds(250));
        tick_.async_wait([self = shared_from_this()](auto ec) {
            if (ec || self->closing_) return;
            if (g_stop.load()) return self->close();
            self->watch_stop();
        });
    }

    // Abrupt on purpose: every pending operation then completes with an error and
    // ioc_.run() returns once none is left.
    void close() {
        if (closing_) return;
        closing_ = true;
        retry_.cancel();
        tick_.cancel();
        beast::error_code ec;
        mm_.close(ec);
        beast::get_lowest_layer(ws_).close(ec);
    }

    websocket::stream<tcp::socket> ws_;
    net::local::stream_protocol::socket mm_;
    net::steady_timer retry_, tick_;
    std::string path_;
    bool commands_;
    beast::flat_buffer in_;
    net::streambuf mm_in_;
    std::deque<std::string> ws_q_;
    bool mm_up_ = false, ws_writing_ = false, closing_ = false;
    int link_sent_ = -1;
};

void serve_mm(tcp::socket sock, http::request<http::string_body>& req, const Args& args) {
    const bool commands = loopback(args.bind) && same_origin(req);
    // The session runs async on its own io_context, in this connection's thread.
    net::io_context ioc;
    const auto protocol = sock.local_endpoint().protocol();
    tcp::socket own(ioc, protocol, sock.release());
    auto relay = std::make_shared<MmRelay>(ioc, std::move(own), args.mm, commands);
    relay->start(req);
    ioc.run();
}

// --- Market maker commands (POST /api/mm) and the audit log ------------------------

// JSON lines, one per control action, accepted or refused. Leaked like the Hub.
class Audit {
public:
    void open(const std::string& path) {
        std::error_code ec;
        fs::create_directories(fs::path(path).parent_path(), ec);
        f_.open(path, std::ios::app);
        if (!f_) std::fprintf(stderr, "warning: cannot open audit log %s\n", path.c_str());
    }
    void write(const nlohmann::json& rec) {
        std::lock_guard lk(m_);
        if (f_) f_ << rec.dump() << '\n' << std::flush;
    }

private:
    std::mutex m_;
    std::ofstream f_;
};

Audit& audit() {
    static Audit* a = new Audit;
    return *a;
}

struct MmDown : std::runtime_error {
    MmDown() : std::runtime_error("od_mm is not running") {}
};

// One command to od_mm on a connection of its own; waits at most 3 s for the reply,
// skipping the status lines od_mm sends every client.
nlohmann::json ask_mm(const std::string& path, const nlohmann::json& cmd) {
    const int fd = ::socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) throw std::runtime_error("socket failed");
    struct Closer {
        int fd;
        ~Closer() { ::close(fd); }
    } closer{fd};
    sockaddr_un a{};
    a.sun_family = AF_UNIX;
    if (path.size() >= sizeof a.sun_path) throw std::runtime_error("--mm path too long");
    std::memcpy(a.sun_path, path.c_str(), path.size() + 1);
    if (::connect(fd, reinterpret_cast<const sockaddr*>(&a), sizeof a) != 0) throw MmDown();
    timeval tv{1, 0};  // per recv; the loop enforces the 3 s
    ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    ::setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
    const auto line = cmd.dump() + "\n";
    if (::send(fd, line.data(), line.size(), MSG_NOSIGNAL) != static_cast<ssize_t>(line.size()))
        throw std::runtime_error("od_mm closed the connection");
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
    std::string in;
    char buf[16384];
    for (;;) {
        for (std::size_t nl; (nl = in.find('\n')) != std::string::npos;) {
            auto j = nlohmann::json::parse(std::string_view(in).substr(0, nl), nullptr, false);
            in.erase(0, nl + 1);
            if (j.is_object() && j.value("type", "") == "reply") return j;
        }
        if (std::chrono::steady_clock::now() > deadline) throw std::runtime_error("od_mm did not answer within 3 s");
        const auto n = ::recv(fd, buf, sizeof buf, 0);
        if (n > 0) in.append(buf, static_cast<std::size_t>(n));
        else if (n == 0) throw std::runtime_error("od_mm closed the connection");
        else if (errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK) throw std::runtime_error("od_mm read failed");
    }
}

// The od_mm this od_web starts and stops. Leaked like the Hub.
od::mmctl::Process* g_proc = nullptr;

// A started od_mm that dies within this long (a bad config, no feed, nothing to
// quote) is reported as a failed start, with its log.
constexpr auto kStartCheck = std::chrono::milliseconds(1500);

std::pair<http::status, nlohmann::json> start_mm(const Args& args, const nlohmann::json& cmd) {
    using json = nlohmann::json;
    const auto fail = [](http::status s, const std::string& why) { return std::pair{s, json{{"ok", false}, {"error", why}}}; };
    if (cmd.value("mode", "sim") != "sim")
        return fail(http::status::forbidden, "testnet runs are started from a terminal: they need the account's keys");
    const auto id = cmd.value("preset", std::string());
    const auto preset = od::mmctl::find_preset(args.presets, args.user_presets, id);
    if (!preset) return fail(http::status::not_found, "no preset " + id);
    try {
        (void)od::load_mm_config(preset->path);
    } catch (const std::exception& e) {
        return fail(http::status::unprocessable_entity, preset->name + ": " + e.what());
    }
    try {
        (void)ask_mm(args.mm, {{"cmd", "status"}});
        return fail(http::status::conflict, "od_mm is already running on " + args.mm);
    } catch (const MmDown&) {
        // free: go on
    } catch (const std::exception&) {
        return fail(http::status::conflict, "something is listening on " + args.mm);
    }
    pid_t pid = 0;
    try {
        pid = g_proc->start({"--config", preset->path, "--gateway", "sim", "--control", args.mm}, preset->id);
    } catch (const std::exception& e) {
        return fail(http::status::conflict, e.what());
    }
    const auto until = std::chrono::steady_clock::now() + kStartCheck;
    while (std::chrono::steady_clock::now() < until && g_proc->running())
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    auto st = g_proc->state();
    if (!st["running"].get<bool>()) {
        st["ok"] = false;
        st["error"] = "od_mm exited at once; see its log";
        return {http::status::bad_gateway, st};
    }
    return {http::status::ok, json{{"ok", true}, {"pid", pid}, {"preset", preset->id}, {"log", st["log"]}}};
}

std::pair<http::status, nlohmann::json> stop_mm(const Args& args) {
    using json = nlohmann::json;
    const auto fail = [](http::status s, const std::string& why) { return std::pair{s, json{{"ok", false}, {"error", why}}}; };
    pid_t pid = 0;
    try {
        const auto r = ask_mm(args.mm, {{"cmd", "status"}});
        pid = r.at("status").value("pid", 0);
    } catch (const MmDown&) {
        if (!g_proc->running()) return fail(http::status::service_unavailable, "od_mm is not running");
        pid = g_proc->state().value("pid", 0);  // started, not listening yet
    } catch (const std::exception& e) {
        return fail(http::status::gateway_timeout, e.what());
    }
    if (const auto why = od::mmctl::interrupt_od_mm(pid); !why.empty()) return fail(http::status::conflict, why);
    return {http::status::ok, json{{"ok", true}, {"pid", pid}, {"stopping", true}}};
}

std::pair<http::status, nlohmann::json> save_preset(const Args& args, const nlohmann::json& cmd) {
    using json = nlohmann::json;
    const auto fail = [](http::status s, const std::string& why) { return std::pair{s, json{{"ok", false}, {"error", why}}}; };
    // The copy's relative paths (the flow prior) are resolved against the preset it
    // was made from.
    std::string base_dir = args.user_presets;
    if (const auto b = od::mmctl::find_preset(args.presets, args.user_presets, cmd.value("base", std::string())))
        base_dir = fs::path(b->path).parent_path().string();
    try {
        const auto p = od::mmctl::save_preset(args.user_presets, cmd.value("name", std::string()),
                                              cmd.value("config", json()), base_dir, cmd.value("overwrite", false));
        return {http::status::ok, json{{"ok", true}, {"preset", {{"id", p.id}, {"name", p.name}, {"path", p.path}}}}};
    } catch (const std::invalid_argument& e) {
        return fail(http::status::unprocessable_entity, e.what());
    }
}

// A control action from the page (POST /api/mm or /api/presets). Checked here
// before anything happens (od_mm checks values itself), then done, and written to
// the audit log either way.
std::pair<http::status, nlohmann::json> post_control(const http::request<http::string_body>& req, const Args& args,
                                                     const std::string& from, std::string_view target) {
    using json = nlohmann::json;
    json rec{{"ts_ms", system_ms()}, {"from", from}, {"origin", std::string(req[http::field::origin])},
             {"target", std::string(target)}};
    // Parsed first, so even a refused attempt is logged with what it tried to do.
    const auto cmd = json::parse(req.body().substr(0, 64 * 1024), nullptr, false);
    rec["cmd"] = cmd.is_discarded() ? json(req.body().substr(0, 200)) : cmd;
    auto done = [&](http::status s, json reply) {
        rec["http"] = static_cast<int>(s);
        rec["ok"] = reply.value("ok", false);
        if (reply.contains("error")) rec["error"] = reply["error"];
        audit().write(rec);
        std::fprintf(stderr, "od_web: %s %s from %s: %s\n", rec.contains("cmd") ? rec["cmd"].dump().c_str() : "?",
                     rec["ok"].get<bool>() ? "done" : "refused", from.c_str(),
                     reply.value("error", std::string("ok")).c_str());
        return std::pair{s, std::move(reply)};
    };
    auto refuse = [&](http::status s, const std::string& why) { return done(s, {{"ok", false}, {"error", why}}); };

    if (args.mm == "none") return refuse(http::status::not_found, "od_web runs with --mm none");
    if (!loopback(args.bind)) return refuse(http::status::forbidden, "refused: od_web takes commands only on a loopback address");
    if (!same_origin(req)) return refuse(http::status::forbidden, "refused: the request comes from another site's page");
    // Also forces a CORS preflight for any cross-site fetch, which od_web never answers.
    if (std::string(req[http::field::content_type]).rfind("application/json", 0) != 0)
        return refuse(http::status::unsupported_media_type, "Content-Type must be application/json");
    if (req.body().size() > 64 * 1024) return refuse(http::status::payload_too_large, "command too long");
    if (!cmd.is_object() || !cmd.contains("cmd") || !cmd["cmd"].is_string())
        return refuse(http::status::bad_request, "expected {\"cmd\": ...}");
    const auto name = cmd["cmd"].get<std::string>();
    if (target == "/api/presets") {
        if (name != "save") return refuse(http::status::bad_request, "presets take only save");
        auto [s, reply] = save_preset(args, cmd);
        return done(s, std::move(reply));
    }
    if (name == "start" || name == "stop") {
        auto [s, reply] = name == "start" ? start_mm(args, cmd) : stop_mm(args);
        return done(s, std::move(reply));
    }
    if (name != "kill" && name != "set") return refuse(http::status::bad_request, "not relayed: " + name);
    try {
        auto reply = ask_mm(args.mm, cmd);
        reply.erase("type");
        return done(http::status::ok, std::move(reply));  // od_mm answered; "ok" says if it applied
    } catch (const MmDown& e) {
        return refuse(http::status::service_unavailable, e.what());
    } catch (const std::exception& e) {
        return refuse(http::status::gateway_timeout, e.what());
    }
}

void serve(tcp::socket sock, const Args& args) {
    beast::error_code ec;
    beast::flat_buffer buf;
    for (;;) {
        http::request<http::string_body> req;
        http::read(sock, buf, req, ec);
        if (ec) return;
        if (websocket::is_upgrade(req)) {
            if (req.target() == "/ws") serve_websocket(std::move(sock), req);
            else if (req.target() == "/ws/mm" && args.mm != "none") serve_mm(std::move(sock), req, args);
            return;
        }
        http::response<http::string_body> res{http::status::ok, req.version()};
        res.set(http::field::server, "od_web");
        res.keep_alive(req.keep_alive());
        const std::string_view target(req.target().data(), req.target().size());
        auto json_body = [&](http::status s, const nlohmann::json& body) {
            res.result(s);
            res.set(http::field::content_type, "application/json");
            res.set(http::field::cache_control, "no-store");
            res.body() = body.dump();
        };
        if (req.method() == http::verb::post && (target == "/api/mm" || target == "/api/presets")) {
            const auto remote = sock.remote_endpoint(ec);
            auto [status, body] = post_control(req, args, ec ? "?" : remote.address().to_string(), target);
            json_body(status, body);
        } else if (req.method() != http::verb::get && req.method() != http::verb::head) {
            res.result(http::status::method_not_allowed);
        } else if (target == "/api/presets") {
            json_body(http::status::ok, od::mmctl::presets_json(args.presets, args.user_presets));
        } else if (target == "/api/mm/process") {
            json_body(http::status::ok, g_proc->state());
        } else if (target == "/api/snapshot") {
            auto s = hub().latest();
            res.set(http::field::content_type, "application/json");
            res.set(http::field::cache_control, "no-store");
            res.body() = s ? *s : "null";
        } else if (const auto p = static_file(args.static_dir, target)) {
            std::ifstream in(*p, std::ios::binary);
            std::ostringstream ss;
            ss << in.rdbuf();
            res.set(http::field::content_type, mime(*p));
            res.body() = std::move(ss).str();
        } else {
            res.result(http::status::not_found);
            res.set(http::field::content_type, "text/plain");
            res.body() = args.static_dir.empty()
                             ? "od_web: no --static directory; the UI dev server proxies /ws here\n"
                             : "not found\n";
        }
        res.prepare_payload();
        http::write(sock, res, ec);
        if (ec || !res.keep_alive()) return;
    }
}

void accept_loop(tcp::acceptor& acceptor, const Args& args) {
    od::name_current_thread("od-web-accept");
    for (;;) {
        beast::error_code ec;
        tcp::socket sock(acceptor.get_executor());
        acceptor.accept(sock, ec);
        if (g_stop.load() || !acceptor.is_open()) return;
        if (ec) continue;
        std::thread([s = std::move(sock), &args]() mutable {
            try {
                serve(std::move(s), args);
            } catch (const std::exception&) {
                // client went away mid-write: nothing to clean up
            }
        }).detach();
    }
}

// --- Bus reader --------------------------------------------------------------

// Attaches to the ticker (and trade) buses, keeps a LiveBook, and reattaches
// when the producer restarts. Owned by the main thread.
class Desk {
public:
    explicit Desk(const Args& args) : args_(args) {}

    bool attached() const { return reader_.has_value(); }

    // Drains both buses; returns how many messages it handled.
    int drain() {
        if (!reader_) {
            try_attach();
            return 0;
        }
        int n = 0;
        od::TickerUpdate u;
        for (;;) {
            const auto p = reader_->poll(u);
            if (p == od::bus::FeedBusReader::Poll::Empty) break;
            if (p == od::bus::FeedBusReader::Poll::Lapped) {
                reset_from_snapshot();
                continue;
            }
            book_->apply(u);
            hop_.record(static_cast<std::uint64_t>(std::max<std::int64_t>(0, od::now_ns() - u.parsed_ns)));
            ++updates_;
            ++n;
        }
        if (trades_) {
            od::TradeUpdate t;
            for (;;) {
                const auto p = trades_->poll(t);
                if (p == od::bus::TradeBusReader::Poll::Empty) break;
                if (p == od::bus::TradeBusReader::Poll::Lapped) {
                    trades_->seek_to_end();
                    continue;
                }
                if (t.instrument < table_.size()) {
                    recent_.push_front({table_[t.instrument].name, t.exch_ts_ms, t.taker_buy != 0,
                                        t.price, t.amount, t.iv, t.index_price});
                    if (recent_.size() > 100) recent_.pop_back();
                }
                ++trade_count_;
                ++n;
            }
        }
        if (n == 0) check_producer();
        return n;
    }

    Job job(double window_s) {
        Job j;
        j.feed.bus = args_.bus;
        if (!reader_) return j;
        j.chain = book_->to_chain(reader_->currency());
        auto& f = j.feed;
        f.stats = reader_->stats();
        f.live = book_->live_count();
        f.n_instruments = table_.size();
        f.updates_per_s = updates_ / window_s;
        f.trades_per_s = trade_count_ / window_s;
        f.hop_p50_us = hop_.percentile(0.5) / 1e3;
        f.hop_p99_us = hop_.percentile(0.99) / 1e3;
        f.laps = laps_ + reader_->laps();
        f.stale = stale_;
        j.trades.assign(recent_.begin(), recent_.end());
        updates_ = trade_count_ = 0;
        hop_.reset();
        return j;
    }

private:
    void try_attach() {
        const auto now = od::now_ns();
        if (now < next_check_) return;
        next_check_ = now + 1'000'000'000;
        try {
            reader_.emplace(od::bus::FeedBusReader::open(args_.bus));
        } catch (const std::exception&) {
            return;  // od_feedd not up yet
        }
        table_ = reader_->instruments();
        book_.emplace(table_);
        reset_from_snapshot();
        open_trades();
        std::fprintf(stderr, "od_web: attached to %s (%zu instruments)%s\n", args_.bus.c_str(),
                     table_.size(), trades_ ? ", trades too" : "");
    }

    void open_trades() {
        trades_.reset();
        const auto name = args_.trades_bus.empty() ? "od_trades_" + reader_->currency() : args_.trades_bus;
        try {
            trades_.emplace(od::bus::TradeBusReader::open(name));
            trades_->seek_to_end();
        } catch (const std::exception&) {
            // no trade bus: the tape stays empty
        }
    }

    void reset_from_snapshot() {
        for (const auto& s : reader_->snapshot()) book_->apply(s);
    }

    // A heartbeat older than 2 s means od_feedd died or restarted: reattach to a
    // new segment of the same name if one with a different epoch has appeared.
    void check_producer() {
        const auto now = od::now_ns();
        if (now < next_check_) return;
        next_check_ = now + 200'000'000;
        stale_ = now - reader_->heartbeat_ns() > 2'000'000'000;
        if (!stale_) return;
        try {
            auto fresh = od::bus::FeedBusReader::open(args_.bus);
            if (fresh.epoch() == reader_->epoch()) return;
            laps_ += reader_->laps();
            reader_ = std::move(fresh);
            table_ = reader_->instruments();
            book_.emplace(table_);
            stale_ = false;
            reset_from_snapshot();
            open_trades();
            recent_.clear();
            std::fprintf(stderr, "od_web: reattached to restarted producer on %s\n", args_.bus.c_str());
        } catch (const std::exception&) {
            // producer not back yet: keep serving the last state, flagged stale
        }
    }

    const Args& args_;
    std::optional<od::bus::FeedBusReader> reader_;
    std::optional<od::bus::TradeBusReader> trades_;
    od::InstrumentTable table_;
    std::optional<od::LiveBook> book_;
    std::deque<Trade> recent_;
    od::LatencyHistogram hop_;
    std::uint64_t updates_ = 0, trade_count_ = 0, laps_ = 0;
    std::int64_t next_check_ = 0;
    bool stale_ = false;
};

}  // namespace

int main(int argc, char** argv) {
    Args args;
    if (!parse(argc, argv, args)) {
        std::puts("usage: od_web [--bus SHM_NAME] [--trades-bus SHM_NAME] [--bind ADDR] [--port N]\n"
                  "              [--refresh-ms N] [--static DIR] [--mm SOCKET_PATH|none]\n"
                  "              [--audit FILE] [--presets DIR] [--user-presets DIR] [--mm-bin PATH]\n"
                  "              [--log-dir DIR]");
        return 2;
    }
    const std::string home = std::getenv("HOME") ? std::getenv("HOME") : ".";
    if (args.audit.empty()) args.audit = home + "/.local/state/optionsdesk/audit.jsonl";
    if (args.user_presets.empty()) args.user_presets = home + "/.config/optionsdesk/presets";
    if (args.log_dir.empty()) args.log_dir = home + "/.local/state/optionsdesk/logs";
    if (args.mm_bin.empty()) {
        std::error_code ec;
        args.mm_bin = (fs::read_symlink("/proc/self/exe", ec).parent_path() / "od_mm").string();
    }
    args.presets = fs::absolute(args.presets).string();
    audit().open(args.audit);
    g_proc = new od::mmctl::Process(args.mm_bin, args.log_dir);
    struct sigaction sa {};
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, nullptr);
    sigaction(SIGTERM, &sa, nullptr);
    signal(SIGPIPE, SIG_IGN);  // a client closing mid-write is an error code, not a signal

    if (!args.static_dir.empty() && !fs::is_regular_file(fs::path(args.static_dir) / "index.html"))
        std::fprintf(stderr, "warning: %s/index.html not found (build the UI: cd ui && npm run build)\n",
                     args.static_dir.c_str());

    net::io_context ioc;
    tcp::acceptor acceptor(ioc);
    try {
        const tcp::endpoint ep(net::ip::make_address(args.bind), static_cast<unsigned short>(args.port));
        acceptor.open(ep.protocol());
        acceptor.set_option(net::socket_base::reuse_address(true));
        acceptor.bind(ep);
        acceptor.listen();
    } catch (const std::exception& e) {
        std::fprintf(stderr, "error: cannot listen on %s:%d: %s\n", args.bind.c_str(), args.port, e.what());
        return 1;
    }
    std::fprintf(stderr, "od_web: http://%s:%d/  (WebSocket /ws, reading %s)\n",
                 args.bind == "0.0.0.0" ? "localhost" : args.bind.c_str(), args.port, args.bus.c_str());
    std::thread acceptor_thread([&] { accept_loop(acceptor, args); });

    {
        SnapshotWorker worker;
        Desk desk(args);
        od::name_current_thread("od-web-bus");
        const auto every = std::chrono::milliseconds(args.refresh_ms);
        auto window_start = std::chrono::steady_clock::now();
        bool was_attached = false;
        while (!g_stop.load()) {
            if (desk.drain() == 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            const auto now = std::chrono::steady_clock::now();
            // Publish on schedule, and at once on attach so clients see data immediately.
            if (now - window_start >= every || desk.attached() != was_attached) {
                const double window_s = std::chrono::duration<double>(now - window_start).count();
                worker.post(desk.job(std::max(window_s, 1e-3)));
                window_start = now;
                was_attached = desk.attached();
                g_proc->reap();  // an od_mm we started that has exited leaves no zombie
            }
        }
    }

    beast::error_code ec;
    // close() alone doesn't wake an accept() blocked in another thread on Linux;
    // shutdown(2) on the listening socket does (it returns EINVAL).
    ::shutdown(acceptor.native_handle(), SHUT_RDWR);
    acceptor.close(ec);
    hub().wake();
    acceptor_thread.join();
    return 0;
}
