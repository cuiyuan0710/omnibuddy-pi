/** The official Web and Desktop entry point is an origin, without a path or credentials. */
export function parseCloudOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("云端地址无效，请填写完整的 HTTP 或 HTTPS 地址。");
  }
  if (!/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value.trim()) || url.hostname.includes("*")) {
    throw new Error("云端地址只允许协议、主机名和端口。");
  }
  return url.origin;
}

/** The two local development URLs are interchangeable. Desktop sends no Origin. */
export function allowedCloudOrigin(webOrigin: string, origin?: string) {
  if (origin === undefined || origin === webOrigin) return true;
  const web = new URL(webOrigin);
  if (web.hostname !== "localhost" && web.hostname !== "127.0.0.1") return false;
  web.hostname = web.hostname === "localhost" ? "127.0.0.1" : "localhost";
  return origin === web.origin;
}
