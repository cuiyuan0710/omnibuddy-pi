import { useEffect, useRef, useState } from "react";
import { NumberField } from "@base-ui/react/number-field";
import { Ellipsis, Eye, EyeOff, Minus, Plus, Server, ShieldAlert, Trash2 } from "lucide-react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { RemoteHostSummary, RemoteRuntimeInstallProgress, UiRuntime } from "@omnibuddy/contracts";
import { toast } from "sonner";

import { SettingsConfirmationDialog, SettingsRemovalDialog } from "@/components/app/settings/settings-removal";
import { AnimatedRefreshIcon } from "@/components/ui/animated-refresh-icon";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Progress } from "@/components/ui/progress";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type RemoteHost = RemoteHostSummary;

const hostActionLabels = { inspect: "检查", connect: "连接", install: "安装", upgrade: "升级" };
type HostAction = keyof typeof hostActionLabels;
type HostKeyApproval = { host: RemoteHost; action: HostAction };

function hostAddress(host: RemoteHost): string {
  return `${host.username}@${host.sshTarget}:${host.port}`;
}

const remoteHostFormSchema = z.object({
  label: z.string().trim().min(1, "请输入主机名称").max(80, "主机名称不能超过 80 个字符"),
  sshTarget: z.string().trim().min(1, "请输入容器地址").max(120, "容器地址不能超过 120 个字符"),
  port: z.string().regex(/^\d+$/, "端口必须是数字").refine((value) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535;
  }, "端口范围必须是 1 到 65535"),
  authMethod: z.enum(["key", "password"]),
  username: z.string().trim().min(1, "请输入 SSH 用户名").max(32, "用户名不能超过 32 个字符"),
  sshPassword: z.string().max(64, "密码不能超过 64 个字符"),
}).superRefine((values, context) => {
  if (values.authMethod === "password" && !values.sshPassword) {
    context.addIssue({ code: "custom", path: ["sshPassword"], message: "请输入 SSH 密码" });
  }

  if (values.authMethod === "password" && values.sshPassword.includes(":")) {
    context.addIssue({ code: "custom", path: ["sshPassword"], message: "密码不能包含冒号" });
  }
});

type RemoteHostFormValues = z.infer<typeof remoteHostFormSchema>;

const authMethodOptions = [
  { value: "key", label: "SSH 密钥" },
  { value: "password", label: "用户名密码" },
] as const;

interface RemoteHostSettingsPanelProps {
  runtime: UiRuntime;
  open: boolean;
  refreshToken?: number;
}

