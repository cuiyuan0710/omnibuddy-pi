# OmniBuddy 用户环境容器架构

> 状态：讨论方案，尚未实现。本文只描述用户 Pi runtime 的容器、数据目录、环境管理、Consul 注册与 APISIX 路由；不定义登录、业务 API、聊天协议或 UI。

## 1. 目标与范围

每个用户环境运行一个 Pi runtime 容器。一个账号可以有多个环境，多个环境可以同时运行；同一个环境首期不运行多个 runtime 副本。环境容器可以停止、删除并重建，重建时复用同一台服务器上的环境目录，以保留 Pi session 和工作区数据。

首期只保证**在原服务器上重建容器后恢复数据**。服务器目录是本机存储；把相同路径配置在另一台服务器不会带来相同的数据，因此本方案不承诺跨服务器恢复或迁移。

## 2. 架构图

管理控制链路和环境请求链路是两条不同的链路。环境管理服务控制所有环境的容器并维护 APISIX 路由；Pi runtime 启动时注册自身到 Consul。正常请求由 APISIX 通过 Consul 发现 runtime 后直接转发，不经过环境管理服务。

```mermaid
flowchart LR
  subgraph Control[容器管理控制链路]
    M[一份共享的环境管理服务]
    D[Docker Engine\n原服务器]
    M -->|创建、停止、重建容器| D
  end

  subgraph Host[承载该环境的原服务器]
    R[Pi runtime 容器\nenvironmentId: env-abc]
    S[(服务器目录\nenvironments/env-abc/session)]
    W[(服务器目录\nenvironments/env-abc/workspace)]
    R -->|bind mount| S
    R -->|bind mount| W
  end

  G[APISIX]
  M -.->|Admin API：维护环境路由| G
  D -->|运行容器| R
  C[请求方] -->|按 environmentId 请求| G
  G -->|Consul 服务发现| CS[Consul 集群]
  R -->|启动注册 / 正常退出注销；接入方式待定| CS
  CS -.->|返回健康实例列表| G
  G -->|直接转发到健康实例| R
```

图中环境管理服务是一份共享管理服务，不是每个环境一份。首期按单台原服务器部署，因此管理服务控制该服务器上的 Docker Engine。每个环境各自有 Pi runtime 容器和数据目录。

## 3. 组件职责

| 组件 | 容器层职责 | 不负责的事情 |
|---|---|---|
| 环境管理服务 | 接收环境生命周期操作；在 Docker Engine 创建、停止、重建容器；创建环境目录；创建或删除 APISIX 环境路由 | 不代理正常的 Pi 聊天请求；不替 Pi runtime 注册 Consul 服务 |
| Docker Engine | 按指定镜像、环境变量、网络和 bind mount 管理容器进程 | 不负责服务发现或数据跨服务器同步 |
| Pi runtime 容器 | 启动 Pi HTTP 服务；把自身实例注册到 Consul；正常退出时注销；提供健康检查端点；读写本环境挂载目录 | 不管理 Docker Engine；不访问其他环境的数据目录 |
| Consul | 保存 runtime 服务注册与健康状态；向 APISIX 提供某个 service name 的健康实例 | 不创建容器；不维护 APISIX 路由；不保存 Pi session 文件 |
| APISIX | 按环境路由直接代理请求；用 Consul discovery 将稳定 service name 解析为健康实例 | 不创建容器；不负责保留 session/workspace 数据 |

环境管理服务需要访问 Docker Engine 管理接口和 APISIX Admin API。Pi runtime 不需要 Docker 管理权限。首期环境管理服务与 Docker Engine 的部署位置、进程形式尚未锁定；容器控制接口可通过本机 Docker socket 或 Docker Engine API 访问。

## 4. 环境、服务与容器标识

需要区分稳定的环境身份和会变化的容器实例：

| 标识 | 示例 | 生命周期 |
|---|---|---|
| `environmentId` | `env-abc` | 稳定；重建容器后仍代表同一环境 |
| Consul `serviceName` | `env-abc` | 建议由 `environmentId` 确定；可直接使用相同字符串 |
| Consul `instanceId` / Docker `containerId` | 每次启动新值 | 单次容器实例标识；删除或重建后变化 |
| 实例地址 | 容器 IP 与端口 | 由当前运行实例提供；重建后可能变化 |

