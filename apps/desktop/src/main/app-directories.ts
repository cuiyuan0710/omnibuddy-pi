import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { appConfig } from "../../../../app.config.js";

export interface AppDirectories {
  home: string;
  dailyCwd: string;
  piAgentDir: string;
  piSessionsDir: string;
  resourceAgentDir: string;
  projectFilePath: string;
}

/** Resolve app data paths and the corresponding global resource directory. */
export function resolveAppDirectories(userHome: string, isPackaged: boolean): AppDirectories {
  const dataDirectory = isPackaged
    ? appConfig.userDataDirectories.packaged
    : appConfig.userDataDirectories.development;
  const home = join(userHome, dataDirectory);
  const piAgentDir = join(home, "agent");
  return {
    home,
    dailyCwd: join(home, "daily"),
    piAgentDir,
    piSessionsDir: join(piAgentDir, "sessions"),
    resourceAgentDir: piAgentDir,
    projectFilePath: join(home, "projects.json"),
  };
}

/** Create the app-owned working directory, Pi storage roots, and global Skills directory. */
export async function ensureAppDirectories(directories: AppDirectories): Promise<void> {
  await Promise.all([
    mkdir(directories.dailyCwd, { recursive: true }),
    mkdir(directories.piSessionsDir, { recursive: true }),
    mkdir(join(directories.resourceAgentDir, "skills"), { recursive: true }),
  ]);
}
