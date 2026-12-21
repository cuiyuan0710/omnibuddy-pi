import { useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, Check, Cloud, Laptop } from "lucide-react";
import type { CloudEnvironmentControls } from "@omnibuddy/contracts";

import { EnvironmentUsage } from "@/components/app/settings/environment-usage";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";

/** Web needs an environment before it can display the workspace and its settings. */
export function EnvironmentPicker({ children }: { children: ReactNode }) {
  return (
    <div className="h-svh bg-sidebar">
      <Dialog open>
        <DialogContent contentMotion="none" showCloseButton={false}
          className="corner-squircle gap-5 rounded-[var(--dialog-radius)] p-6 shadow-lg sm:max-w-md">
          <DialogHeader>
            <Cloud aria-hidden="true" className="mb-1 size-6 text-muted-foreground" />
            <DialogTitle>连接官方云端环境</DialogTitle>
            <DialogDescription>填写管理员提供的环境 ID，连接后即可使用该环境的项目、对话和模型。</DialogDescription>
          </DialogHeader>
          {children}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export interface EnvironmentProps {
  currentId?: string;
  initialId?: string;
  recentIds: string[];
  busy: boolean;
  desktop: boolean;
  onConnect: (id: string) => void;
  onDisconnect: () => void;
}

export function EnvironmentMenu({ currentId, recentIds, busy, desktop, onConnect, onDisconnect }: EnvironmentProps) {
  // 本机没有云端 ID，只在桌面端提供。
  const ids = desktop ? [undefined, ...recentIds] : recentIds;
  return (
    <SidebarMenu aria-label="切换环境" className="gap-0.5">
      {ids.map((id) => {
        const active = id === currentId;
        const Icon = id ? Cloud : Laptop;
        const label = id ?? "本机";
        return (
          <SidebarMenuItem key={id ?? "local"} title={id}>
            <SidebarMenuButton
              type="button"
              isActive={active}
              aria-current={active ? "true" : undefined}
              aria-label={label}
              disabled={active || busy}
              className="rounded-lg transition-none data-active:bg-sidebar-active data-active:disabled:opacity-100"
              onClick={() => id ? onConnect(id) : onDisconnect()}
            >
              <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
              <span className={id ? "flex-1 truncate font-mono text-xs" : "flex-1"}>
                {label.length > 24 ? `${label.slice(0, 12)}…${label.slice(-8)}` : label}
              </span>
              {active && <Check aria-hidden="true" className="size-4" />}
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

export function EnvironmentForm({
  currentId, initialId, recentIds, busy, desktop, onConnect, onDisconnect, status, cloud,
}: EnvironmentProps & { status?: string; cloud?: CloudEnvironmentControls }) {
  const [value, setValue] = useState(initialId ?? "");
  const id = value.trim();
  const canConnect = !busy && id !== "" && id !== currentId;
  const otherIds = recentIds.filter((recentId) => recentId !== currentId);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canConnect) onConnect(id);
  }

  return (
    <form className="grid min-w-0 gap-5" onSubmit={submit}>
      {currentId && (
        <div className="corner-squircle grid min-w-0 gap-3 rounded-xl border bg-card px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid min-w-0 flex-1 gap-1.5">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">当前环境</span>
                <span role="status" className={status === "已连接" ? "text-xs text-success" : "text-xs text-muted-foreground"}>{status}</span>
              </div>
              <code className="select-all break-all text-xs text-muted-foreground">{currentId}</code>
            </div>
            {status === "重连中" && cloud && (
              <Button type="button" variant="ghost" size="sm" className="transition-none" disabled={busy} onClick={() => cloud.reconnect()}>立即重连</Button>
            )}
            <Button type="button" variant="ghost" size="sm" className="transition-none" disabled={busy} onClick={onDisconnect}>
              {desktop ? "返回本机" : "断开连接"}
            </Button>
          </div>
          {status === "已连接" && cloud && <EnvironmentUsage key={currentId} cloud={cloud} />}
        </div>
      )}
      {otherIds.length > 0 && (
        <div role="group" aria-label="最近连接" className="grid min-w-0 gap-1">
          <span className="text-xs text-muted-foreground">最近连接</span>
          {otherIds.map((recentId) => (
            <button
              type="button"
              key={recentId}
              disabled={busy}
              aria-label={`切换到 ${recentId}`}
              className="corner-squircle flex min-w-0 items-center gap-2 rounded-lg px-2 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              onClick={() => {
                setValue(recentId);
                onConnect(recentId);
              }}
            >
              <Cloud aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <code className="min-w-0 flex-1 break-all text-xs">{recentId}</code>
              <ArrowRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      )}
      <label className="grid min-w-0 gap-2 text-sm font-medium">
        {currentId ? "新环境 ID" : "环境 ID"}
        <Input autoFocus={!desktop && !currentId} required spellCheck={false} autoComplete="off" placeholder="env-…"
          className="h-9 font-mono text-xs transition-none" value={value} disabled={busy}
          onChange={(event) => setValue(event.target.value)} />
      </label>
      <Button type="submit" className="justify-self-end transition-none" disabled={!canConnect}>
        {busy ? "连接中…" : currentId ? "切换环境" : "连接环境"}
      </Button>
    </form>
  );
}
