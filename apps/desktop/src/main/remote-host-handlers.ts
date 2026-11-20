import { BrowserWindow, ipcMain } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import type { RemoteHostAuthMethod } from "@omnibuddy/contracts";
import { RemoteHostManager } from "./remote-host-manager.js";
import {
  REMOTE_HOST_ADD_CHANNEL,
  REMOTE_HOST_CONNECT_CHANNEL,
  REMOTE_HOST_TRUST_KEY_CHANNEL,
  REMOTE_HOST_CREATE_WORKSPACE_CHANNEL,
  REMOTE_HOST_DISCONNECT_CHANNEL,
  REMOTE_HOST_LIST_CHANNEL,
  REMOTE_HOST_LIST_WORKSPACES_CHANNEL,
  REMOTE_HOST_REMOVE_CHANNEL,
  REMOTE_HOST_PUBLIC_KEY_CHANNEL,
  REMOTE_HOST_INSPECT_CHANNEL,
  REMOTE_HOST_INSTALL_CHANNEL,
  REMOTE_HOST_INSTALL_PROGRESS_CHANNEL,
  REMOTE_HOST_SET_API_KEY_CHANNEL,
} from "../shared/ipc.js";

function assertOwningWindow(event: IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Remote host requests require the owning window's main frame");
  }
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name}不能为空`);
  return value;
}

/** Register the narrow SSH host and remote workspace capabilities exposed to the renderer. */
export function registerRemoteHostHandlers(manager: RemoteHostManager): void {
  ipcMain.handle(REMOTE_HOST_LIST_CHANNEL, (event) => { assertOwningWindow(event); return manager.list(); });
  ipcMain.handle(REMOTE_HOST_ADD_CHANNEL, (event, input: unknown) => {
    assertOwningWindow(event);
    if (!input || typeof input !== "object") throw new Error("主机参数无效");
    const value = input as Record<string, unknown>;
    if (typeof value.port !== "number" || !Number.isInteger(value.port)) throw new Error("容器 SSH 端口必须是整数");
    if (value.authMethod !== "key" && value.authMethod !== "password") throw new Error("SSH 登录方式无效");
    const username = requiredString(value.username, "SSH 用户名").trim();
    const password = value.password;
    if (value.authMethod === "password" && (typeof password !== "string" || password.length === 0)) {
      throw new Error("SSH 密码不能为空");
    }
    return manager.add({
      label: requiredString(value.label, "主机名称"),
      sshTarget: requiredString(value.sshTarget, "容器地址"),
      port: value.port,
      authMethod: value.authMethod as RemoteHostAuthMethod,
      username,
      ...(value.authMethod === "password" ? { password: password as string } : {}),
    });
  });
  ipcMain.handle(REMOTE_HOST_PUBLIC_KEY_CHANNEL, (event, hostId: unknown) => { assertOwningWindow(event); return manager.getClientPublicKey(requiredString(hostId, "主机 ID")); });
  ipcMain.handle(REMOTE_HOST_REMOVE_CHANNEL, (event, hostId: unknown) => { assertOwningWindow(event); return manager.remove(requiredString(hostId, "主机 ID")); });
  ipcMain.handle(REMOTE_HOST_CONNECT_CHANNEL, (event, hostId: unknown) => { assertOwningWindow(event); return manager.connect(requiredString(hostId, "主机 ID")); });
  ipcMain.handle(REMOTE_HOST_TRUST_KEY_CHANNEL, (event, hostId: unknown, fingerprint: unknown) => {
    assertOwningWindow(event);
    if (typeof fingerprint !== "string" || !/^SHA256:[A-Za-z0-9+/]{43}$/u.test(fingerprint)) {
      throw new Error("SSH 主机指纹格式无效。");
    }
    return manager.trustHostKey(requiredString(hostId, "主机 ID"), fingerprint);
  });
  ipcMain.handle(REMOTE_HOST_INSPECT_CHANNEL, (event, hostId: unknown) => { assertOwningWindow(event); return manager.inspect(requiredString(hostId, "主机 ID")); });
  ipcMain.handle(REMOTE_HOST_INSTALL_CHANNEL, (event, hostId: unknown) => {
    assertOwningWindow(event);
    const safeHostId = requiredString(hostId, "主机 ID");
    const sender = event.sender;
    return manager.installOrUpgrade(safeHostId, (progress) => {
      try {
        if (!sender.isDestroyed()) sender.send(REMOTE_HOST_INSTALL_PROGRESS_CHANNEL, { hostId: safeHostId, progress });
      } catch {
        // The user may close the settings window while the remote install continues.
      }
    });
  });
  ipcMain.handle(REMOTE_HOST_DISCONNECT_CHANNEL, (event, hostId: unknown) => { assertOwningWindow(event); return manager.disconnect(requiredString(hostId, "主机 ID")); });
  ipcMain.handle(REMOTE_HOST_LIST_WORKSPACES_CHANNEL, (event, hostId: unknown) => { assertOwningWindow(event); return manager.listWorkspaces(requiredString(hostId, "主机 ID")); });
  ipcMain.handle(REMOTE_HOST_CREATE_WORKSPACE_CHANNEL, (event, hostId: unknown, name: unknown) => {
    assertOwningWindow(event);
    return manager.createWorkspace(requiredString(hostId, "主机 ID"), requiredString(name, "项目目录名"));
  });
  ipcMain.handle(REMOTE_HOST_SET_API_KEY_CHANNEL, (event, hostId: unknown, provider: unknown, apiKey: unknown) => {
    assertOwningWindow(event);
    if (provider !== "anthropic" && provider !== "openai" && provider !== "google" && provider !== "openrouter" && provider !== "deepseek") {
      throw new Error("暂不支持此模型服务商");
    }
    return manager.setApiKey(requiredString(hostId, "主机 ID"), provider, requiredString(apiKey, "API 密钥"));
  });
}
