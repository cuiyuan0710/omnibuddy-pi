import { BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCloudConnection } from "@omnibuddy/remote";
import { isCloudEnvironmentId, parseCloudOrigin } from "@omnibuddy/contracts";
import { CLOUD_EVENT_CHANNEL, CLOUD_INFO_CHANNEL, CLOUD_LISTEN_CHANNEL, CLOUD_MEDIA_OPEN_CHANNEL, CLOUD_REQUEST_CHANNEL, CLOUD_USAGE_CHANNEL } from "../shared/ipc";
import { openMediaStream } from "./workspace-media";

function owner(event: IpcMainInvokeEvent | IpcMainEvent) {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("云端操作只能由当前窗口发起。");
  }
  return event.sender;
}

declare const __CLOUD_GATEWAY__: string;

function officialGateway(home: string) {
  let value = process.env.OMNIBUDDY_CLOUD_GATEWAY?.trim();
  if (!value) {
    try {
      value = readFileSync(join(home, "cloud-gateway.txt"), "utf8").trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return parseCloudOrigin(value || __CLOUD_GATEWAY__);
}

/** Resolve only on cloud connection so invalid configuration cannot block local or SSH startup. */
export function registerCloudHandlers(home: string) {
  let gateway: string | undefined;
  const connect = (id: string) => createCloudConnection(gateway ??= officialGateway(home), id);
  const clients = new Map<WebContents, {
    id: string;
    connection: ReturnType<typeof createCloudConnection>;
    release: () => void;
  }>();
  function close(sender: WebContents) {
    clients.get(sender)?.release();
    clients.delete(sender);
  }
  ipcMain.handle(CLOUD_INFO_CHANNEL, (event, id: string) => {
    owner(event);
    return connect(id).info();
  });
  ipcMain.handle(CLOUD_USAGE_CHANNEL, (event, id: string) => {
    const client = clients.get(owner(event));
    if (!client || client.id !== id) throw new Error("请先连接该云端环境。");
    return client.connection.getUsage();
  });
  ipcMain.on(CLOUD_LISTEN_CHANNEL, (event, id: string, subscribe: boolean) => {
    if (!isCloudEnvironmentId(id)) return;
    const sender = owner(event);
    if (!subscribe) {
      if (clients.get(sender)?.id === id) close(sender);
      return;
    }
    close(sender);
    if (!gateway) return;
    const connection = connect(id);
    const unsubscribe = connection.subscribe((message) => {
      if (!sender.isDestroyed()) sender.send(CLOUD_EVENT_CHANNEL, id, message);
    });
    const cleanup = () => close(sender);
    sender.once("destroyed", cleanup);
    sender.once("did-start-loading", cleanup);
    clients.set(sender, { id, connection, release() {
      sender.off("destroyed", cleanup);
      sender.off("did-start-loading", cleanup);
      unsubscribe();
    } });
  });
  ipcMain.handle(CLOUD_MEDIA_OPEN_CHANNEL, (event, scope, path, preview, id: string) => {
    const sender = owner(event);
    const client = clients.get(sender);
    const connection = client?.id === id ? client.connection : connect(id);
    return openMediaStream(sender, preview, (range) => connection.request("files", "readMediaRange", [scope, path, range]) as Promise<string>);
  });
  ipcMain.handle(CLOUD_REQUEST_CHANNEL, (event, id: string, group: string, method: string, args: unknown[]) => {
    const client = clients.get(owner(event));
    // React child effects can request the initial lists before the parent subscribes.
    const connection = client?.id === id ? client.connection : connect(id);
    return connection.request(group, method, args);
  });
  return () => { for (const sender of clients.keys()) close(sender); };
}
