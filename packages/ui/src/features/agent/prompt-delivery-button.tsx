import { useRef } from "react";
import type { PromptDelivery } from "@omnibuddy/contracts";
import { ChevronDown, CornerUpRight, ListPlus } from "lucide-react";
import { PromptInputSubmit } from "@/components/ai-elements/prompt-input";
import { PromptSendGlyph, PromptStopGlyph } from "@/components/ai-elements/prompt-input-glyphs";
import { ShortcutKeys } from "@/components/app/shortcut-keys";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocalShortcut } from "@/hooks/use-shortcut";

export function PromptDeliveryButton({ submitDisabled, stopDisabled, onSend, onStop }: {
  submitDisabled: boolean;
  stopDisabled: boolean;
  onSend: (mode: PromptDelivery) => void;
  onStop: () => void;
}) {
  const matchShortcut = useLocalShortcut("prompt");
  const steerItem = useRef<HTMLDivElement>(null);

  return (
    <div role="group" aria-label="执行中发送消息" className="flex shrink-0 items-center">
      <PromptInputSubmit
        aria-label="排队" title="排队（Enter）" disabled={submitDisabled}
        className="w-15 cursor-pointer gap-1 rounded-r-none border-0 text-[13px] active:not-aria-[haspopup]:translate-y-0"
      >
        <PromptSendGlyph aria-hidden className="size-[15px]" />
        排队
      </PromptInputSubmit>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger
          type="button" aria-label="更多发送选项" title="更多发送选项"
          disabled={submitDisabled && stopDisabled}
          className="relative grid size-8 cursor-pointer place-items-center rounded-r-full bg-prompt-send text-prompt-send-foreground outline-none before:absolute before:inset-y-2 before:left-0 before:w-px before:bg-current/30 hover:bg-prompt-send-hover focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-default disabled:opacity-50 aria-expanded:bg-prompt-send-hover"
        >
          <ChevronDown aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top" align="end" sideOffset={8} animated={false}
          className="corner-squircle w-max min-w-36 max-w-(--available-width) rounded-xl"
          onKeyDownCapture={(event) => {
            if (matchShortcut(event) !== "prompt.steer") return;
            event.preventDefault();
            event.stopPropagation();
            if (!submitDisabled) steerItem.current?.click();
          }}
        >
          <DropdownMenuItem disabled={submitDisabled} onClick={() => onSend("followUp")}>
            <ListPlus aria-hidden />
            排队
            <ShortcutKeys action="prompt.send" className="ml-auto" />
          </DropdownMenuItem>
          <DropdownMenuItem ref={steerItem} disabled={submitDisabled} onClick={() => onSend("steer")}>
            <CornerUpRight aria-hidden />
            引导
            <ShortcutKeys action="prompt.steer" className="ml-auto" />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={stopDisabled} onClick={onStop}>
            <span className="grid size-4 place-items-center"><PromptStopGlyph aria-hidden className="size-3" /></span>
            停止任务
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
