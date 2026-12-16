/**
 * Product identity and release version shared by the Web and Electron apps.
 * The technical identifier (`omnibuddy`) remains fixed in package names and
 * IPC channels. Local data directories are configured separately below.
 */
const displayName = "OmniBuddy";

export const appConfig = {
  displayName,
  userDataDirectories: {
    packaged: ".omnibuddy",
    development: ".omnibuddy-dev",
  },
  version: "0.1.6",
  /** Version of the separately deployed Linux SSH runtime. */
  remoteRuntimeVersion: "0.2.17",
  appId: "com.omnibuddy.desktop",
  homepage: "https://github.com/cuiyuan0710/omnibuddy",
  maintainer: {
    name: `${displayName} contributors`,
    email: "cuiyuan0710@163.com",
  },
  github: {
    owner: "cuiyuan0710",
    repo: "omnibuddy",
  },
} as const;
