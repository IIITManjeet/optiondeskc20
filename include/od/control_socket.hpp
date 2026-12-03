#pragma once
// A local control channel: newline-delimited JSON over a Unix domain socket.
//
// od_mm listens; od_web (or `nc -U /tmp/od_mm_BTC.sock`) connects,
// receives a status line about once a second and sends commands, one JSON object
// per line, each answered with one reply line. The socket file is mode 0600, so only
// the user running od_mm can command it, and nothing off the machine can reach it.
//
// Single-threaded and non-blocking: the owner calls poll() from its own loop, so the
// handler runs on the owner's thread and needs no locking.

#include <cstddef>
#include <functional>
#include <string>
#include <string_view>
#include <vector>

namespace od {

class ControlServer {
public:
    static constexpr std::size_t kMaxLine = 64 * 1024;          // longer: client dropped
    static constexpr std::size_t kMaxPending = 8 * 1024 * 1024;  // unsent bytes: client dropped

    // Binds `path`. A leftover socket file from a process that died is replaced; one
    // that another process is still listening on is an error. Throws on failure.
    explicit ControlServer(std::string path);
    ~ControlServer();
    ControlServer(const ControlServer&) = delete;
    ControlServer& operator=(const ControlServer&) = delete;

    // Accept new clients, read what they sent, and answer each complete line with
    // handle(line), plus a newline. Never blocks.
    void poll(const std::function<std::string(std::string_view)>& handle);
    // Send one line (a newline is added) to every client. A client that has fallen
    // more than kMaxPending behind is dropped rather than buffered without bound.
    void broadcast(std::string_view line);

    std::size_t clients() const { return clients_.size(); }
    const std::string& path() const { return path_; }

private:
    struct Client {
        int fd;
        std::string in, out;
    };
    bool queue(Client& c, std::string_view line);  // false: drop the client
    bool flush(Client& c);                         // false: drop the client
    void drop_dead(std::vector<bool>& dead);

    std::string path_;
    int listen_fd_ = -1;
    std::vector<Client> clients_;
};

}  // namespace od
