import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export interface AppDirectories {
  home: string;
  dailyCwd: string;
  piAgentDir: string;
  piSessionsDir: string;
  projectFilePath: string;
}

/** Resolve all local data paths beneath the selected development/production home. */
export function resolveAppDirectories(userHome: string, isPackaged: boolean): AppDirectories {
  const home = join(userHome, isPackaged ? ".omni-buddy" : ".omni-buddy-dev");
  const piAgentDir = join(home, "agent");
  return {
    home,
    dailyCwd: join(home, "daily"),
    piAgentDir,
    piSessionsDir: join(piAgentDir, "sessions"),
    projectFilePath: join(home, "projects.json"),
  };
}

/** Create the app-owned working directory and Pi storage roots at startup. */
export async function ensureAppDirectories(directories: AppDirectories): Promise<void> {
  await Promise.all([
    mkdir(directories.dailyCwd, { recursive: true }),
    mkdir(directories.piSessionsDir, { recursive: true }),
  ]);
}
