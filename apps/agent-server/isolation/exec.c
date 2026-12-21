#include <err.h>
#include <errno.h>
#include <sys/ioctl.h>
#include <linux/fs.h>
#include <seccomp.h>
#include <stdint.h>
#include <unistd.h>

// File owners must not be able to change their project number or inheritance.
// Stack this filter on top of Docker's default profile after dropping privileges.
int main(int argc, char **argv) {
    if (getuid() != 1000 || getgid() != 1000 || argc < 2) errx(1, "Invalid Agent launch");
    scmp_filter_ctx filter = seccomp_init(SCMP_ACT_ALLOW);
    if (!filter) errx(1, "Cannot create project protection filter");
    const unsigned int requests[] = { FS_IOC_FSSETXATTR, FS_IOC_SETFLAGS, FS_IOC32_SETFLAGS };
    for (unsigned int i = 0; i < sizeof(requests) / sizeof(*requests); i++) {
        if (seccomp_rule_add(filter, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(ioctl), 1,
                SCMP_A1(SCMP_CMP_MASKED_EQ, UINT32_MAX, requests[i])))
            errx(1, "Cannot protect project attributes");
    }
    if (seccomp_load(filter)) errx(1, "Cannot activate project protection");
    seccomp_release(filter);
    execvp(argv[1], argv + 1);
    err(1, "Starting Agent");
}