/** Manage SSH targets from the Settings page. */
export function RemoteHostSettingsPanel({
  runtime,
  open,
  refreshToken = 0,
}: RemoteHostSettingsPanelProps) {
  const [hosts, setHosts] = useState<RemoteHost[]>([]);
  const hostActionVersions = useRef(new Map<string, number>());
  const [installProgress, setInstallProgress] = useState<Record<string, RemoteRuntimeInstallProgress>>({});
  const [busy, setBusy] = useState("");
  const [hostToRemove, setHostToRemove] = useState<RemoteHost | null>(null);
  const [checkingHostIds, setCheckingHostIds] = useState<Set<string>>(() => new Set());
  const [hostKeyApprovalQueue, setHostKeyApprovalQueue] = useState<HostKeyApproval[]>([]);
  const [approvingHostKey, setApprovingHostKey] = useState(false);
  const [localRefreshToken, setLocalRefreshToken] = useState(0);
  const [refreshingHosts, setRefreshingHosts] = useState(false);
  const [embeddedPage, setEmbeddedPage] = useState<"list" | "add">("list");
  const [showSshPassword, setShowSshPassword] = useState(false);
  const addHostForm = useForm<RemoteHostFormValues>({
    shouldFocusError: false,
    resolver: zodResolver(remoteHostFormSchema),
    defaultValues: {
      label: "",
      sshTarget: "",
      port: "2222",
      authMethod: "key",
      username: "",
      sshPassword: "",
    },
  });
  const formAuthMethod = addHostForm.watch("authMethod");

  const controls = runtime.remoteHosts;
  const [approval] = hostKeyApprovalQueue;
  const verification = approval?.host.hostKeyVerification;

  function requestHostKeyApproval(host: RemoteHost, action: HostAction): void {
    // Keep the fingerprint shown for this action stable across background refreshes.
    setHostKeyApprovalQueue((current) => current.some((item) => item.host.id === host.id)
      ? current
      : [...current, { host, action }]);
  }

  function dismissHostKeyApproval(hostId: string): void {
    setHostKeyApprovalQueue((current) => current.filter((item) => item.host.id !== hostId));
  }

  function markHostAction(hostId: string): void {
    hostActionVersions.current.set(hostId, (hostActionVersions.current.get(hostId) ?? 0) + 1);
  }

  useEffect(() => {
    if (open) setEmbeddedPage("list");
  }, [open]);

  useEffect(() => {
    if (!open || !controls) return;
    return controls.subscribeInstallProgress(({ hostId, progress }) => {
      setInstallProgress((current) => ({ ...current, [hostId]: progress }));
    });
  }, [open, controls]);

  useEffect(() => {
    if (!open || !controls) return;
    let active = true;
    setRefreshingHosts(true);
    void controls.list().then(async (items) => {
      if (!active) return;
      setHosts(items);
      setCheckingHostIds(new Set(items.map((item) => item.id)));
      const requestedVersions = new Map(items.map((item) => [item.id, hostActionVersions.current.get(item.id) ?? 0]));
      const inspected = await Promise.all(items.map(async (item) => {
        try {
          return await controls.inspect(item.id);
        } catch {
          return item;
        }
      }));
      if (active) {
        const inspectedById = new Map(inspected.map((item) => [item.id, item]));
        setHosts((current) => current.map((item) => {
          const requestedVersion = requestedVersions.get(item.id);
          const currentVersion = hostActionVersions.current.get(item.id) ?? 0;
          return requestedVersion === currentVersion ? inspectedById.get(item.id) ?? item : item;
        }));
        setCheckingHostIds((current) => {
          const next = new Set(current);
          for (const item of items) next.delete(item.id);
          return next;
        });
      }
    }).catch((reason: unknown) => {
      if (active) {
        setCheckingHostIds(new Set());
        toast.error(toRemoteHostErrorDescription(reason, "无法加载远程主机"));
      }
    }).finally(() => {
      if (active) setRefreshingHosts(false);
    });
    return () => { active = false; };
  }, [open, controls, refreshToken, localRefreshToken]);

  async function saveHost(values: RemoteHostFormValues): Promise<void> {
    if (!controls) return;
    setBusy("add");
    try {
      const host = await controls.add({
        label: values.label.trim(),
        sshTarget: values.sshTarget.trim(),
        port: Number(values.port),
        authMethod: values.authMethod,
        username: values.username.trim(),
        ...(values.authMethod === "password" ? { password: values.sshPassword } : {}),
      });
      setHosts((current) => [...current.filter((item) => item.id !== host.id), host]);
      addHostForm.reset();
      setShowSshPassword(false);
      setEmbeddedPage("list");
    } catch (reason) {
      toast.error(toRemoteHostErrorDescription(reason, "无法添加 SSH 主机"));
    } finally {
      setBusy("");
    }
  }

  async function runHostAction(host: RemoteHost, action: HostAction): Promise<void> {
    if (!controls) return;
    if (host.hostKeyVerification) {
      requestHostKeyApproval(host, action);
      return;
    }

    markHostAction(host.id);
    setBusy(host.id);
    const installing = action === "install" || action === "upgrade";
    const fallback = installing
      ? "远程运行服务安装失败，请检查 SSH 连接或网络后重试。"
      : action === "connect"
        ? "SSH 连接失败，请检查主机地址、端口、认证信息和网络后重试。"
        : "无法检查远程运行服务";
    if (installing) {
      setInstallProgress((current) => ({ ...current, [host.id]: { stage: "checking", detail: "正在准备安装" } }));
      setHosts((current) => current.map((item) => item.id === host.id ? { ...item, runtimeStatus: "installing" } : item));
    } else if (action === "connect") {
      setHosts((current) => current.map((item) => item.id === host.id ? { ...item, status: "connecting" } : item));
    }
    try {
      const result = installing
        ? await controls.installOrUpgrade(host.id)
        : action === "connect"
          ? await controls.connect(host.id)
          : await controls.inspect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? result : item));
      if (result.hostKeyVerification) {
        requestHostKeyApproval(result, action);
      } else if (result.status === "error" || result.runtimeStatus === "error") {
        toast.error(toRemoteHostErrorDescription(result.error, fallback));
      } else if (installing) {
        toast.success(`远程运行服务${hostActionLabels[action]}成功。`);
      }
    } catch (reason) {
      const message = toRemoteHostErrorDescription(reason, fallback);
      if (installing) {
        setHosts((current) => current.map((item) => item.id === host.id ? { ...item, runtimeStatus: "error", error: message } : item));
      } else if (action === "connect") {
        setHosts((current) => current.map((item) => item.id === host.id ? { ...item, status: "error", error: message } : item));
      }
      toast.error(message);
    } finally {
      if (installing) {
        setInstallProgress((current) => {
          const next = { ...current };
          delete next[host.id];
          return next;
        });
      }
      setBusy("");
    }
  }

  async function approveHostKey(): Promise<void> {
    if (!controls || !approval || !verification || approvingHostKey) return;
    const { host, action } = approval;
    markHostAction(host.id);
    setApprovingHostKey(true);
    try {
      const trusted = await controls.trustHostKey(host.id, verification.fingerprint);
      setHosts((current) => current.map((item) => item.id === host.id ? trusted : item));
      dismissHostKeyApproval(host.id);
      toast.success("SSH 主机指纹已确认。");
      void runHostAction(trusted, action);
    } catch (reason) {
      dismissHostKeyApproval(host.id);
      toast.error(toRemoteHostErrorDescription(reason, "无法确认 SSH 主机指纹"));
    } finally {
      setApprovingHostKey(false);
    }
  }

  async function disconnectHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    markHostAction(host.id);
    setBusy(host.id);
    try {
      await controls.disconnect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? { ...item, status: "disconnected", error: undefined } : item));
    } catch (reason) {
      toast.error(toRemoteHostErrorDescription(reason, "无法断开 SSH 连接"));
    } finally {
      setBusy("");
    }
  }

  async function removeHost(): Promise<void> {
    const host = hostToRemove;
    if (!controls || !host || busy === host.id) return;
    markHostAction(host.id);
    setBusy(host.id);
    try {
      await controls.remove(host.id);
      setHosts((current) => current.filter((item) => item.id !== host.id));
      setHostToRemove(null);
    } catch (reason) {
      toast.error(toRemoteHostErrorDescription(reason, "无法删除 SSH 主机"));
    } finally {
      setBusy("");
    }
  }

  if (!controls) return null;

  return (
    <>
    <ScrollArea className="min-h-0 min-w-0 flex-1">
        {embeddedPage === "add" ? (
          <>
            <div className="flex items-start px-4 py-3 sm:px-6">
              <div>
                <h3 className="text-sm font-medium">添加 SSH 主机</h3>
                <p className="mt-1 text-xs text-muted-foreground">填写已经启动的 {runtime.appName} 远程容器连接信息。</p>
              </div>
            </div>
            <Form {...addHostForm}>
              <form className="w-full p-4 sm:p-6" onSubmit={addHostForm.handleSubmit(saveHost)}>
                <div className="flex flex-col gap-4">
                  <FormField control={addHostForm.control} name="label" render={({ field }) => (
                    <FormItem>
                      <FormLabel>主机名称</FormLabel>
                      <InputGroup>
                        <FormControl><InputGroupInput {...field} placeholder="我的远程服务器" maxLength={80} /></FormControl>
                      </InputGroup>
                      <FormMessage className="text-xs" />
                    </FormItem>
                  )} />
                  <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,1fr)_130px]">
                    <FormField control={addHostForm.control} name="sshTarget" render={({ field }) => (
                      <FormItem>
                        <FormLabel>服务器地址</FormLabel>
                        <InputGroup>
                          <FormControl><InputGroupInput {...field} placeholder="192.168.1.20 或主机名" maxLength={120} /></FormControl>
                        </InputGroup>
                        <FormMessage className="text-xs" />
                      </FormItem>
                    )} />
                    <FormField control={addHostForm.control} name="port" render={({ field }) => (
                      <FormItem className="min-w-0">
                        <FormLabel>SSH 端口</FormLabel>
                        <NumberField.Root
                          className="w-full min-w-0"
                          name={field.name}
                          min={1}
                          max={65535}
                          step={1}
                          format={{ useGrouping: false, maximumFractionDigits: 0 }}
                          value={field.value === "" ? null : Number(field.value)}
                          onValueChange={(value) => field.onChange(value === null ? "" : String(value))}
                        >
                          <NumberField.Group render={<ButtonGroup className="h-8 w-full min-w-0 overflow-hidden rounded-lg border border-input bg-transparent focus-within:border-ring has-[[aria-invalid=true]]:border-destructive dark:bg-input/30" />}>
                            <NumberField.Decrement
                              render={<Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label="减少 SSH 端口"
                                title="减少端口"
                                className="h-full w-8 rounded-r-none! border-0 border-r border-input text-muted-foreground transition-none active:translate-y-0 hover:bg-muted [&_svg]:size-3.5"
                              />}
                            >
                              <Minus aria-hidden="true" className="size-3.5" />
                            </NumberField.Decrement>
                            <FormControl>
                              <NumberField.Input
                                ref={field.ref}
                                onBlur={field.onBlur}
                                data-slot="input"
                                className="h-full min-w-0 flex-1 border-y-0 border-l-0 border-r border-input bg-transparent px-2.5 py-1 text-base outline-none placeholder:text-muted-foreground focus-visible:outline-none md:text-sm"
                              />
                            </FormControl>
                            <NumberField.Increment
                              render={<Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label="增加 SSH 端口"
                                title="增加端口"
                                className="h-full w-8 rounded-l-none! border-0 text-muted-foreground transition-none active:translate-y-0 hover:bg-muted [&_svg]:size-3.5"
                              />}
                            >
                              <Plus aria-hidden="true" className="size-3.5" />
                            </NumberField.Increment>
                          </NumberField.Group>
                        </NumberField.Root>
                        <FormMessage className="text-xs" />
                      </FormItem>
                    )} />
                  </div>
                  <FormField control={addHostForm.control} name="authMethod" render={({ field }) => (
                    <FormItem>
                      <FormLabel>登录方式</FormLabel>
                      <Select items={authMethodOptions} value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger aria-label="登录方式" className="w-full"><SelectValue /></SelectTrigger>
                        </FormControl>
                        <SelectContent alignItemWithTrigger={false}>
                          {authMethodOptions.map((option) => (
                            <SelectItem key={option.value} value={option.value} className="px-2.5">
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage className="text-xs" />
                    </FormItem>
                  )} />
                  <FormField control={addHostForm.control} name="username" render={({ field }) => (
                    <FormItem>
                      <FormLabel>SSH 用户名</FormLabel>
                      <InputGroup>
                        <FormControl><InputGroupInput {...field} placeholder="SSH 用户名" maxLength={64} autoComplete="username" /></FormControl>
                      </InputGroup>
                      <FormMessage className="text-xs" />
                    </FormItem>
                  )} />
                  {formAuthMethod === "password" ? (
                    <FormField control={addHostForm.control} name="sshPassword" render={({ field }) => (
                      <FormItem>
                        <FormLabel>SSH 密码</FormLabel>
                        <InputGroup>
                          <FormControl><InputGroupInput {...field} type={showSshPassword ? "text" : "password"} placeholder="输入服务器密码" maxLength={1024} autoComplete="new-password" /></FormControl>
                          {field.value ? (
                            <InputGroupAddon align="inline-end" className="pr-4">
                              <InputGroupButton
                                size="icon-xs"
                                aria-label={showSshPassword ? "隐藏 SSH 密码" : "显示 SSH 密码"}
                                title={showSshPassword ? "隐藏密码" : "显示密码"}
                                aria-pressed={showSshPassword}
                                className="mr-0 size-3 transition-none active:not-aria-[haspopup]:translate-y-0! hover:bg-transparent"
                                onClick={() => setShowSshPassword((visible) => !visible)}
                              >
                                {showSshPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                              </InputGroupButton>
                            </InputGroupAddon>
                          ) : null}
                        </InputGroup>
                        <FormMessage className="text-xs" />
                      </FormItem>
                    )} />
                  ) : null}
                    </div>
              <div className="flex justify-end gap-2 pt-4">
                <Button type="button" variant="outline" onClick={() => setEmbeddedPage("list")}>取消</Button>
                <Button type="submit" className="rounded-[var(--radius)]" disabled={busy === "add" || addHostForm.formState.isSubmitting}>
                  <Plus aria-hidden="true" />添加主机
                </Button>
              </div>
              </form>
            </Form>
          </>
        ) : (
          <section aria-label="SSH 主机" className="@container min-w-0 space-y-5 px-4 py-2 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-medium">SSH 主机</h3>
                  {hosts.length > 0 && <span className="text-xs text-muted-foreground">{hosts.length} 台</span>}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">通过 SSH 直连远程主机，管理远程项目。</p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground transition-none"
                  aria-label="刷新主机列表"
                  title="刷新主机列表"
                  aria-busy={refreshingHosts}
                  disabled={refreshingHosts}
                  onClick={() => setLocalRefreshToken((value) => value + 1)}
                >
                  <AnimatedRefreshIcon refreshing={refreshingHosts} />
                </Button>
                <Button type="button" size="sm" className="transition-none" onClick={() => setEmbeddedPage("add")}>
                  <Plus aria-hidden="true" />添加主机
                </Button>
              </div>
            </div>
            {hosts.length === 0 ? (
              <div className="corner-squircle rounded-xl border border-dashed p-8 text-center">
                <Server aria-hidden="true" className="mx-auto mb-3 size-6 text-muted-foreground" />
                <p className="text-sm font-medium">还没有 SSH 主机</p>
                <p className="mt-1 text-xs text-muted-foreground">点击“添加主机”填写 SSH 连接信息。</p>
              </div>
            ) : (
              <ul aria-label="已保存的 SSH 主机" className="corner-squircle divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {hosts.map((host) => (
                  <RemoteHostRow
                    key={host.id}
                    host={host}
                    progress={installProgress[host.id]}
                    disabled={busy === host.id || checkingHostIds.has(host.id) || host.runtimeStatus === "installing"}
                    onAction={(action) => void runHostAction(host, action)}
                    onDisconnect={() => void disconnectHost(host)}
                    onRemove={() => setHostToRemove(host)}
                  />
                ))}
              </ul>
            )}
          </section>
        )}
    </ScrollArea>
    <SettingsRemovalDialog
      open={hostToRemove !== null}
      busy={busy === hostToRemove?.id}
      title="删除 SSH 主机？"
      description={hostToRemove
        ? `将断开与“${hostToRemove.label}”（${hostToRemove.sshTarget}:${hostToRemove.port}）的连接，并删除本机保存的连接配置和${hostToRemove.authMethod === "key" ? "专用 SSH 密钥" : "登录密码"}。远程主机上的文件会保留。`
        : ""}
      action={<><Trash2 aria-hidden="true" />删除主机</>}
      onCancel={() => setHostToRemove(null)}
      onConfirm={() => void removeHost()}
    />
    <SettingsConfirmationDialog
      open={open && Boolean(approval) && !hostToRemove}
      busy={approvingHostKey}
      destructive={verification?.changed}
      title={verification?.changed ? "SSH 主机指纹已变更" : "信任此 SSH 主机？"}
      description={verification?.changed
        ? "新指纹与已保存的记录不一致。请向管理员核实变更原因，并核对新指纹。若无法确认，请取消。"
        : "请在服务器控制台查看主机指纹，或向管理员核对。确认与下方指纹一致后再继续。"}
      action={approvingHostKey ? "正在确认…" : approval && `${verification?.changed ? "替换" : "信任"}并${hostActionLabels[approval.action]}`}
      onCancel={() => { if (approval) dismissHostKeyApproval(approval.host.id); }}
      onConfirm={() => void approveHostKey()}
    >
      {approval && verification && (
        <div className="corner-squircle mt-1 w-full min-w-0 divide-y divide-border rounded-xl border border-border bg-muted/30">
          <div className="flex items-center gap-3 px-3 py-2.5">
            <Server aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="wrap-anywhere text-sm font-medium">{approval.host.label}</p>
              <p className="mt-0.5 select-text break-all font-mono text-xs text-muted-foreground">{hostAddress(approval.host)}</p>
            </div>
          </div>
          <div className="px-3 py-2.5">
            <p className={verification.changed ? "text-xs font-medium text-destructive" : "text-xs text-muted-foreground"}>
              {verification.changed ? "新的 SSH 主机指纹" : "SSH 主机指纹"}
            </p>
            <code className="mt-1 block select-all break-all font-mono text-xs leading-5">{verification.fingerprint}</code>
          </div>
        </div>
      )}
    </SettingsConfirmationDialog>
    </>
  );
}

