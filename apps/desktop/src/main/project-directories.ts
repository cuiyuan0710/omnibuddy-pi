import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, posix as posixPath } from "node:path";

import type { RemoteWorkspaceSummary, WorkspaceProject } from "@omnibuddy/contracts";
import { removePiSessionsForCwd } from "@omnibuddy/agent-pi";

/** Desktop-owned directory bookmarks used to organize local workspaces. */
export class ProjectDirectories {
  private queued: Promise<unknown> = Promise.resolve();

  public constructor(
    private readonly filePath: string,
    private readonly piAgentDir: string,
  ) {}

  public list(): Promise<WorkspaceProject[]> {
    return this.run(() => this.read());
  }

  public add(directory: string): Promise<WorkspaceProject> {
    return this.run(async () => {
      const path = await realpath(directory);
      if (!(await stat(path)).isDirectory()) throw new Error("请选择项目文件夹");
      const projects = await this.read();
      const existing = projects.find((project) => this.samePath(project.path, path));
      if (existing) return existing;
      const project = { id: randomUUID(), name: basename(path) || path, path };
      await this.write([...projects, project]);
      return project;
    });
  }

  public addRemoteWorkspace(hostId: string, workspace: RemoteWorkspaceSummary): Promise<WorkspaceProject> {
    return this.run(async () => {
      if (!hostId.trim() || !isRemoteWorkspacePath(workspace.path, workspace.name)) {
        throw new Error("远程工作目录信息无效");
      }
      const projects = await this.read();
      const existing = projects.find((project) => project.hostId === hostId && project.path === workspace.path);
      if (existing) return existing;
      const project: WorkspaceProject = { id: randomUUID(), name: workspace.name, path: workspace.path, hostId };
      await this.write([...projects, project]);
      return project;
    });
  }

  public rename(projectId: string, name: string): Promise<void> {
    return this.run(async () => {
      const projects = await this.read();
      if (!name.trim()) throw new Error("项目名称不能为空");
      if (!projects.some((project) => project.id === projectId)) throw new Error("项目不存在");
      await this.write(projects.map((project) => project.id === projectId ? { ...project, name: name.trim() } : project));
    });
  }

  public remove(projectId: string): Promise<void> {
    return this.run(async () => {
      const projects = await this.read();
      const project = projects.find((candidate) => candidate.id === projectId);
      await this.write(projects.filter((project) => project.id !== projectId));
      if (project && !project.hostId) {
        await removePiSessionsForCwd({ cwd: project.path, agentDir: this.piAgentDir });
      }
    });
  }

  private samePath(left: string, right: string): boolean {
    return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
  }

  private async read(): Promise<WorkspaceProject[]> {
    let source: string;
    try {
      source = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const value: unknown = JSON.parse(source);
    if (!Array.isArray(value) || !value.every(isWorkspaceProject)) throw new Error("项目目录配置格式无效");
    return value;
  }

  private async write(projects: WorkspaceProject[]): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(projects, null, 2), "utf8");
    await rename(temporaryPath, this.filePath);
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queued.then(operation);
    this.queued = result.catch(() => undefined);
    return result;
  }
}

function isWorkspaceProject(value: unknown): value is WorkspaceProject {
  if (!value || typeof value !== "object") return false;
  const project = value as Record<string, unknown>;
  if (typeof project.id !== "string" || typeof project.name !== "string" || typeof project.path !== "string") return false;
  if (project.hostId === undefined) return isAbsolute(project.path);
  return typeof project.hostId === "string" && Boolean(project.hostId.trim()) &&
    isRemoteWorkspacePath(project.path, project.name);
}

function isRemoteWorkspacePath(path: string, name: string): boolean {
  return Boolean(name.trim()) && name !== "." && name !== ".." &&
    !/[\\/\0-\x1f\x7f]/u.test(name) && Buffer.byteLength(name, "utf8") <= 255 &&
    posixPath.isAbsolute(path) && posixPath.normalize(path) === path && posixPath.basename(path) === name;
}
