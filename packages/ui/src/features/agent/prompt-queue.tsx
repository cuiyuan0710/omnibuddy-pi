import { useState } from "react";
import type { ConversationControls, QueuedPrompt } from "@omnibuddy/contracts";
import { CornerUpRight, ListOrdered, Paperclip, X } from "lucide-react";
import { toast } from "sonner";
import { userFacingError } from "@/lib/user-facing-error";

export function PromptQueue({ runId, queue, controls, disabled }: {
  runId: string;
  queue: QueuedPrompt[];
  controls: ConversationControls;
  disabled: boolean;
}) {
  const [updating, setUpdating] = useState<string>();
  async function update(messageId: string, action: "remove" | "steer") {
    setUpdating(messageId);
    try {
      await controls.updateQueue(runId, { action, messageId });
    } catch (error) {
      toast.error(action === "steer" ? "转为引导失败" : "移除消息失败", {
        description: userFacingError(error, "请检查消息是否已送达。"),
      });
    } finally {
      setUpdating(undefined);
    }
  }

  return (
    <div className="corner-squircle mb-2 rounded-[var(--prompt-header-radius)] border border-foreground/10 bg-prompt-input p-1.5">
      <div className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground" role="status">
        <ListOrdered aria-hidden className="size-3.5" />待发送 · {queue.length}
      </div>
      <ol className="max-h-[min(25dvh,9rem)] overflow-y-auto overscroll-contain">
        {queue.map(({ requestId, prompt, attachments, mode }) => {
          const files = attachments?.map((file) => file.name).join("、");
          const label = prompt || files;
          const steer = mode === "steer";
          return (
            <li key={requestId} aria-busy={updating === requestId} className="flex min-w-0 items-center gap-2 py-0.5 pr-1 pl-2">
              <span className={steer ? "shrink-0 text-xs text-foreground" : "shrink-0 text-xs text-muted-foreground"}>
                {steer ? "引导" : "排队"}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm" title={[prompt, files].filter(Boolean).join("\n")}>{label}</span>
              {files && <span title={files} className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Paperclip aria-hidden className="size-3" />{attachments?.length}
              </span>}
              {!steer && <button type="button" disabled={disabled || !!updating}
                onClick={() => void update(requestId, "steer")}
                className="corner-squircle flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs hover:bg-accent disabled:opacity-50">
                <CornerUpRight aria-hidden className="size-3.5" />转为引导
              </button>}
              <button type="button" title="移除消息" aria-label={"移除消息 " + label} disabled={disabled || !!updating}
                onClick={() => void update(requestId, "remove")}
                className="corner-squircle grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50">
                <X aria-hidden className="size-4" />
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
