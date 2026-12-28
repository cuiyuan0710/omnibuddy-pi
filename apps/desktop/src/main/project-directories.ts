import { readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, posix as posixPath } from "node:path";
import type { RemoteWorkspaceSummary, WorkspaceProject } from "@omnibuddy/contracts";
import { isProjectId, openProjectStore } from "@omnibuddy/project-store";

async function readLegacyBookmarks(home: string): Promise<WorkspaceProject[]> {
  let source: string;
  try {
    source = await readFile(join(home, "projects.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const value: unknown = JSON.parse(source);
  if (!Array.isArray(value) || !value.every(isWorkspaceProject)) throw new Error("项目目录配置格式无效");
  return value;
}

/** All Desktop windows and IPC handlers share this profile's catalog. */
export async function openProjectDirectories(home: string) {
  const store = openProjectStore(home, "desktop");
  try {
    if (store.db.prepare("PRAGMA user_version").get()?.user_version === 0) {
      store.importBookmarks(await readLegacyBookmarks(home));
    }
  } catch (error) {
    store.close();
    throw error;
  }

  return {
    db: store.db,
    home,
    conversations: store.conversations,
    list: store.list,
    get: store.get,
    rename: store.rename,
    remove: store.remove,
    close: store.close,
    async add(directory: string) {
      const path = await realpath(directory);
      if (!(await stat(path)).isDirectory()) throw new Error("请选择项目文件夹");
      return store.open(basename(path) || path, path);
    },
    addRemoteWorkspace(hostId: string, workspace: RemoteWorkspaceSummary) {
      if (!hostId.trim() || !isRemoteWorkspacePath(workspace.path, workspace.name)) {
        throw new Error("远程工作目录信息无效");
      }
      const folder = posixPath.basename(workspace.path);
      return store.open(workspace.name, workspace.path, hostId, isProjectId(folder) ? folder : undefined);
    },
  };
}

export type ProjectDirectories = Awaited<ReturnType<typeof openProjectDirectories>>;

function isWorkspaceProject(value: unknown): value is WorkspaceProject {
  if (!value || typeof value !== "object") return false;
  const project = value as Record<string, unknown>;
  if (typeof project.id !== "string" || typeof project.name !== "string" || typeof project.path !== "string") return false;
  if (project.hostId === undefined) return isAbsolute(project.path);
  // A display name may have been edited independently of the remote folder name.
  return typeof project.hostId === "string" && Boolean(project.hostId.trim()) &&
    isRemoteWorkspacePath(project.path, posixPath.basename(project.path));
}

function isRemoteWorkspacePath(path: string, name: string): boolean {
  const folder = posixPath.basename(path);
  return Boolean(name.trim()) && !/[\x00-\x1f\x7f]/u.test(name) &&
    posixPath.isAbsolute(path) && posixPath.normalize(path) === path && !path.endsWith("/") &&
    !/[\\\x00-\x1f\x7f]/u.test(folder) && (isProjectId(folder) || folder === name);
}
