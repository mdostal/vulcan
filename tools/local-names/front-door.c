// Linux port-80 launcher. Only this executable receives cap_net_bind_service.
// Bind fixed loopback addresses before running any application code.
#include <errno.h>
#include <linux/capability.h>
#include <netinet/in.h>
#include <stdio.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

static int listener(int family, const void *addr, socklen_t len) {
    int fd = socket(family, SOCK_STREAM, 0);
    int yes = 1;
    if (fd < 0) return -1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    if (bind(fd, addr, len) || listen(fd, SOMAXCONN)) {
        int error = errno;
        close(fd);
        errno = error;
        return -1;
    }
    return fd;
}

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    struct __user_cap_header_struct hdr = { .version = _LINUX_CAPABILITY_VERSION_3 };
    struct __user_cap_data_struct caps[2] = {0};
    int v4 = -1, v6 = -1;
    if (!syscall(SYS_capget, &hdr, caps) &&
        (caps[0].effective & (1U << CAP_NET_BIND_SERVICE))) {
        struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(80),
                                 .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
        struct sockaddr_in6 b = { .sin6_family = AF_INET6, .sin6_port = htons(80),
                                   .sin6_addr = IN6ADDR_LOOPBACK_INIT };
        v4 = listener(AF_INET, &a, sizeof(a));
        if (v4 >= 0) {
            v6 = listener(AF_INET6, &b, sizeof(b));
            if (v6 < 0 && errno == EADDRINUSE) {
                close(v4);
                v4 = -1;
            }
        }
    }

    // Never pass privileges to the interpreter, even with crafted arguments.
    struct __user_cap_data_struct empty[2] = {0};
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || syscall(SYS_capset, &hdr, empty))
        return 1;
    char ipv4[16], ipv6[16];
    snprintf(ipv4, sizeof(ipv4), "%d", v4);
    snprintf(ipv6, sizeof(ipv6), "%d", v6);
    execl(argv[1], argv[1], "--", argv[2], argv[3], ipv4, ipv6, (char *)NULL);
    return 1;
}
