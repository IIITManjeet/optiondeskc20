#include <gtest/gtest.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <functional>
#include <filesystem>
#include <string>
#include <thread>

#include "od/control_socket.hpp"

namespace {

std::string temp_socket(const char* tag) {
    return (std::filesystem::temp_directory_path() /
            ("od_ctl_" + std::to_string(::getpid()) + "_" + tag + ".sock"))
        .string();
}

int connect_to(const std::string& path) {
    const int fd = ::socket(AF_UNIX, SOCK_STREAM, 0);
    sockaddr_un a{};
    a.sun_family = AF_UNIX;
    std::strcpy(a.sun_path, path.c_str());
    if (::connect(fd, reinterpret_cast<sockaddr*>(&a), sizeof a) != 0) {
        ::close(fd);
        return -1;
    }
    timeval tv{0, 20'000};  // recv waits at most 20 ms
    ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    return fd;
}

void send_str(int fd, const std::string& s) {
    ASSERT_EQ(::send(fd, s.data(), s.size(), MSG_NOSIGNAL), ssize_t(s.size()));
}

// Poll the server and read from the client until `lines` newlines have arrived.
std::string read_lines(od::ControlServer& srv, int fd, int lines,
                       const std::function<std::string(std::string_view)>& handle) {
    std::string got;
    char buf[4096];
    for (int i = 0; i < 200 && std::count(got.begin(), got.end(), '\n') < lines; ++i) {
        srv.poll(handle);
        const auto n = ::recv(fd, buf, sizeof buf, 0);
        if (n > 0) got.append(buf, static_cast<std::size_t>(n));
    }
    return got;
}

std::string echo(std::string_view line) { return "got " + std::string(line); }

}  // namespace

TEST(ControlServer, AnswersEachLineInOrderEvenWhenSplitAcrossWrites) {
    const auto path = temp_socket("lines");
    od::ControlServer srv(path);
    const int fd = connect_to(path);
    ASSERT_GE(fd, 0);
    send_str(fd, "{\"a\":1}\n{\"b\"");
    srv.poll(echo);
    send_str(fd, ":2}\r\n\n{\"c\":3}\n");  // CRLF and a blank line are tolerated
    EXPECT_EQ(read_lines(srv, fd, 3, echo), "got {\"a\":1}\ngot {\"b\":2}\ngot {\"c\":3}\n");
    EXPECT_EQ(srv.clients(), 1u);
    ::close(fd);
}

TEST(ControlServer, BroadcastsToEveryClientAndForgetsClosedOnes) {
    const auto path = temp_socket("bcast");
    od::ControlServer srv(path);
    const int a = connect_to(path), b = connect_to(path);
    ASSERT_GE(a, 0);
    ASSERT_GE(b, 0);
    srv.poll(echo);
    ASSERT_EQ(srv.clients(), 2u);
    srv.broadcast("{\"type\":\"mm_status\"}");
    EXPECT_EQ(read_lines(srv, a, 1, echo), "{\"type\":\"mm_status\"}\n");
    EXPECT_EQ(read_lines(srv, b, 1, echo), "{\"type\":\"mm_status\"}\n");
    ::close(a);
    for (int i = 0; i < 50 && srv.clients() > 1; ++i) srv.poll(echo);
    EXPECT_EQ(srv.clients(), 1u);
    ::close(b);
}

TEST(ControlServer, OnlyTheOwnerCanConnect) {
    const auto path = temp_socket("mode");
    od::ControlServer srv(path);
    struct stat st {};
    ASSERT_EQ(::lstat(path.c_str(), &st), 0);
    EXPECT_TRUE(S_ISSOCK(st.st_mode));
    EXPECT_EQ(st.st_mode & 0777, 0600u);
}

TEST(ControlServer, RefusesALiveSocketReplacesAStaleOneAndCleansUp) {
    const auto path = temp_socket("stale");
    {
        od::ControlServer first(path);
        EXPECT_THROW(od::ControlServer second(path), std::runtime_error);  // another od_mm
    }
    EXPECT_FALSE(std::filesystem::exists(path));  // unlinked on exit

    // A socket file left by a process that died: bound, never unlinked.
    const int fd = ::socket(AF_UNIX, SOCK_STREAM, 0);
    sockaddr_un a{};
    a.sun_family = AF_UNIX;
    std::strcpy(a.sun_path, path.c_str());
    ASSERT_EQ(::bind(fd, reinterpret_cast<sockaddr*>(&a), sizeof a), 0);
    ::close(fd);
    ASSERT_TRUE(std::filesystem::exists(path));
    od::ControlServer srv(path);
    const int c = connect_to(path);
    EXPECT_GE(c, 0);
    ::close(c);
}

TEST(ControlServer, DropsAClientThatSendsAnEndlessLine) {
    const auto path = temp_socket("long");
    od::ControlServer srv(path);
    const int fd = connect_to(path);
    ASSERT_GE(fd, 0);
    const std::string chunk(16 * 1024, 'x');
    for (int i = 0; i < 8 && (i == 0 || srv.clients() > 0); ++i) {
        // MSG_NOSIGNAL: once the server hangs up, a send would otherwise raise SIGPIPE.
        ::send(fd, chunk.data(), chunk.size(), MSG_NOSIGNAL);
        srv.poll(echo);
    }
    EXPECT_EQ(srv.clients(), 0u);
    ::close(fd);
}

// `echo '{"cmd":"kill"}' | nc -NU sock`: the command and the end of input arrive
// together. The command must still run and be answered before the server hangs up.
TEST(ControlServer, AnswersTheLastCommandOfAClientThatHalfCloses) {
    const auto path = temp_socket("halfclose");
    od::ControlServer srv(path);
    const int fd = connect_to(path);
    ASSERT_GE(fd, 0);
    int handled = 0;
    auto count = [&](std::string_view line) {
        ++handled;
        return echo(line);
    };
    send_str(fd, "{\"cmd\":\"kill\"}\n");
    ::shutdown(fd, SHUT_WR);
    EXPECT_EQ(read_lines(srv, fd, 1, count), "got {\"cmd\":\"kill\"}\n");
    EXPECT_EQ(handled, 1);
    EXPECT_EQ(srv.clients(), 0u);  // and then it closed
    char c;
    EXPECT_EQ(::recv(fd, &c, 1, 0), 0);  // EOF, not a timeout
    ::close(fd);
}
