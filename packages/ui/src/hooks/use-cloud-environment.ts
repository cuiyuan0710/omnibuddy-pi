import { useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";
import { normalizeRecentEnvironmentIds, type CloudHost, type UiRuntime } from "@omnibuddy/contracts";
import { userFacingError } from "@/lib/user-facing-error";

/** Restore once at app startup. Opening settings must never initiate a connection. */
export function useCloudEnvironment({ environments: access, windowControls }: UiRuntime) {
  const [host, setHost] = useState<CloudHost>();
  const [pendingId, setPendingId] = useState(access?.initialId);
  const [retryId, setRetryId] = useState<string>();
  const [recentIds, setRecentIds] = useState(() => access?.recentIds ?? []);

  const rememberEnvironment = useEffectEvent((id: string) => {
    const ids = normalizeRecentEnvironmentIds([id, ...recentIds]);
    setRecentIds(ids);
    try {
      access?.saveRecentIds?.(ids);
    } catch {
      toast.error("未能保存最近连接的云端环境");
    }
  });

  useEffect(() => {
    if (!access || !pendingId) return;
    let active = true;
    void access.connect(pendingId).then((next) => {
      if (!active) return;
      toast.dismiss("cloud-connect");
      setHost(next);
      rememberEnvironment(pendingId);
      setRetryId(undefined);
    }).catch((error: unknown) => {
      if (!active) return;
      setRetryId(pendingId);
      toast.error("连接云端环境失败", {
        id: "cloud-connect",
        description: userFacingError(error, "请检查网络和环境 ID 后重试。"),
        action: { label: "重试", onClick: () => setPendingId(pendingId) },
      });
    }).finally(() => {
      if (active) setPendingId(undefined);
    });
    return () => { active = false; };
  }, [access, pendingId]);

  function disconnect() {
    toast.dismiss("cloud-connect");
    access?.forget();
    setHost(undefined);
    setRetryId(undefined);
    if (!windowControls) setRecentIds([]);
  }

  return { host, pendingId, retryId, recentIds, connect: setPendingId, disconnect };
}
