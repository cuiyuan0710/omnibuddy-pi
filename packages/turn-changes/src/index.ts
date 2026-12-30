import type { ChangeAction, FileChangeDiff } from "@omnibuddy/contracts";
import { resolve } from "node:path";
import { createCapture, type TurnSummary } from "./capture.ts";
import { summary } from "./patch.ts";
import { openStore } from "./store.ts";

export type { TurnSummary };
export { readGitReview } from "./git-review.ts";
export type TurnChangeStore = ReturnType<typeof openTurnChangeStore>;
export type TurnCapture = ReturnType<TurnChangeStore["begin"]>;
const key = (cwd: string) => process.platform === "win32" ? resolve(cwd).toLowerCase() : resolve(cwd);

// The host owns one store. Session indexes and patches stay on that host, including for SSH.
export function openTurnChangeStore(agentDir: string) {
  const store = openStore(agentDir);
  const live = new Map<string, { sessionId: string; cwd: string; capture: ReturnType<typeof createCapture> }>();
  const applying = new Set<string>();

  return {
    begin(sessionId: string, cwd: string, runId: string) {
      if (applying.has(key(cwd))) throw new Error("工作区正在恢复文件，请稍后再发送。");
      const capture = createCapture(cwd);
      live.set(runId, { sessionId, cwd: key(cwd), capture });
      return {
        prepare: capture.prepare,
        tool(id: string, native?: string) {
          const diff = capture.tool(id, native);
          return diff && summary(diff);
        },
        async finish(sessionFile?: string): Promise<{ record?: TurnSummary; warning?: string }> {
          try {
            const { detail, record, incomplete } = capture.seal();
            const warning = incomplete ? "部分文件无法读取或超过记录限制，仅保留可审查的变更。" : undefined;
            if (!detail.files.length) return { warning };
            await store.save(sessionId, cwd, runId, sessionFile, record, detail);
            return { record, warning };
          } catch (error) {
            console.warn("保存变更记录失败", error);
            return { warning: "本轮变更过大或保存失败，无法通过审查面板恢复。" };
          } finally {
            live.delete(runId);
          }
        },
      };
    },
    async list(sessionId: string, cwd: string) {
      const index = await store.load(sessionId, cwd).catch((error) => {
        console.warn("读取变更索引失败", error);
        return undefined;
      });
      return new Map<string, TurnSummary>(index?.entries.map((entry) => [entry.runId, entry]));
    },
    async read(sessionId: string, cwd: string, runId: string, toolId?: string): Promise<FileChangeDiff[]> {
      const current = live.get(runId);
      if (current && current.sessionId === sessionId && current.cwd === key(cwd) && toolId) {
        const change = current.capture.tool(toolId);
        if (change) return [change];
      }
      const { detail } = await store.read(sessionId, cwd, runId);
      if (!toolId) return detail.files.map(({ diff }) => diff);
      const call = detail.calls.find(({ id }) => id === toolId) ?? detail.files.find((file) => file.toolId === toolId);
      if (!call) throw new Error("未找到本次工具调用的变更。");
      return [call.diff];
    },
    preview: store.preview,
    async apply(sessionId: string, cwd: string, runId: string, action: ChangeAction) {
      const workspace = key(cwd);
      if (applying.has(workspace) || [...live.values()].some((turn) => turn.cwd === workspace)) {
        throw new Error("工作区正在处理其他任务，请稍后重试。");
      }
      applying.add(workspace);
      try {
        return await store.apply(sessionId, cwd, runId, action);
      } finally {
        applying.delete(workspace);
      }
    },
    remove: store.remove,
  };
}
