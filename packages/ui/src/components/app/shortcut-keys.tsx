import type { ShortcutId } from "@omnibuddy/contracts";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { useShortcuts } from "@/hooks/use-shortcut";
import { cn } from "@/lib/utils";

const keyLabels: Record<string, string> = {
  Control: "CTRL", Meta: "⌘", Escape: "ESC", ArrowLeft: "←", ArrowRight: "→",
};

export function ShortcutKeys({ action, className }: { action: ShortcutId; className?: string }) {
  const { keys } = useShortcuts()[action];
  return (
    <KbdGroup aria-hidden className={cn("gap-[3px]", className)}>
      {keys.map((key) => (
        <Kbd key={key} className="corner-squircle h-4.5 min-w-4.5 rounded-md bg-foreground/[0.055] px-1.5 text-[11px] text-foreground/65">
          {keyLabels[key] ?? key.toUpperCase()}
        </Kbd>
      ))}
    </KbdGroup>
  );
}
