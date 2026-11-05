# Pi 内置 Provider 远程验证

这个最小验证只查询 Pi SDK 自带的 Provider ID 列表，不连接模型服务，也不读取 API Key。

```text
客户端 -> Gateway (Bearer Token) -> Agent Server -> Pi SDK getBuiltinProviders()
```

`GET /api/pi/providers/builtin` 返回 Pi SDK 的 `getBuiltinProviders()` 原始 JSON 数组。契约包直接复用 Pi SDK 的 `BuiltinProvider` 类型，不重新定义 Provider 名称或数据结构。这里的“内置 Provider”指 Pi 静态模型目录中带有模型清单的 Provider；Pi SDK 的动态 Provider 不一定出现在这个列表中。

## 本机开发

在两个 PowerShell 窗口分别启动服务：

```powershell
cd D:\omni-buddy-pi
bun run dev:agent-server
```

```powershell
cd D:\omni-buddy-pi
$env:AGENT_BASE_URL = 'http://127.0.0.1:8081'
$env:GATEWAY_TOKEN = 'dev123'
bun run dev:gateway
```

从第三个窗口经 Gateway 验证：

```powershell
$env:GATEWAY_TOKEN = 'dev123'
bun run check:remote-providers
```

该命令使用 `@omnibuddy/remote` 的 `createRemoteBuiltinProviderClient({ baseUrl, token })`，经 Gateway 取回数组，并逐项核对它与 Pi SDK 本地返回值一致。也可以直接用 `Invoke-RestMethod` 携带 Bearer Token 查询同一接口。

## Docker Compose

```powershell
cd D:\omni-buddy-pi
$env:GATEWAY_TOKEN = 'dev123'
docker compose up --build
```

Compose 只把 Gateway 的 `8080` 发布到宿主机；Agent Server 只在 Compose 内部网络可访问。验证完成后可用 `docker compose down` 停止。

`dev123` 仅用于本机验证。部署时必须设置随机 `GATEWAY_TOKEN`。此阶段是单用户链路验证，不包含账号系统、模型设置、API Key、Pi 会话、Web UI 或 SSE。
