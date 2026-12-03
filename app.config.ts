/**
 * Product identity and release version shared by the Web and Electron apps.
 * The technical identifier (`omnibuddy`) remains fixed in package names, IPC
 * channels, and the local data directory.
 */
const displayName = "OmniBuddy";

export const appConfig = {
  displayName,
  version: "0.1.3",
  /** Version of the separately deployed Linux SSH runtime. */
  remoteRuntimeVersion: "0.2.4",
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
