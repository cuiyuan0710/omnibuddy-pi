import { useState, type ReactElement, type ReactNode } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";

interface NavigationHoverCardProps {
  trigger: ReactElement;
  heading?: ReactNode;
  children: ReactNode;
  className?: string;
  align?: "start" | "end";
  disabled?: boolean;
}

export function NavigationHoverCard({ trigger, heading, children, className, align = "start", disabled }: NavigationHoverCardProps) {
  const [open, setOpen] = useState(false);
  return (
    <HoverCard open={open && !disabled} onOpenChange={(next) => setOpen(next && !disabled)}>
      <HoverCardTrigger delay={500} closeDelay={150} onPointerDown={() => setOpen(false)} render={trigger} />
      <HoverCardContent
        side="right"
        align={align}
        sideOffset={0}
        alignOffset={0}
        className={cn(
          "corner-squircle max-w-(--available-width) animate-none! rounded-2xl px-2 pt-0 pb-2 ring-0 inset-ring inset-ring-foreground/10",
          className,
        )}
      >
        {heading && (
          <div className="flex h-(--anchor-height) min-w-0 items-center gap-1.5 font-medium">
            {heading}
          </div>
        )}
        {children}
      </HoverCardContent>
    </HoverCard>
  );
}
