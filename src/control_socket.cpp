#include "od/control_socket.hpp"

#include <fcntl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include <cerrno>
#include <cstring>
#include <stdexcept>

namespace od {

namespace {

sockaddr_un address(const std::string& path) {
    sockaddr_un a{};
    a.sun_family = AF_UNIX;
    if (path.empty() || path.size() >= sizeof a.sun_path)
        throw std::runtime_error("control socket path too long or empty: " + path);
    std::memcpy(a.sun_path, path.c_str(), path.size() + 1);
    return a;
}

std::runtime_error sys_error(const std::string& what) {
    return std::runtime_error(what + ": " + std::strerror(errno));
}

void set_nonblocking(int fd) { ::fcntl(fd, F_SETFL, ::fcntl(fd, F_GETFL) | O_NONBLOCK); }

// Is something listening on `path`? (A socket file outlives a crashed process.)
bool someone_listening(const sockaddr_un& a) {
    const int fd = ::socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return false;
    const bool up = ::connect(fd, reinterpret_cast<const sockaddr*>(&a), sizeof a) == 0;
    ::close(fd);
    return up;
}

}  // namespace

ControlServer::ControlServer(std::string path) : path_(std::move(path)) {
    const auto a = address(path_);
    struct stat st {};
    if (::lstat(path_.c_str(), &st) == 0) {
        if (!S_ISSOCK(st.st_mode)) throw std::runtime_error(path_ + " exists and is not a socket");
        if (someone_listening(a)) throw std::runtime_error(path_ + " is in use (another od_mm?)");
        ::unlink(path_.c_str());
    }
    listen_fd_ = ::socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (listen_fd_ < 0) throw sys_error("socket");
    // Owner-only from the moment the file exists, not just after a chmod.
    const mode_t old = ::umask(0177);
    const int rc = ::bind(listen_fd_, reinterpret_cast<const sockaddr*>(&a), sizeof a);
    ::umask(old);
    if (rc != 0 || ::listen(listen_fd_, 8) != 0) {
        const auto err = sys_error("bind " + path_);
        ::close(listen_fd_);
        throw err;
    }
    set_nonblocking(listen_fd_);
}

ControlServer::~ControlServer() {
    for (const auto& c : clients_) ::close(c.fd);
    if (listen_fd_ >= 0) {
        ::close(listen_fd_);
        ::unlink(path_.c_str());
    }
}

bool ControlServer::queue(Client& c, std::string_view line) {
    if (c.out.size() + line.size() + 1 > kMaxPending) return false;
    c.out.append(line);
    c.out.push_back('\n');
    return flush(c);
}

bool ControlServer::flush(Client& c) {
    while (!c.out.empty()) {
        const auto n = ::send(c.fd, c.out.data(), c.out.size(), MSG_NOSIGNAL);
        if (n > 0) {
            c.out.erase(0, static_cast<std::size_t>(n));
            continue;
        }
        if (n < 0 && errno == EINTR) continue;
        return n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK);  // full: try again later
    }
    return true;
}

void ControlServer::drop_dead(std::vector<bool>& dead) {
    for (std::size_t i = clients_.size(); i-- > 0;) {
        if (!dead[i]) continue;
        ::close(clients_[i].fd);
        clients_.erase(clients_.begin() + static_cast<std::ptrdiff_t>(i));
    }
}

void ControlServer::poll(const std::function<std::string(std::string_view)>& handle) {
    for (;;) {
        const int fd = ::accept4(listen_fd_, nullptr, nullptr, SOCK_NONBLOCK | SOCK_CLOEXEC);
        if (fd < 0) break;
        clients_.push_back({fd, {}, {}});
    }
    std::vector<bool> dead(clients_.size(), false);
    char buf[4096];
    for (std::size_t i = 0; i < clients_.size(); ++i) {
        auto& c = clients_[i];
        // eof: the client has finished sending (`nc -N` after one command). Its last
        // lines still get answered before we close.
        bool eof = false;
        for (;;) {
            const auto n = ::recv(c.fd, buf, sizeof buf, 0);
            if (n > 0) {
                c.in.append(buf, static_cast<std::size_t>(n));
                continue;
            }
            if (n < 0 && errno == EINTR) continue;
            if (n == 0) eof = true;
            else if (errno != EAGAIN && errno != EWOULDBLOCK) dead[i] = true;  // broken
            break;
        }
        std::size_t start = 0;
        for (std::size_t nl; !dead[i] && (nl = c.in.find('\n', start)) != std::string::npos; start = nl + 1) {
            std::string_view line(c.in.data() + start, nl - start);
            if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
            if (line.empty()) continue;
            if (!queue(c, handle(line))) dead[i] = true;
        }
        c.in.erase(0, start);
        if (c.in.size() > kMaxLine) dead[i] = true;
        if (!dead[i] && !flush(c)) dead[i] = true;
        if (eof) dead[i] = true;  // replies are flushed (or in the kernel buffer) by now
    }
    drop_dead(dead);
}

void ControlServer::broadcast(std::string_view line) {
    std::vector<bool> dead(clients_.size(), false);
    for (std::size_t i = 0; i < clients_.size(); ++i) dead[i] = !queue(clients_[i], line);
    drop_dead(dead);
}

}  // namespace od
