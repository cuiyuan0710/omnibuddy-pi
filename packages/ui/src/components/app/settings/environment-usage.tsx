import { useEffect, useState } from "react";
import type { CloudEnvironmentControls, CloudEnvironmentUsage } from "@omnibuddy/contracts";
import { toast } from "sonner";

function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${Number((bytes / 1024 ** 3).toFixed(2))} GiB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

function UsageMeter({ label, fraction, amount }: { label: string; fraction: number; amount: string }) {
  const percent = Math.min(100, Math.round(fraction * 1000) / 10);
  const fill = percent >= 90 ? "bg-destructive" : percent >= 70 ? "bg-amber-500" : "bg-primary";
  return (
    <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1.5 text-xs tabular-nums">
      <span className="font-medium">{label}</span>
      <span className="text-muted-foreground">{amount}</span>
      <span>{percent}%</span>
      <div role="meter" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
        aria-valuetext={`${amount}，${percent}%`} className="col-span-full h-1 overflow-hidden rounded-full bg-muted">
        <div className={`h-full rounded-full ${fill}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function EnvironmentUsage({ cloud }: { cloud: CloudEnvironmentControls }) {
  const [usage, setUsage] = useState<CloudEnvironmentUsage | null>();
  useEffect(() => {
    let active = true;
    let pending = false;
    let warned = false;
    let timer: number | undefined;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const next = await cloud.getUsage();
        if (!active || document.hidden) return;
        setUsage(next);
        warned = false;
      } catch {
        if (!active || document.hidden) return;
        setUsage(null);
        if (!warned) toast.error("暂时无法读取云端资源用量，稍后将自动重试。");
        warned = true;
      } finally {
        pending = false;
      }
    }
    function schedule() {
      window.clearInterval(timer);
      if (document.hidden) return;
      void refresh();
      timer = window.setInterval(refresh, 5000);
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [cloud]);

  if (usage === null) return null;
  if (!usage) return <span className="text-xs text-muted-foreground">正在读取资源用量…</span>;
  const { cpu, memory, disk } = usage;
  return (
    <div role="group" aria-label="当前环境资源用量" className="grid gap-3 border-t pt-3 pb-1">
      <UsageMeter label="CPU" fraction={cpu.usedCores / cpu.limitCores}
        amount={`${cpu.usedCores.toFixed(2)} / ${cpu.limitCores} 核`} />
      <UsageMeter label="内存" fraction={memory.usedBytes / memory.limitBytes}
        amount={`${formatBytes(memory.usedBytes)} / ${formatBytes(memory.limitBytes)}`} />
      {disk && (
        <UsageMeter label="磁盘" fraction={disk.usedBytes / disk.limitBytes}
          amount={`${formatBytes(disk.usedBytes)} / ${formatBytes(disk.limitBytes)}`} />
      )}
    </div>
  );
}
