import { useEffect, useState } from "react";
import { NumberField } from "@base-ui/react/number-field";
import { Computer, Ellipsis, Eye, EyeOff, Minus, Plus, RefreshCw, Trash2 } from "lucide-react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { RemoteHostSummary, UiRuntime } from "@omnibuddy/contracts";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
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
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [localRefreshToken, setLocalRefreshToken] = useState(0);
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

  useEffect(() => {
    if (open) setEmbeddedPage("list");
  }, [open]);

  useEffect(() => {
    if (!open || !controls) return;
    let active = true;
    setError("");
    void controls.list().then(async (items) => {
      if (!active) return;
      setHosts(items);
      const inspected = await Promise.all(items.map(async (item) => {
        try {
          return await controls.inspect(item.id);
        } catch {
          return item;
        }
      }));
      if (active) setHosts(inspected);
    }).catch((reason: unknown) => {
      if (active) setError(toErrorMessage(reason, "无法加载远程主机"));
    });
    return () => { active = false; };
  }, [open, controls, refreshToken, localRefreshToken]);

  async function saveHost(values: RemoteHostFormValues): Promise<void> {
    if (!controls) return;
    setBusy("add");
    setError("");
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
      setError(toErrorMessage(reason, "无法添加 SSH 主机"));
    } finally {
      setBusy("");
    }
  }

  async function connectHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    setBusy(host.id);
    setError("");
    setHosts((current) => current.map((item) => item.id === host.id ? { ...item, status: "connecting", error: undefined } : item));
    try {
      const connected = await controls.connect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? connected : item));
    } catch (reason) {
      const message = toErrorMessage(reason, "SSH 连接失败");
      setHosts((current) => current.map((item) => item.id === host.id ? { ...item, status: "error", error: message } : item));
      setError(message);
    } finally {
      setBusy("");
    }
  }

  async function inspectHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    setBusy(host.id);
    setError("");
    try {
      const inspected = await controls.inspect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? inspected : item));
    } catch (reason) {
      setError(toErrorMessage(reason, "无法检查远程运行服务"));
    } finally {
      setBusy("");
    }
  }

  async function installHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    setBusy(host.id);
    setError("");
    setHosts((current) => current.map((item) => item.id === host.id ? { ...item, runtimeStatus: "installing" } : item));
    try {
      const installed = await controls.installOrUpgrade(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? installed : item));
    } catch (reason) {
      const message = toErrorMessage(reason, "无法安装远程运行服务");
      setHosts((current) => current.map((item) => item.id === host.id ? { ...item, runtimeStatus: "error", error: message } : item));
      setError(message);
    } finally {
      setBusy("");
    }
  }

  async function disconnectHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    setBusy(host.id);
    setError("");
    try {
      await controls.disconnect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? { ...item, status: "disconnected", error: undefined } : item));
    } catch (reason) {
      setError(toErrorMessage(reason, "无法断开 SSH 连接"));
    } finally {
      setBusy("");
    }
  }

  async function removeHost(host: RemoteHost): Promise<void> {
    if (!controls) return;
    setBusy(host.id);
    setError("");
    try {
      await controls.remove(host.id);
      setHosts((current) => current.filter((item) => item.id !== host.id));
    } catch (reason) {
      setError(toErrorMessage(reason, "无法删除 SSH 主机"));
    } finally {
      setBusy("");
    }
  }

  if (!controls) return null;

  return (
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
                  {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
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
                <p className="mt-1 text-xs text-muted-foreground">管理已经启动的 {runtime.appName} 远程容器，并通过 SSH 直连远端项目。</p>
              </div>
              <Button type="button" size="sm" className="rounded-[var(--radius)]" onClick={() => { setError(""); setEmbeddedPage("add"); }}>
                <Plus aria-hidden="true" />添加主机
              </Button>
            </div>
            <main className="space-y-1 p-4 sm:p-6">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">{hosts.length} 台主机</p>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="刷新主机列表" title="刷新主机列表" disabled={busy === "refresh"} onClick={() => setLocalRefreshToken((value) => value + 1)}>
                  <RefreshCw aria-hidden="true" />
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
                          </span>
                          {host.status === "connecting" ? (
                            <span role="status" className="shrink-0 text-xs text-muted-foreground">连接中</span>
                          ) : host.status === "connected" || host.status === "error" ? (
                            <span role="status" className={`shrink-0 text-xs font-medium ${host.status === "connected" ? "text-success" : "text-destructive"}`}>
                              {host.status === "connected" ? "已连接" : "连接失败"}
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
                              disabled={busy === host.id}
                              onClick={() => void installHost(host)}
                            >
                              {host.runtimeStatus === "missing" ? "安装" : "升级"}
                            </Button>
                          ) : null}
                          {host.runtimeStatus === "unknown" || host.runtimeStatus === "error" ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busy === host.id}
                              className="opacity-0 transition-none group-hover/remote-host-row:opacity-100 group-focus-within/remote-host-row:opacity-100"
                              onClick={() => void inspectHost(host)}
                            >
                              检查
                            </Button>
                          ) : null}
                          {host.status !== "connecting" && host.runtimeStatus !== "missing" ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busy === host.id}
                              className={host.status === "disconnected" ? "opacity-0 transition-none group-hover/remote-host-row:opacity-100 group-focus-within/remote-host-row:opacity-100" : undefined}
                              onClick={() => void (host.status === "connected" ? disconnectHost(host) : connectHost(host))}
                            >
                              {host.status === "connected" ? "断开" : "连接"}
                            </Button>
                          ) : null}
                          <DropdownMenu>
                            <DropdownMenuTrigger render={<Button type="button" size="icon-sm" variant="ghost" aria-label={`${host.label} 更多操作`} title="更多操作" disabled={busy === host.id} />}>
                              <Ellipsis aria-hidden="true" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" animated={false} className="min-w-36">
                              <DropdownMenuItem size="sm" variant="destructive" onClick={() => void removeHost(host)}>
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
              {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            </main>
          </>
        )}
    </ScrollArea>
  );
}

function toErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
