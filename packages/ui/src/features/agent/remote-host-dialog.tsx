import { useEffect, useRef, useState } from "react";
import { NumberField } from "@base-ui/react/number-field";
import { Computer, Ellipsis, Eye, EyeOff, Minus, Plus, Trash2 } from "lucide-react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { RemoteHostSummary, RemoteRuntimeInstallProgress, UiRuntime } from "@omnibuddy/contracts";
import { toast } from "sonner";

import { SettingsRemovalDialog } from "@/components/app/settings/settings-removal";
import { AnimatedRefreshIcon } from "@/components/ui/animated-refresh-icon";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Progress } from "@/components/ui/progress";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
  const [hostKeyApprovalQueue, setHostKeyApprovalQueue] = useState<string[]>([]);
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
  const hostKeyApprovalId = hostKeyApprovalQueue[0];
  const hostKeyApproval = hosts.find((host) => host.id === hostKeyApprovalId && host.hostKeyVerification);

  function requestHostKeyApproval(host: RemoteHost): void {
    if (!host.hostKeyVerification) return;
    setHostKeyApprovalQueue((current) => current.includes(host.id) ? current : [...current, host.id]);
  }

  function dismissHostKeyApproval(hostId: string): void {
    setHostKeyApprovalQueue((current) => current.filter((id) => id !== hostId));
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

  async function connectHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    markHostAction(host.id);
    setBusy(host.id);
    try {
      const connected = await controls.connect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? connected : item));
      requestHostKeyApproval(connected);
      if ((connected.status === "error" || connected.runtimeStatus === "error") && !connected.hostKeyVerification) {
        const message = toRemoteHostErrorDescription(connected.error, "SSH 连接失败，请检查主机地址、端口、认证信息和网络后重试。");
        toast.error(message);
      }
    } catch (reason) {
      const message = toRemoteHostErrorDescription(reason, "SSH 连接失败，请检查主机地址、端口、认证信息和网络后重试。");
      setHosts((current) => current.map((item) => item.id === host.id ? { ...item, status: "error", error: message } : item));
      toast.error(message);
    } finally {
      setBusy("");
    }
  }

  async function inspectHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    markHostAction(host.id);
    setBusy(host.id);
    try {
      const inspected = await controls.inspect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? inspected : item));
      requestHostKeyApproval(inspected);
      if ((inspected.status === "error" || inspected.runtimeStatus === "error") && !inspected.hostKeyVerification) {
        toast.error(toRemoteHostErrorDescription(inspected.error, "无法检查远程运行服务"));
      }
    } catch (reason) {
      toast.error(toRemoteHostErrorDescription(reason, "无法检查远程运行服务"));
    } finally {
      setBusy("");
    }
  }

  async function approveHostKey(): Promise<void> {
    const host = hostKeyApproval;
    const verification = host?.hostKeyVerification;
    if (!controls || !host || !verification) return;

    markHostAction(host.id);
    setApprovingHostKey(true);
    setBusy(host.id);
    try {
      const trusted = await controls.trustHostKey(host.id, verification.fingerprint);
      setHosts((current) => current.map((item) => item.id === host.id ? trusted : item));
      dismissHostKeyApproval(host.id);
      const inspected = await controls.inspect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? inspected : item));
      requestHostKeyApproval(inspected);
      if (inspected.status === "error" || inspected.runtimeStatus === "error") {
        toast.error(toRemoteHostErrorDescription(inspected.error, "已保存 SSH 指纹，但无法检查远端运行服务。"));
      } else {
        toast.success("SSH 主机指纹已确认。");
      }
    } catch (reason) {
      dismissHostKeyApproval(host.id);
      toast.error(toRemoteHostErrorDescription(reason, "无法确认 SSH 主机指纹"));
    } finally {
      setApprovingHostKey(false);
      setBusy("");
    }
  }

  async function installHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    markHostAction(host.id);
    setBusy(host.id);
    setInstallProgress((current) => ({ ...current, [host.id]: { stage: "checking", detail: "正在准备安装" } }));
    setHosts((current) => current.map((item) => item.id === host.id ? { ...item, runtimeStatus: "installing" } : item));
    try {
      const installed = await controls.installOrUpgrade(host.id);
      requestHostKeyApproval(installed);
      if (!installed.hostKeyVerification) toast.success("远程运行服务安装成功。");
      setInstallProgress((current) => { const next = { ...current }; delete next[host.id]; return next; });
      setHosts((current) => current.map((item) => item.id === host.id ? installed : item));
    } catch (reason) {
      setInstallProgress((current) => {
        const lastProgress = current[host.id];
        return lastProgress
          ? { ...current, [host.id]: { ...lastProgress, detail: `安装未完成：${lastProgress.detail}` } }
          : current;
      });
      const message = toRemoteHostErrorDescription(reason, "远程运行服务安装失败，请检查 SSH 连接或网络后重试。");
      setHosts((current) => current.map((item) => item.id === host.id ? { ...item, runtimeStatus: "error", error: message } : item));
      toast.error(message);
    } finally {
      setBusy("");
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
          <>
            <div className="flex items-center justify-between gap-3 px-4 py-2 sm:px-6">
              <div>
                <h3 className="text-sm font-medium">SSH 主机</h3>
                <p className="mt-1 text-xs text-muted-foreground">管理一台远程电脑，并通过 SSH 直连远端项目。</p>
              </div>
              <Button type="button" size="sm" className="rounded-[var(--radius)]" onClick={() => setEmbeddedPage("add")}>
                <Plus aria-hidden="true" />添加主机
              </Button>
            </div>
            <main className="space-y-1 p-4 sm:p-6">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">{hosts.length} 台主机</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="刷新主机列表"
                  title="刷新主机列表"
                  aria-busy={refreshingHosts}
                  disabled={refreshingHosts}
                  onClick={() => setLocalRefreshToken((value) => value + 1)}
                >
                  <AnimatedRefreshIcon refreshing={refreshingHosts} />
                </Button>
              </div>
              {hosts.length === 0 ? (
                <div className="rounded-xl border border-dashed p-8 text-center">
                  <Computer aria-hidden="true" className="mx-auto mb-3 size-8 text-muted-foreground" />
                  <p className="text-xs font-medium">还没有 SSH 主机</p>
                  <p className="mt-1 text-xs text-muted-foreground">点击“添加主机”填写远程容器的 SSH 连接信息。</p>
                </div>
              ) : (
                <section className="overflow-hidden rounded-xl border" aria-label="已保存的 SSH 主机">
                  <div className="border-b bg-muted/30 px-4 py-2 text-[13px] font-medium">已保存的主机 · {hosts.length}</div>
                  <div className="divide-y">
                    {hosts.map((host) => (
                      <div key={host.id} className="group/remote-host-row flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
                        <div className="flex min-w-0 flex-1 items-center gap-3 text-left">
                          <Computer aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{host.label}</span>
                            <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">{host.username}@{host.sshTarget}:{host.port}</span>
                            {host.hostKeyVerification ? (
                              <span className="mt-2 block max-w-lg space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2">
                                <span className="block text-xs text-amber-700 dark:text-amber-300">
                                  {host.hostKeyVerification.changed ? "SSH 主机指纹与此前记录不同。" : "首次连接前请核对 SSH 主机指纹。"}
                                </span>
                                <code className="block select-all break-all font-mono text-[11px] text-foreground">{host.hostKeyVerification.fingerprint}</code>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busy === host.id}
                                  onClick={() => requestHostKeyApproval(host)}
                                >
                                  核对指纹并确认
                                </Button>
                              </span>
                            ) : null}
                            {host.runtimeStatus === "installing" || (host.runtimeStatus === "error" && installProgress[host.id]) ? (
                              <span className="mt-2 block max-w-md" role="status" aria-live="polite">
                                <span className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                                  <span className="truncate">{installProgress[host.id]?.detail ?? "正在准备安装"}</span>
                                  {installProgress[host.id]?.stage === "uploading" ? (
                                    <span className="shrink-0 tabular-nums">
                                      {installProgress[host.id]?.percentage ?? 0}%
                                      {installProgress[host.id]?.totalBytes ? ` · ${formatTransferBytes(installProgress[host.id]?.transferredBytes ?? 0)} / ${formatTransferBytes(installProgress[host.id]?.totalBytes ?? 0)}` : ""}
                                    </span>
                                  ) : null}
                                </span>
                                <Progress
                                  aria-label="远程运行包安装进度"
                                  value={host.runtimeStatus === "installing" && installProgress[host.id]?.stage === "uploading" ? installProgress[host.id]?.percentage ?? null : null}
                                  className="gap-0"
                                />
                              </span>
                            ) : null}
                          </span>
                          {host.status === "connecting" ? (
                            <span role="status" className="shrink-0 text-xs text-muted-foreground">连接中</span>
                          ) : host.status === "connected" || host.status === "error" || host.status === "unverified" ? (
                            <span role="status" className={`shrink-0 text-xs font-medium ${host.status === "connected" ? "text-success" : host.status === "unverified" ? "text-amber-600 dark:text-amber-400" : "text-destructive"}`}>
                              {host.status === "connected" ? "已连接" : host.status === "unverified" ? "待确认指纹" : "连接失败"}
                            </span>
                          ) : null}
                          {host.runtimeStatus === "missing" ? (
                            <span role="status" className="shrink-0 text-xs text-muted-foreground">未安装</span>
                          ) : host.runtimeStatus === "update-available" ? (
                            <span role="status" className="shrink-0 text-xs text-muted-foreground">可升级</span>
                          ) : host.runtimeStatus === "installing" ? (
                            <span role="status" className="shrink-0 text-xs text-muted-foreground">安装中</span>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center justify-end gap-2 pl-7 sm:pl-0">
                          {host.runtimeStatus === "missing" || host.runtimeStatus === "update-available" ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busy === host.id || checkingHostIds.has(host.id)}
                              onClick={() => void installHost(host)}
                            >
                              {host.runtimeStatus === "missing" ? "安装" : "升级"}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busy === host.id || checkingHostIds.has(host.id)}
                            onClick={() => void inspectHost(host)}
                          >
                            检查
                          </Button>
                          {host.status !== "connecting" && host.status !== "unverified" && host.runtimeStatus !== "missing" ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busy === host.id || checkingHostIds.has(host.id)}
                              onClick={() => void (host.status === "connected" ? disconnectHost(host) : connectHost(host))}
                            >
                              {host.status === "connected" ? "断开" : "连接"}
                            </Button>
                          ) : null}
                          <DropdownMenu>
                            <DropdownMenuTrigger render={<Button type="button" size="icon-sm" variant="ghost" aria-label={`${host.label} 更多操作`} title="更多操作" disabled={busy === host.id || checkingHostIds.has(host.id)} />}>
                              <Ellipsis aria-hidden="true" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" animated={false} className="min-w-36">
                              <DropdownMenuItem size="sm" variant="destructive" onClick={() => setHostToRemove(host)}>
                                <Trash2 aria-hidden="true" />删除主机
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </main>
          </>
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
    <AlertDialog
      open={Boolean(hostKeyApproval) && !hostToRemove}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !approvingHostKey && hostKeyApproval) dismissHostKeyApproval(hostKeyApproval.id);
      }}
    >
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{hostKeyApproval?.hostKeyVerification?.changed ? "确认 SSH 主机密钥变更" : "确认 SSH 主机指纹"}</AlertDialogTitle>
          <AlertDialogDescription>
            {hostKeyApproval?.hostKeyVerification?.changed
              ? "该主机提供的指纹与此前保存的记录不同。仅当你确认主机已按预期重建，并已通过可信渠道核对新指纹时，才替换旧记录。"
              : "首次连接无法自动证明服务器身份。请通过可信渠道向主机管理员核对下方指纹；确认一致后再继续。"}
          </AlertDialogDescription>
          <code className="select-all break-all rounded-md bg-muted p-2 font-mono text-xs text-foreground">{hostKeyApproval?.hostKeyVerification?.fingerprint}</code>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={approvingHostKey} onClick={() => { if (hostKeyApproval) dismissHostKeyApproval(hostKeyApproval.id); }}>取消</AlertDialogCancel>
          <Button type="button" disabled={approvingHostKey} onClick={() => void approveHostKey()}>
            {approvingHostKey ? "正在确认…" : "已核对，信任此主机"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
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