function HostConnectionStatus({ host }: { host: RemoteHost }) {
  if (host.hostKeyVerification?.changed) {
    return (
      <span className="flex items-center gap-1 font-medium text-destructive">
        <ShieldAlert aria-hidden="true" className="size-3.5" />指纹已变更
      </span>
    );
  }
  switch (host.status) {
    case "unverified": return "待验证";
    case "connecting": return "连接中";
    case "connected": return <span className="text-success">已连接</span>;
    case "error": return <span className="text-destructive">连接失败</span>;
    case "disconnected": return null;
  }
}

function RemoteHostRow({ host, progress, disabled, onAction, onDisconnect, onRemove }: {
  host: RemoteHost;
  progress?: RemoteRuntimeInstallProgress;
  disabled: boolean;
  onAction: (action: HostAction) => void;
  onDisconnect: () => void;
  onRemove: () => void;
}) {
  const address = hostAddress(host);
  const connected = host.status === "connected";
  const missing = host.runtimeStatus === "missing";
  const installing = host.runtimeStatus === "installing";
  return (
    <li className="space-y-2 px-3 py-3">
      <div className="flex flex-col gap-2 @md:flex-row @md:items-center @md:gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Server aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium" title={host.label}>{host.label}</span>
              <div role="status" className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                <HostConnectionStatus host={host} />
                {missing && <span>未安装</span>}
                {host.runtimeStatus === "update-available" && <span>可升级</span>}
                {installing && <span>安装中</span>}
              </div>
            </div>
            <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={address}>{address}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 [&_button]:transition-none">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => onAction("inspect")}
          >
            {host.hostKeyVerification ? "核对指纹" : "检查"}
          </Button>
          {missing || host.runtimeStatus === "update-available" ? (
            <Button type="button" size="xs" variant="ghost" disabled={disabled}
              onClick={() => onAction(missing ? "install" : "upgrade")}>
              {missing ? "安装" : "升级"}
            </Button>
          ) : null}
          {host.status !== "connecting" && !missing && !installing && (
            <Button type="button" size="xs" variant="ghost" disabled={disabled}
              onClick={connected ? onDisconnect : () => onAction("connect")}>
              {connected ? "断开" : "连接"}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" size="icon-sm" variant="ghost" aria-label={`${host.label} 更多操作`} title="更多操作" disabled={disabled} />}>
              <Ellipsis aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" animated={false} className="min-w-36">
              <DropdownMenuItem size="sm" variant="destructive" onClick={onRemove}>
                <Trash2 aria-hidden="true" />删除主机
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {installing && (
        <div className="pl-7" role="status">
          <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="truncate">{progress?.detail ?? "正在准备安装"}</span>
            {progress?.stage === "uploading" && (
              <span className="shrink-0 tabular-nums">
                {progress.percentage ?? 0}%
                {progress.totalBytes ? ` · ${formatTransferBytes(progress.transferredBytes ?? 0)} / ${formatTransferBytes(progress.totalBytes)}` : ""}
              </span>
            )}
          </div>
          <Progress
            aria-label="远程运行包安装进度"
            value={progress?.stage === "uploading" ? progress.percentage ?? null : null}
            className="gap-0"
          />
        </div>
      )}
    </li>
  );
}

function toRemoteHostErrorDescription(error: unknown, fallback: string): string {
  let message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  message = message
    .replace(/^Error invoking remote method '[^']+':\s*/u, "")
    .replace(/^(?:Error|TypeError):\s*/u, "")
    .split(/\r?\n/u, 1)[0]
    ?.trim() ?? "";

  if (/ECONNRESET|EPIPE|socket hang up|connection reset by peer/iu.test(message)) {
    return "与 SSH 主机的连接意外中断，请检查主机状态和网络后重试。";
  }
  if (/ECONNREFUSED/iu.test(message)) {
    return "SSH 主机拒绝了连接，请确认 SSH 服务已启动且端口正确。";
  }
  if (/ETIMEDOUT|timed?\s*out|timeout/iu.test(message)) {
    return "连接 SSH 主机超时，请检查主机地址、端口和网络。";
  }
  if (/ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|no route to host/iu.test(message)) {
    return "无法找到或访问 SSH 主机，请检查主机地址和网络。";
  }
  if (/authentication|permission denied|configured authentication methods failed/iu.test(message)) {
    return "SSH 身份验证失败，请检查用户名、密码或 SSH 密钥。";
  }
  if (/host key|fingerprint|host verification failed/iu.test(message)) {
    return "SSH 主机密钥校验失败，请确认主机身份后重试。";
  }
  if (!message || !/[\u3400-\u9fff]/u.test(message)) {
    return fallback;
  }
  return message;
}

function formatTransferBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
