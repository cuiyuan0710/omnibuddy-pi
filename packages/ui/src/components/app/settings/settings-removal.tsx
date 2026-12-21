import type { ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export function SettingsItemActions({
  itemName, editLabel, removeLabel, onEdit, onRemove,
}: {
  itemName?: string;
  editLabel: string;
  removeLabel: string;
  onEdit: () => void;
  onRemove?: () => void;
}) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="transition-none active:not-aria-[haspopup]:translate-y-0!"
        aria-label={itemName ? `${editLabel} ${itemName}` : undefined}
        onClick={onEdit}
      >
        {editLabel}
      </Button>
      <span aria-hidden="true" className="h-4 w-px bg-border" />
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="text-destructive transition-none hover:text-destructive active:not-aria-[haspopup]:translate-y-0!"
        aria-label={itemName ? `${removeLabel} ${itemName}` : undefined}
        disabled={!onRemove}
        onClick={onRemove}
      >
        {removeLabel}
      </Button>
    </div>
  );
}

interface SettingsConfirmationDialogProps {
  open: boolean;
  busy: boolean;
  title: string;
  description: string;
  action: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
}

export function SettingsRemovalDialog(props: SettingsConfirmationDialogProps) {
  return <SettingsConfirmationDialog {...props} destructive />;
}

export function SettingsConfirmationDialog({
  open, busy, title, description, action, onCancel, onConfirm, destructive, children,
}: SettingsConfirmationDialogProps & {
  destructive?: boolean;
  children?: ReactNode;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(nextOpen) => {
      if (!nextOpen && !busy) onCancel();
    }}>
      <AlertDialogContent
        size="sm"
        forceOverlay
        overlayClassName="bg-black/20 dark:bg-black/40 supports-backdrop-filter:backdrop-blur-none"
        className="corner-squircle [&_button]:rounded-[var(--radius)] flex max-h-[min(74vh,44rem)] w-[min(440px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] bg-card p-0 text-card-foreground shadow-2xl sm:max-w-none"
      >
        <AlertDialogHeader className="grid min-h-0 grid-cols-1 place-items-start gap-2 overflow-y-auto px-5 pt-5 pb-0 text-left">
          <AlertDialogTitle className="text-sm font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
          {children}
        </AlertDialogHeader>
        <AlertDialogFooter className="mx-0 mb-0 shrink-0 flex-row justify-end gap-2 rounded-b-[var(--dialog-radius)] border-0 bg-transparent p-5 pt-4">
          <AlertDialogCancel size="sm" disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction size="sm" variant={destructive ? "destructive-solid" : "default"} disabled={busy} onClick={onConfirm}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
