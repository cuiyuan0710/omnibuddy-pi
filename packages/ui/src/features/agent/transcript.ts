import type { ConversationEvent, ConversationPart, ConversationRun, ConversationTool } from "@omnibuddy/contracts";

export function updateTranscript(runs: ConversationRun[], event: ConversationEvent): ConversationRun[] {
  const last = runs.at(-1);
  if (last?.id === event.runId) {
    if (last.status !== "running") return runs;
    if (event.sequence != null && last.sequence != null && event.sequence <= last.sequence) return runs;
  }
  if (event.type === "run") {
    if (last?.id !== event.runId && runs.some((run) => run.id === event.runId)) return runs;
    const replace = last && (!last.id || last.id === event.runId);
    return [...(replace ? runs.slice(0, -1) : runs), event.run];
  }
  if (event.type !== "step" || last?.id !== event.runId || last.status !== "running") return runs;
  if (event.index > last.steps.length) return runs;
  const steps = last.steps.slice();
  steps[event.index] = event.step;
  return [...runs.slice(0, -1), { ...last, steps, sequence: event.sequence ?? last.sequence }];
}

type Row = { key: string; streaming: boolean } & (
  | Exclude<ConversationPart, ConversationTool>
  | { type: "tools"; tools: ConversationTool[] }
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
  const process: Row[] = [];
  const final: Extract<Row, { type: "text" }>[] = [];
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
  });
  return { process, final, answerText: final.map((row) => row.text).join("\n\n") };
}
