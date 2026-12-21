// Linux 5.14+ can address the bind mount by fd without exposing host block devices.
#define _GNU_SOURCE
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <linux/dqblk_xfs.h>
#include <linux/fs.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/quota.h>
#include <sys/syscall.h>
#include <unistd.h>

static const uint64_t limit_kib = 20ULL * 1024 * 1024;
static unsigned int project;
static dev_t device;

static struct fsxattr attributes(int fd, const char *path) {
    struct fsxattr attrs = {0};
    if (ioctl(fd, FS_IOC_FSGETXATTR, &attrs)) err(1, "Reading project for %s", path);
    return attrs;
}

// The old runtime is stopped before migration. Never follow links or open devices.
static int assign(const char *path, const struct stat *st, int type, struct FTW *walk) {
    (void)walk;
    if (type == FTW_NS || type == FTW_DNR || st->st_dev != device)
        errx(1, "Cannot inspect project member %s", path);
    if (!S_ISREG(st->st_mode) && !S_ISDIR(st->st_mode)) return 0;
    int fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) err(1, "Opening %s", path);
    struct fsxattr attrs = attributes(fd, path);
    if (attrs.fsx_projid && attrs.fsx_projid != project)
        errx(1, "Refusing to change an unrelated project on %s", path);
    unsigned int flags = S_ISDIR(st->st_mode) ? FS_XFLAG_PROJINHERIT : 0;
    if (attrs.fsx_projid != project || (attrs.fsx_xflags & flags) != flags) {
        attrs.fsx_projid = project;
        attrs.fsx_xflags |= flags;
        if (ioctl(fd, FS_IOC_FSSETXATTR, &attrs)) err(1, "Setting project for %s", path);
        attrs = attributes(fd, path);
        if (attrs.fsx_projid != project || (attrs.fsx_xflags & flags) != flags)
            errx(1, "Project assignment not supported at %s", path);
    }
    close(fd);
    return 0;
}

static struct dqblk quota(int fd) {
    struct dqblk q = {0};
    if (syscall(SYS_quotactl_fd, fd, QCMD(Q_GETQUOTA, PRJQUOTA), project, &q) && errno != ENOENT)
        err(1, "Reading project %u", project);
    return q;
}

int main(int argc, char **argv) {
    if (argc != 2 && argc != 4) errx(1, "Use quota-check <directory> [<project> apply|verify]");
    int fd = open(argv[1], O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) err(1, "Opening %s", argv[1]);
    struct fs_quota_statv state = { .qs_version = FS_QSTATV_VERSION1 };
    if (syscall(SYS_quotactl_fd, fd, QCMD(Q_XGETQSTATV, PRJQUOTA), 0, &state)) {
        int unsupported = errno == ENOSYS || errno == EOPNOTSUPP || errno == ESRCH;
        err(unsupported ? 2 : 1, "Checking project quotas (requires Linux 5.14+ and prjquota)");
    }
    // Exit 2 identifies a confirmed policy violation, as opposed to a failed probe.
    if (!(state.qs_flags & FS_QUOTA_PDQ_ENFD)) errx(2, "Project quota enforcement is disabled");
    struct fsxattr root = attributes(fd, argv[1]);
    if (argc == 2) return 0;

    char *end;
    unsigned long value = strtoul(argv[2], &end, 10);
    if (*end || value <= 1000000 || value > INT32_MAX) errx(1, "Invalid project ID");
    project = value;
    if (fchdir(fd)) err(1, "Opening environment directory");
    struct stat st;
    if (fstat(fd, &st)) err(1, "Reading environment filesystem");
    device = st.st_dev;
    struct dqblk current = quota(fd);
    if (!strcmp(argv[3], "apply")) {
        if (root.fsx_projid != project && (current.dqb_curinodes || current.dqb_curspace ||
            current.dqb_bhardlimit || current.dqb_bsoftlimit || current.dqb_ihardlimit || current.dqb_isoftlimit))
            errx(1, "Project %u is already in use on this filesystem", project);
        if (nftw(".", assign, 32, FTW_PHYS)) err(1, "Assigning project %u", project);
        current = quota(fd);
        if (current.dqb_curspace > limit_kib * 1024)
            errx(1, "Existing data exceeds 20 GiB. Free space before starting this environment");
        struct dqblk limit = { .dqb_bhardlimit = limit_kib, .dqb_valid = QIF_BLIMITS };
        if (syscall(SYS_quotactl_fd, fd, QCMD(Q_SETQUOTA, PRJQUOTA), project, &limit))
            err(1, "Setting project %u hard limit", project);
        current = quota(fd);
    } else if (strcmp(argv[3], "verify")) errx(1, "Unknown quota operation");

    const char *dirs[] = { ".", "session", "workspace" };
    for (size_t i = 0; i < sizeof(dirs) / sizeof(*dirs); ++i) {
        int dir = openat(fd, dirs[i], O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (dir < 0 || fstat(dir, &st) || st.st_dev != device)
            errx(2, "Invalid project directory %s", dirs[i]);
        struct fsxattr attrs = attributes(dir, dirs[i]);
        if (attrs.fsx_projid != project || !(attrs.fsx_xflags & FS_XFLAG_PROJINHERIT))
            errx(2, "Project inheritance mismatch at %s", dirs[i]);
        close(dir);
    }
    if (current.dqb_bhardlimit != limit_kib) errx(2, "Missing 20 GiB project hard limit");
    printf("project=%u used=%llu limit=%llu\n", project,
        (unsigned long long)current.dqb_curspace, (unsigned long long)current.dqb_bhardlimit * 1024);
    return 0;
}