Docker 自动生成的实际 `containerId` 不应用作 `environmentId`：否则容器重建时，APISIX 路由、Consul 服务名和数据归属都会被迫更换。请求中用于选择环境的 ID 应是稳定的 `environmentId`。路由匹配它，APISIX upstream 使用对应的 Consul `serviceName`；Consul 再返回当前健康的 runtime 地址。

首期约定一个 `environmentId` 同时只有一个活动 runtime 实例。多个环境可以并行运行；同一环境的多个副本、同一 session 的跨副本路由不在本方案中。

## 5. 服务器目录与容器挂载

建议的目录结构如下，根目录名称是部署配置项，不是已经落地的路径约定：

```text
<host-data-root>/environments/<environmentId>/
├── session/
└── workspace/
```

挂载关系：

| 原服务器目录 | 容器内路径 | 用途 |
|---|---|---|
| `.../<environmentId>/session` | `/data/omni-buddy/session` | Pi session 持久化数据 |
| `.../<environmentId>/workspace` | `/workspace` | 该环境的项目与工作区文件 |

容器删除时不能删除这两个服务器目录。重建同一环境时，环境管理服务必须在**同一台原服务器**重新挂载相同目录，并保持容器内路径稳定。目录的宿主机 owner/group 与容器运行用户必须匹配，保证 Pi runtime 可读写。

### 与当前 `@omnibuddy/agent-pi` 的路径对接

当前 `@omnibuddy/agent-pi` 根据 `agentDir/sessions/<cwd-hash>` 构造会话目录。它不会仅因为挂载了 `/data/omni-buddy/session` 就自动把 session 写到该目录。实现容器镜像前，需让 Pi 适配器把持久 session root 配到 `/data/omni-buddy/session`，并验证重建后能以相同 workspace `cwd` 列出和打开既有 session。

首期明确持久化的是 session 与 workspace。Pi agent 配置、扩展、skills 等是否也需要作为独立目录持久化，目前未决定，不应误认为已包含在上述两个挂载中。

## 6. 镜像与容器配置

- Runtime 镜像在发布阶段构建；新环境只拉取/使用已发布镜像，不在用户环境创建过程中现场安装依赖或构建镜像。
- 镜像版本应在环境记录中可识别，以便定位某环境实际运行的 runtime 版本；回滚策略可在实施阶段确定。
- 当前 `@omnibuddy/agent-pi` 使用的 Pi SDK 要求 Node.js `>=22.19.0`，镜像应满足该版本要求。
- 每个容器注入稳定的 `environmentId`、Consul 服务标识、监听端口和持久目录路径；实例 ID 与容器地址由每次启动实例生成/发现。
- 首期明确不设置 CPU、内存和进程数上限。
- 建议的安全基线：runtime 以非 root 用户运行、不开 privileged、不挂载 Docker socket，只挂载本环境目录；Consul 注册权限仅允许登记/注销该环境服务。此为安全建议，尚未逐项确认。

## 7. 创建、停止、重建和删除流程

### 创建环境

1. 环境管理服务收到一个稳定 `environmentId`，为它创建服务器目录及 `session/`、`workspace/` 子目录。
2. 管理服务在原服务器通过 Docker Engine 启动发布好的 runtime 镜像，绑定两个目录并传入该环境配置。
3. Pi runtime 启动 HTTP 服务后，由 runtime 自身注册服务名（建议等于 `environmentId`）、当前实例地址和健康检查配置。
4. Consul 健康检查机制确认 runtime 健康；具体健康检查的执行位置和方式待实施时确定。Consul 中只有健康实例应被 APISIX 发现。
5. 健康检查通过后，环境管理服务通过 APISIX Admin API 创建或启用该环境路由。该路由将环境路径/路由键映射到固定 Consul service name。
6. 只有 runtime 健康且路由就绪后，环境才可视为可用。

### 停止环境

1. 环境管理服务先阻止新请求进入该环境（禁用/删除 APISIX 路由，或按维护策略暂时摘除）。
2. Docker Engine 向容器发送正常停止信号。
3. Pi runtime 在正常退出钩子中注销当前实例；具体 Consul 注册接口/连接方式待实施时确定。
4. 如果进程被强杀或宿主机突然掉电，正常注销不会执行；Consul 健康检查应将实例标记为不健康，并按配置清理失效实例。
5. 服务器 `session/`、`workspace/` 目录保留。

