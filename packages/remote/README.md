# @omnibuddy/remote

Web 和 Desktop 共用官方云端环境的 HTTP 与 WebSocket 客户端。浏览器连接同源网关，Desktop 主进程通过受限 IPC 提供相同能力。客户端在收到环境快照后开放写操作，自动检测连接中断，并在第二版协议下为写入复用请求标识。具体行为见[云端架构与故障恢复](../../docs/agent-container-architecture.md)。
