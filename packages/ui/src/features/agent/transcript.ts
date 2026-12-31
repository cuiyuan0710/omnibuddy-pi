import type { ContextCompactionResult, ConversationEvent, ConversationHistoryItem, ConversationPart, ConversationRun, ConversationTool, PromptDelivery } from "@omnibuddy/contracts";
import { format, isSameDay, isSameYear } from "date-fns";

export function formatResponseTime(date: Date, today: Date) {
  if (isSameDay(date, today)) return format(date, "HH:mm");
  return format(date, isSameYear(date, today) ? "M月d日 HH:mm" : "yyyy年M月d日 HH:mm");
}

export function formatContextTokens(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

export function isConversationRun(item: ConversationHistoryItem): item is ConversationRun {
  return "steps" in item;
}

export function promptLabel(run?: ConversationRun) {
  return run?.prompt || run?.attachments?.[0]?.name;
}

export function trailingRun(history: ConversationHistoryItem[]) {
  const item = history.at(-1);
  return item && isConversationRun(item) ? item : undefined;
}

export function updateTranscript(history: ConversationHistoryItem[], event: ConversationEvent): ConversationHistoryItem[] {
  if (event.type === "manual_compaction_start") return history;
  if (event.type === "change_state") {
    const index = history.findIndex((item) => isConversationRun(item) && item.id === event.runId);
    const run = history[index];
    if (!run || !isConversationRun(run) || !run.changes || run.changes.state === event.state) return history;
    const next = history.slice();
    next[index] = { ...run, changes: { ...run.changes, state: event.state } };
    return next;
  }
  const last = trailingRun(history);
  if (event.type === "context_changed" && event.manualCompaction) {
    const { entryId } = event.manualCompaction;
    // A reconnect can deliver both the saved entry and the live notification.
    if (entryId && history.some((item) => !isConversationRun(item) && item.result.entryId === entryId)) return history;
    if (last?.status === "running" || (!entryId && !last && history.length)) return history;
    return [...history, { type: "compaction", result: event.manualCompaction }];
  }
  if (last && last.id === event.runId) {
    if (last.status !== "running") return history;
    if (event.sequence != null && last.sequence != null && event.sequence <= last.sequence) return history;
  }
  if (event.type === "run") {
    if (last?.id !== event.runId && history.some((item) => isConversationRun(item) && item.id === event.runId)) return history;
    if (event.run.replacesRunId) {
      const index = history.findIndex((item) => isConversationRun(item) && item.id === event.run.replacesRunId);
      if (index >= 0) return [...history.slice(0, index), event.run];
    }
    const replace = last && (!last.id || last.id === event.runId);
    return [...(replace ? history.slice(0, -1) : history), event.run];
  }
  if (!last || last.id !== event.runId || last.status !== "running") return history;
  const sequence = event.sequence ?? last.sequence;
  if (event.type === "queue") {
    return [...history.slice(0, -1), { ...last, queue: event.queue, sequence }];
  }
  if (event.type === "context_changed") {
    if (!event.compactions) return history;
    return [...history.slice(0, -1), { ...last, compactions: event.compactions, sequence }];
  }
  if (event.index > last.steps.length) return history;
  const steps = last.steps.slice();
  steps[event.index] = event.step;
  return [...history.slice(0, -1), { ...last, steps, sequence }];
}

export type TranscriptTurn = ConversationRun & { mode?: PromptDelivery; continued?: boolean };

// Navigation and bubbles use the same boundaries. Changes and cancellation still belong to the entire run.
export function transcriptTurns(run: ConversationRun): TranscriptTurn[] {
  const inputs = run.inputs;
  if (!inputs?.length) return [run];
  return [undefined, ...inputs].map((input, index) => {
    const next = inputs[index];
    const start = input?.afterSteps ?? 0;
    const compactions = run.compactions?.slice(input?.afterCompactions ?? 0, next?.afterCompactions)
      .map((item) => ({ ...item, afterSteps: item.afterSteps === null ? null : item.afterSteps - start }));
    return {
      id: run.id, mode: input?.mode, continued: !!next,
      prompt: input?.prompt ?? run.prompt,
      attachments: input ? input.attachments : run.attachments,
      skill: input ? input.skill : run.skill,
      startedAt: input?.deliveredAt ?? run.startedAt,
      finishedAt: next?.deliveredAt ?? run.finishedAt,
      status: next ? "completed" : run.status,
      steps: run.steps.slice(start, next?.afterSteps),
      compactions, changes: next ? undefined : run.changes,
    };
  });
}

type Row = { key: string; streaming: boolean } & (
  | Exclude<ConversationPart, ConversationTool>
  | { type: "tools"; tools: ConversationTool[] }
  | { type: "compaction"; result?: ContextCompactionResult }
);

/** Providers can emit reasoning between or after answer blocks, even in a separate step. */
function answerStart(run: ConversationRun) {
  if (run.status !== "completed") return;
  for (let step = run.steps.length - 1; step >= 0; step--) {
    const parts = run.steps[step].parts;
    let first: number | undefined;
    let explicit: number | undefined;
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i];
      if (part.type === "reasoning" || (part.type === "text" && !part.text.trim())) continue;
      // Never promote a progress update preceding a tool call or commentary.
      if (part.type === "tool" || part.phase === "commentary") {
        if (first === undefined) return;
        break;
      }
      first = i;
      if (part.phase === "final_answer") explicit = i;
    }
    if (first === undefined) continue;
    // In a tool-calling step, only an explicit final answer is unambiguous.
    if (explicit === undefined && parts.some((part) => part.type === "tool")) return;
    return { step, start: explicit ?? first };
  }
}

export function transcriptRows(run: ConversationRun) {
  const answer = answerStart(run);
  const beforePrompt: Row[] = [];
  const process: Row[] = [];
  const final: Row[] = [];
  let nextCompaction = 0;
  // Only a compaction following the actual answer belongs below the answer.
  function addCompactions(afterSteps: number | null) {
    const items = run.compactions;
    while (items?.[nextCompaction]?.afterSteps === afterSteps) {
      const key = `compact-${nextCompaction}`;
      const { result } = items[nextCompaction++];
      const rows = afterSteps === null ? beforePrompt : final.length ? final : process;
      rows.push({ type: "compaction", key, streaming: false, result });
    }
  }
  addCompactions(null);
  addCompactions(0);
  run.steps.forEach((step, index) => {
    step.parts.forEach((part, i) => {
      const key = `${index}.${i}`;
      const streaming = step.streaming && i === step.parts.length - 1;
      if (part.type === "tool") {
        const previous = process.at(-1);
        if (previous?.type === "tools") previous.tools.push(part);
        else process.push({ type: "tools", key, tools: [part], streaming: false });
      } else if (part.text.trim()) {
        const row = { ...part, key, streaming };
        if (row.type === "text" && index === answer?.step && i >= answer.start) final.push(row);
        else process.push(row);
      }
    });
    addCompactions(index + 1);
  });
  const answerText = final.filter((row) => row.type === "text").map((row) => row.text).join("\n\n");
  return { beforePrompt, process, final, answerText };
}