### 同机重建容器

1. 停止旧 runtime。首期一个环境只有一个活动实例，因此重建期间该环境会短暂不可用。
2. 保留 `environmentId` 和原服务器目录。
3. 删除旧容器并启动新容器，重新 bind mount 相同目录；新容器 ID、实例 ID和网络地址可以变化。
4. 新 Pi runtime 按同一个 Consul service name 注册新实例；健康检查通过后，APISIX 路由继续使用稳定 service name 指向新实例。
5. session 路径与 workspace `cwd` 保持一致，Pi 才能按已有索引找到历史记录。

### 删除环境入口

当前已讨论的方向是：先移除用户可见环境入口并停止 runtime，数据暂时保留；保留期限和最终清理流程未定。停止/删除容器时不得顺带删除 bind-mounted 数据目录。环境管理服务必须将“容器生命周期”和“数据目录清理”作为两个明确操作。

## 8. Consul 注册与 APISIX 路由

### Runtime 自注册

已确定由 **Pi runtime 自己负责注册、健康维护与正常退出注销**；环境管理服务只管理容器与 APISIX 路由，不替 Pi runtime 注册 Consul 服务。runtime 使用哪一个 Consul 注册 API、是否经宿主机上的 Consul Agent 接入，属于后续部署实现细节；当前架构不要求每个环境额外运行一个 Agent 容器。

注册内容需要满足：

- 服务名稳定（建议 `serviceName = environmentId`）。
- 实例 ID 每次容器启动唯一，可用容器实例标识生成。
- 注册地址必须能从 APISIX 网络访问，端口是 runtime 容器监听端口。
- 配置 `/health` 检查，并让 Consul 服务发现仅返回健康实例；健康检查的执行位置与失败清理机制待实施时验证。
- 正常关闭时 runtime 显式注销；异常退出依靠健康检查与 Consul 清理配置收敛。
- 注册凭证应仅允许登记/注销所属环境的服务，不能使用宽权限的 Consul 管理 token；具体 ACL 与凭证下发方式待定。

这里“runtime 自注册”明确的是**由哪个应用组件负责发起注册/注销**，并未指定网络上连接的 Consul endpoint。具体 endpoint 必须符合 Consul 的部署方式，并保证 runtime 只能操作自己的服务注册。

### APISIX 路由

- 环境管理服务负责通过 APISIX Admin API 管理环境级路由；它不负责 Consul 注册。
- 每个环境的路由绑定稳定的 `environmentId` 和 Consul `serviceName`。APISIX upstream 使用 Consul discovery；环境路由不绑定容易变化的容器 IP。
- APISIX 根据服务发现结果选择健康实例，直接代理到 Pi runtime。
- runtime 重建时 service name 不变，因此通常不需要更改该环境路由；实例地址由 runtime 新注册更新。
- 删除环境入口时移除/禁用对应 APISIX 路由；停止 runtime 后 Consul 中不再有健康实例。
- Admin API 密钥只交给环境管理控制链路，不能暴露给 Pi runtime 或请求方。

请求 URI 中具体如何编码 `environmentId`（例如路径段或其他 APISIX 路由键）尚未定；容器架构只要求 APISIX 能稳定匹配到该环境路由。

## 9. 健康检查与故障行为

Runtime 建议提供轻量 `GET /health`。检查进程是否已开始监听、所需 session/workspace 目录是否存在且可写、runtime 是否完成初始化；健康检查不应调用模型 API，以免健康探测产生计费请求或受模型服务抖动影响。

| 故障 | 预期行为 |
|---|---|
| Runtime 启动失败 | Consul 不应报告健康；APISIX 不应把流量发给该实例；环境管理服务记录启动失败并可重试 |
| 容器正常停止 | runtime 注销 Consul 实例；管理链路停止/摘除 APISIX 环境路由；数据目录保留 |
| 容器异常退出 | 健康检查使 Consul 将实例标为不健康并清理；APISIX 无健康上游时请求失败，不转到其他环境 |
| 同机重建 | 新实例注册同一 service name；检查通过后重新可用，原 session/workspace 由 bind mount 保留 |
| 原服务器永久丢失 | 本地 bind mount 数据无法自动恢复；跨服务器复制、共享存储、备份策略不在首期范围 |
| APISIX 或 Consul 暂时不可用 | 影响环境发现/路由；容器本地目录数据不因此消失 |

