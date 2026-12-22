export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message
    .replace(/^Error invoking remote method ["'][^"']+["']:\s*/iu, "")
    .replace(/^(?:(?:Error|TypeError):\s*)+/u, "")
    .split(/\r?\n/u, 1)[0]
    ?.trim() ?? "";
}

export function userFacingError(error: unknown, fallback: string): string {
  const message = errorMessage(error);
  const statusCode = message.match(/\bHTTP\s+(\d{3})\b/iu)?.[1];
  if (statusCode === "401") return "访问密钥无效或未配置，请检查后重试。";
  if (statusCode === "403") return "访问密钥没有调用权限，请检查服务商的权限设置。";
  if (statusCode === "404") return "找不到服务商接口，请检查服务商地址和接口类型。";
  if (statusCode === "429") return "请求过于频繁，请稍后重试。";
  if (statusCode && Number(statusCode) >= 500) return `服务商暂时无法处理请求（${statusCode}），请稍后重试。`;
  if (statusCode && Number(statusCode) >= 400) return `服务商请求失败（${statusCode}），请检查服务商配置。`;

  if (/\/models.*没有返回 JSON/iu.test(message)) return "服务商没有返回可识别的数据，请检查服务商地址和接口类型。";
  if (/\/models.*不是模型列表/iu.test(message)) return "服务商返回的数据格式无法识别，请检查服务商地址和接口类型。";

  if (/ECONNRESET|EPIPE|socket hang up|connection reset by peer/iu.test(message)) {
    return "与服务商的连接中断，请检查网络后重试。";
  }
  if (/ECONNREFUSED/iu.test(message)) return "服务商拒绝连接，请检查服务商地址和服务状态。";
  if (/ETIMEDOUT|timed?\s*out|timeout/iu.test(message)) return "连接服务商超时，请检查网络后重试。";
  if (/ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|no route to host/iu.test(message)) {
    return "无法连接到服务商，请检查服务商地址和网络。";
  }
  if (/unauthorized|authentication|invalid (?:api key|credential)|api key.{0,20}(?:invalid|incorrect)/iu.test(message)) {
    return "访问密钥无效或未配置，请检查后重试。";
  }
  if (/forbidden|permission denied/iu.test(message)) return "访问密钥没有调用权限，请检查服务商的权限设置。";
  if (/rate limit|too many requests/iu.test(message)) return "请求过于频繁，请稍后重试。";

  if (!message || !/[\u3400-\u9fff]/u.test(message)) return fallback;
  return message;
}
