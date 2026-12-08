import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { CircleCheck, CircleX } from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

import { cn } from "@/lib/utils";

function Toaster({ className, ...props }: ToasterProps) {
  const toaster = (
    <Sonner
      data-slot="sonner"
      className={cn("toaster group", className)}
      icons={{
        success: <CircleCheck aria-hidden="true" className="size-4 text-emerald-600" />,
        error: <CircleX aria-hidden="true" className="size-4 text-destructive" />,
        close: null,
      }}
      style={{
        "--normal-bg": "var(--popover)",
        "--normal-text": "var(--popover-foreground)",
        "--normal-border": "var(--border)",
        "--border-radius": "var(--radius)",
        zIndex: 2_147_483_647,
      } as CSSProperties}
      toastOptions={{
        classNames: {
          toast: "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );

  return typeof document === "undefined" ? toaster : createPortal(toaster, document.body);
}

export { Toaster };