## 10. 本方案和 demo 的差异

Demo 已展示单机 Docker 中运行 Pi SDK、独立用户数据卷、runtime 健康检查、APISIX 路由管理脚本等思路。当前方案在容器层拟调整为：

| 方面 | Demo 当前做法 | 当前讨论的目标 |
|---|---|---|
| 环境管理 | 通过 shell 脚本手动部署/停止用户 Compose 项目 | 一份共享环境管理服务管理全部环境容器 |
| 持久数据 | Docker named volumes | 每环境服务器目录 bind mount，重建时复用原路径 |
| 路由标识 | `X-User-Id` 匹配 APISIX 路由 | 稳定 `environmentId` 作为环境路由键；不以客户端 user header 选择容器 |
| 服务发现 | Docker 网络别名作为 APISIX upstream | runtime 自注册 Consul；APISIX 原生 Consul discovery 找健康实例 |
| Consul | Demo 没有 runtime Consul 注册 | 新方案由 Pi runtime 管理自身注册生命周期；APISIX 使用 Consul discovery；具体 Consul 接入与健康检查部署方式待定 |
| 镜像 | demo 脚本部署时可以构建镜像 | 发布阶段构建，创建环境时复用发布镜像 |

## 11. 落地前必须补齐的容器实现项

1. 新增共享环境管理服务的运行入口与 Docker Engine 生命周期适配。
2. 构建并发布满足当前 Pi SDK Node 版本要求的 runtime 镜像。
3. 实现 Pi runtime HTTP 服务、启动/关闭时 Consul 自注册/注销和健康端点。
4. 确定 Pi runtime 使用的 Consul 注册接口、ACL 和健康检查执行方式；让 Consul 返回 APISIX 可达的 runtime 地址。
5. 配置 APISIX Consul discovery，并由环境管理服务通过 Admin API 创建/更新/删除每环境路由。
6. 建立 environmentId 到服务器位置、目录、镜像版本、容器状态和 service name 的最小持久控制记录；记录存储实现尚未确定。
7. 让 `@omnibuddy/agent-pi` 使用 `/data/omni-buddy/session` 作为实际 session root，并确保 workspace `cwd` 在同机重建前后稳定。
8. 实现容器目录 owner/group 初始化，以及停止、异常退出、同机重建时 Consul 与 APISIX 状态的收敛。

## 12. 明确决定与未决项

### 已确认

- 每个环境一个活动 Pi runtime；多个环境可以同时在线。
- 环境运行后立即启动 runtime；通过健康检查后才视为可用。
- runtime 镜像在发布阶段构建；创建环境时直接运行该镜像。
- 每环境有独立服务器目录，session 与 workspace 分开挂载到 `/data/omni-buddy/session` 和 `/workspace`。
- 同机删除并重建容器要复用原目录；首期不承诺 A 服务器目录可在 B 服务器直接读取。
- runtime 发起自身 Consul 注册/注销；环境管理服务负责容器管理和 APISIX 路由管理。
- 首期不配置 CPU、内存、进程数上限。
- 删除环境入口后先保留数据；保留期限未定。
- 本次文档和架构讨论不改应用代码，也不执行数据迁移。

### 尚未锁定

- 环境管理服务具体作为宿主机进程还是容器部署，以及 Docker socket/API 的访问方式。
- Consul 注册接口与连接方式、ACL 策略、健康检查执行位置/间隔和失效实例清理时间。
- 服务器数据根目录的实际配置值与容器 UID/GID。
- `environmentId` 路由键的 URI 形式；Consul `serviceName` 建议与 `environmentId` 相同，但最终命名规则仍需落定。
- Pi agent 设置、扩展和 skills 等除 session/workspace 外的数据是否持久化。
- 删除入口后数据保留时长与最终清理策略。
- 用户 runtime 的网络访问范围与最终容器安全配置。
