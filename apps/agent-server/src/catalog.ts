import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createPiSessionRecord, findPiSessionFile, listPiSessions, piPromptTitle, type PiSessionRecord } from "@omnibuddy/agent-pi";
import { attachmentPolicy, type AgentModelSelection, type CloudApi, type CloudChange, type ConversationSummary, type WorkspaceFileScope } from "@omnibuddy/contracts";
import { isProjectId, openProjectStore } from "@omnibuddy/project-store";
import { openAttachmentStore } from "@omnibuddy/project-store/attachments";
import { workspaceFiles } from "@omnibuddy/project-store/workspace-files";
import { readGitReview } from "@omnibuddy/turn-changes";
import { createRequestLedger } from "./requests.ts";
import { registerMedia } from "./media.ts";

const sessionIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const dailyListBatchSize = 8;

function summary(session: PiSessionRecord): ConversationSummary {
  const first = session.firstMessage === "(no messages)" ? "" : piPromptTitle(session.firstMessage).trim().slice(0, 100);
  return {
    id: session.id, cwd: session.cwd, title: session.name || first || "新对话",
    createdAt: session.created.getTime(), modifiedAt: session.modified.getTime(),
  };
}

// Old releases only materialized Pi files after the first prompt. Import those
// empty sessions once, leaving both existing transcripts and old tables intact.
async function importEmptySessions(db: DatabaseSync, agentDir: string) {
  const version = db.prepare("PRAGMA user_version").get();
  if (version?.user_version !== 0) return;
  const hasTable = (name: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (hasTable("sessions")) {
    const model = hasTable("session_models")
      ? db.prepare("SELECT providerId, modelId, thinkingLevel FROM session_models WHERE sessionId = ?") : undefined;
    const rows = db.prepare("SELECT id, cwd, createdAt FROM sessions WHERE createdAt = modifiedAt").all();
    for (const row of rows) {
      const { id, cwd, createdAt } = row as { id: string; cwd: string; createdAt: number };
      const options = { agentDir, cwd, persistEmptySessions: true };
      if (!sessionIdPattern.test(id) || findPiSessionFile(options, id)) continue;
      const selection = model?.get(id) as unknown as AgentModelSelection | undefined;
      await createPiSessionRecord(options, id, { createdAt, model: selection });
    }
  }
  db.exec("PRAGMA user_version = 1");
}

/** Only server-selected paths can become Pi working directories. Never follow a workspace symlink. */
async function verifyDirectory(path: string) {
  if (await realpath(path) !== path || !(await stat(path)).isDirectory()) {
    throw new Error("工作目录无效或包含符号链接。");
  }
  return path;
}

export async function openCatalog(agentDir: string, root: string, publish: (change: CloudChange) => void) {
  const daily = join(root, ".daily");
  await mkdir(daily, { recursive: true });
  await verifyDirectory(daily);
  const store = openProjectStore(agentDir, "cloud");
  let executeWrite;
  try {
    await importEmptySessions(store.db, agentDir);
    executeWrite = createRequestLedger(store.db);
  } catch (error) {
    store.close();
    throw error;
  }

  function projectPath(id: string) {
    const { path } = store.get(id);
    if (!isProjectId(id) || path !== join(root, id)) throw new Error("工作目录无效。");
    return verifyDirectory(path);
  }

  async function reader(scope: WorkspaceFileScope) {
    if (scope?.kind === "project" && typeof scope.projectId === "string" && scope.hostId == null) {
      return workspaceFiles(await projectPath(scope.projectId));
    }
    if (scope?.kind === "daily" && typeof scope.sessionId === "string" && sessionIdPattern.test(scope.sessionId)) {
      const cwd = await verifyDirectory(join(daily, scope.sessionId));
      if (findPiSessionFile({ agentDir, cwd }, scope.sessionId)) return workspaceFiles(cwd);
    }
    throw new Error("文件工作区无效。");
  }

  const files: CloudApi["files"] = {
    async listDirectory(scope, path) { return (await reader(scope)).listDirectory(path); },
    async readPreview(scope, path) { return (await reader(scope)).readPreview(path); },
    async readDocumentRange(scope, path, range) { return (await reader(scope)).readDocumentRange(path, range); },
    async readMediaRange(scope, path, range) { return (await reader(scope)).readMediaRange(path, range); },
    async prepareMedia(scope, path, version) {
      const source = await files.readPreview(scope, path);
      if ((source?.kind !== "audio" && source?.kind !== "video") || source.version !== version) {
        throw new Error("文件已变化，请刷新后重试");
      }
      return registerMedia(source, (range) => files.readMediaRange(scope, path, range));
    },
    async gitStatus(scope) { return (await reader(scope)).gitStatus(); },
    async gitReview(scope, request) {
      const workspace = await reader(scope);
      return readGitReview(await workspace.localPath(""), request);
    },
    async searchFiles(scope, query, options) { return (await reader(scope)).searchFiles(query, options); },
  };

  const projects: CloudApi["projects"] = {
    async list() {
      return store.list();
    },
    async openWorkspace(name) {
      const record = store.openWorkspace(root, name);
      publish({ type: "projects" });
      return record;
    },
    async rename(id, name) {
      store.rename(id, name);
      publish({ type: "projects" });
    },
    async remove(id) {
      store.remove(id);
      publish({ type: "projects", removedId: id });
    },
  };

  async function sessionProject(id: string, cwd: string) {
    if (typeof id !== "string" || !sessionIdPattern.test(id) || typeof cwd !== "string") throw new Error("会话参数无效。");
    if (cwd === join(daily, id)) {
      await verifyDirectory(cwd);
      return undefined;
    }
    const projectId = store.findId(cwd);
    if (!projectId) throw new Error("会话目录无效。");
    await projectPath(projectId);
    return projectId;
  }

  const attachments = openAttachmentStore(store.db, join(root, ".attachments"), attachmentPolicy, async ({ sessionId, cwd }) => {
    await sessionProject(sessionId, cwd);
    if (!findPiSessionFile({ agentDir, cwd }, sessionId)) throw new Error("会话不存在。");
  });

  return {
    attachments,
    dailyRoot: daily,
    projects,
    conversations: store.conversations,
    files,
    executeWrite,
    projectPath,
    async list(projectId?: string) {
      if (projectId != null) {
        const cwd = await projectPath(projectId);
        return (await listPiSessions({ agentDir, cwd })).map((session) => store.conversations.apply(summary(session)));
      }
      // Each daily conversation has its own working directory. Avoid scanning
      // unrelated projects, including those removed from the sidebar.
      await verifyDirectory(daily);
      const items: ConversationSummary[] = [];
      const folders = (await readdir(daily, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && sessionIdPattern.test(entry.name));
      for (let i = 0; i < folders.length; i += dailyListBatchSize) {
        await Promise.all(folders.slice(i, i + dailyListBatchSize).map(async ({ name }) => {
          const cwd = join(daily, name);
          const session = (await listPiSessions({ agentDir, cwd })).find((item) => item.id === name);
          if (session) items.push(store.conversations.apply(summary(session)));
        }));
      }
      return items.sort((a, b) => b.modifiedAt - a.modifiedAt);
    },
    async create(projectId: string | undefined, id: string): Promise<ConversationSummary> {
      const cwd = projectId != null ? await projectPath(projectId) : join(daily, id);
      if (projectId == null) {
        await verifyDirectory(daily);
        await mkdir(cwd);
      }
      const record = await createPiSessionRecord({ cwd, agentDir, persistEmptySessions: true }, id);
      publish({ type: "sessions", projectId: projectId ?? undefined });
      return summary(record);
    },
    sessionProject,
    close() { attachments.close(); store.close(); },
  };
}

