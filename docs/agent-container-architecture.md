# 用户环境容器架构

> 当前处于第 4.5.5 阶段，已实现云端会话存储整理、自动重连、请求去重、中断恢复、容器资源限制、可选磁盘硬配额和环境网络隔离。打包、替换、升级、回滚和双端验收步骤见[官方云端环境](../deploy/cloud/README.md)。用户登录授权、Consul ACL 和宿主机级网络策略仍留在第 5 阶段。

## 1. 目标与范围

每个用户环境运行一个 Pi runtime 容器。一个账号可以有多个环境，多个环境可以同时运行；同一个环境首期不运行多个 runtime 副本。每个 runtime 进入自己的 Docker bridge，其他 Agent 容器不能直接互连。APISIX 与 Consul 按环境加入对应网络，以代理请求和探测健康状态。环境容器可以停止、删除并重建，重建时复用同一台服务器上的环境目录，以保留 Pi session 和工作区数据。

首期只保证**在原服务器上重建容器后恢复数据**。服务器目录是本机存储；把相同路径配置在另一台服务器不会带来相同的数据，因此本方案不承诺跨服务器恢复或迁移。

## 2. 架构图

环境管理服务控制所有环境的容器，负责 Consul 服务登记与 APISIX 路由。APISIX 通过 Consul 发现 runtime 后直接转发客户端请求。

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
  C[Web / Desktop] -->|HTTP / WebSocket| W1[Caddy]
  W1 -->|保留环境路径| G
  G -->|Consul 服务发现| CS[Consul 集群]
  M -.->|核对当前实例| R
  M -->|注册与注销实例| CS
  G ---|保存路由配置| E[(etcd)]
  CS -.->|返回健康实例列表| G
  G -->|按环境接入专属网络并直连| R
  CS -.->|按环境接入专属网络并检查| R
```

同一服务器上的环境共用一份环境管理服务。每个环境各有 Pi runtime 容器、数据目录和独立 bridge。管理服务、APISIX 与 Consul 按需加入各环境的专属网络，etcd 和 Caddy 只加入控制网络。管理服务会在共享容器重建后恢复网络接入。

Agent 启动脚本在自己的网络命名空间安装 nftables 出站规则。允许回复网关与探测连接，允许回环、Docker DNS 和公网 IPv4。拒绝主动连接私网、桥接网关、链路本地及常见云元数据地址，拒绝外部 IPv6。当 `WEB_ORIGIN` 使用 IPv4 地址时也拒绝直连这个入口。域名、其他公网入口与外部代理仍需额外访问控制。内网模型和 MCP 服务需要另行规划接入方式。

## 3. 组件职责

| 组件 | 容器层职责 | 不负责的事情 |
|---|---|---|
| 环境管理服务 | 管理容器、环境目录、项目配额、独立网络、Consul 服务和 APISIX 路由 | 不代理正常的 Pi 聊天请求 |
| Docker Engine | 按指定镜像、资源限制、专属网络和 bind mount 管理容器进程 | 不负责服务发现或数据跨服务器同步 |
| Pi runtime 容器 | 启动 Pi HTTP 服务，提供实例信息和健康检查端点，读写本环境挂载目录 | 无权管理 Docker Engine 或 Consul，不能直接连接其他环境 Agent |
| Consul | 保存 runtime 服务注册与健康状态；向 APISIX 提供某个 service name 的健康实例 | 不创建容器；不维护 APISIX 路由；不保存 Pi session 文件 |
| APISIX | 按环境路由直接代理请求；用 Consul discovery 将稳定 service name 解析为健康实例 | 不创建容器；不负责保留 session/workspace 数据 |

环境管理服务使用 TypeScript、Node.js、Fastify、SQLite 和 dockerode。服务以容器运行，通过本机 Docker Socket 和 APISIX Admin API 管理容器与路由。用户环境没有 Docker 管理权限。

## 4. 环境、服务与容器标识

需要区分稳定的环境身份和会变化的容器实例：

| 标识 | 示例 | 生命周期 |
|---|---|---|
| `environmentId` | `env-abc` | 稳定；重建容器后仍代表同一环境 |
| Consul `serviceName` | `env-abc` | 建议由 `environmentId` 确定；可直接使用相同字符串 |
| Consul `instanceId` / Docker `containerId` | 每次启动新值 | 单次容器实例标识；删除或重建后变化 |
| 实例地址 | 容器 IP 与端口 | 由管理服务读取 Docker 网络信息，重建后可能变化 |

Docker 自动生成的实际 `containerId` 不应用作 `environmentId`：否则容器重建时，APISIX 路由、Consul 服务名和数据归属都会被迫更换。请求中用于选择环境的 ID 应是稳定的 `environmentId`。路由匹配它，APISIX upstream 使用对应的 Consul `serviceName`；Consul 再返回当前健康的 runtime 地址。

首期约定一个 `environmentId` 同时只有一个活动 runtime 实例。多个环境可以并行运行；同一环境的多个副本、同一 session 的跨副本路由不在本方案中。

## 5. 服务器目录与容器挂载

本地开发数据根目录为 `~/.omnibuddy-dev/cloud`，单机部署默认为 `/data/omnibuddy`。部署时可以通过 `DATA_ROOT` 设置根目录，或用优先级更高的 `ENVIRONMENTS_DIR` 覆盖下图中的 `environments` 目录位置。管理服务的 `environments.sqlite` 在本地开发时写入 `~/.omnibuddy-dev/cloud/manager/`，单机部署继续使用 Compose 卷 `manager`。

```text
<host-data-root>/environments/<environmentId>/
├── session/
└── workspace/
```

挂载关系：

| 原服务器目录 | 容器内路径 | 用途 |
|---|---|---|
| `.../<environmentId>/session` | `/data/omnibuddy/session` | 项目数据库、Pi 会话和用户资源 |
| `.../<environmentId>/workspace` | `/workspace` | 该环境的项目与工作区文件 |

容器删除时不能删除这两个服务器目录。重建同一环境时，环境管理服务必须在**同一台原服务器**重新挂载相同目录，并保持容器内路径稳定。目录的宿主机 owner/group 与容器运行用户必须匹配，保证 Pi runtime 可读写。默认不限制磁盘容量。启用硬配额后，`session` 与 `workspace` 共用 20 GiB 上限。

### 与当前 `@omnibuddy/agent-pi` 的路径对接

Desktop 主进程、SSH Worker 与 Agent Server 共用 `@omnibuddy/project-store`。各自的 `catalog.sqlite` 在 `projects` 表保存项目 ID、显示名称、工作目录和隐藏状态。云端按项目名称重新打开已移除的项目，保留原 ID 和目录。云端还用 `cloud_requests` 表进行写入去重。

- Desktop 开发版使用 `~/.omnibuddy-dev/catalog.sqlite`，正式版使用 `~/.omnibuddy/catalog.sqlite`。首次启动导入原 `projects.json`，保留原文件。Windows 本地路径忽略大小写，SSH 目录按主机 ID 和区分大小写的远端路径识别。
- 每个 Agent 将 `/data/omnibuddy/session` 作为 `agentDir` 和 `HOME`，独立保存 `catalog.sqlite`。模型设置、用户技能、MCP 与 Pi 用户目录都计入环境磁盘用量。管理服务通过 `SESSION_ROOT` 把挂载点传给 Agent。Web 和 Desktop 连接官方云端时通过 Agent 访问这份数据。

- Pi 在 `sessions/<cwd-hash>/` 下保存 JSONL。会话列表、名称、首条消息、时间和聊天历史都从 Pi 读取。没有名称时，侧栏使用首条消息的前 100 个字符作为标题。
- Pi 默认在首条消息时才创建文件。云端创建空会话时，适配器提前写入 SDK 生成的会话头，让另一端可以立即发现它。后续由 Pi 追加消息和设置变更。
- 云端日常会话使用 `/workspace/.daily/<sessionId>`，项目使用 `/workspace/<projectId>`。SSH Worker 在配置的工作区根目录下创建 `<projectId>` 子目录。两端都以项目 UUID 命名，项目改名时目录保持不变。服务端先校验实际目录，再由 Pi 按目录和会话 ID 查找文件，拒绝错误配对和已删除的会话。
- 附件原件保存在云端的 `/workspace/.attachments/<sessionId>/`，或本机和 SSH 主机数据目录下的 `attachments/<sessionId>/`。新对话添加第一个附件时只预留 ID 和目录，首次发送时用这个 ID 创建 Pi 会话。文件索引和草稿状态保存在对应宿主的 `catalog.sqlite`。
- 关闭草稿会清理未发送的副本。宿主在启动时和每小时检查一次，清理超过 24 小时没有活动的草稿。已发送附件随会话保留，删除会话时一并清理。备份和恢复时应一起处理附件目录、索引和 Pi 会话。目录按会话划分，同一环境中的 Shell 仍受系统文件权限约束。

当前开发版本将模型配置与凭证、工具设置、MCP 配置及用户 Skills 一同放入 `agentDir`。项目自己的资源保存在工作区，内置 Skills 和插件随镜像发布。上述目录和备份需要与凭证同等级别的保护。

## 6. 镜像与容器配置

- Runtime 镜像在发布阶段构建；新环境只拉取/使用已发布镜像，不在用户环境创建过程中现场安装依赖或构建镜像。
- 不符合隔离要求的容器在管理服务启动后直接替换。替换会中断运行中的任务，保留环境 ID 和挂载数据，清除原镜像和回滚记录。已停止的环境保持停止，下次启动时替换。
- 符合隔离要求的版本之间保留常规升级与回滚。发布包用应用版本与内容摘要标记镜像。SQLite 保存环境的镜像名、实际镜像 ID、Web 来源和升级前的版本。常规升级按环境串行执行，跳过忙碌环境。升级失败或健康检查超时后尝试按原镜像 ID 恢复。
- 当前 `@omnibuddy/agent-pi` 使用的 Pi SDK 要求 Node.js `>=22.19.0`，镜像应满足该版本要求。
- Agent 容器接收环境 ID、Web 来源和持久目录路径。实例 ID 在每次进程启动时重新生成。Agent 无需接收 Consul 地址、管理密钥或 Docker Socket。
- 每个环境限制为 2 vCPU、2 GiB 内存，MemorySwap 与 Memory 相同以禁用额外 swap。容器根文件系统只读，`/tmp` 为最多 256 MiB 的 tmpfs。
- 只有镜像内的初始化程序以 root 运行，设置网络规则后清空 Linux 能力并切换到 UID/GID 1000。通过 seccomp 限制业务进程修改项目属性和继承标记。Agent 只挂载本环境目录，Docker 日志按 10 MiB × 3 轮转。
- 磁盘配额默认关闭，管理服务不遍历用户目录。安装或升级时加 `--disk-quota` 可开启 20 GiB 硬配额，成功后随部署快照保留。部署脚本仅在启用时加载 `compose.quota.yaml`，为管理服务增加 `CAP_SYS_ADMIN`。
- 硬配额要求 Linux 5.14 及以上，并使用已开启项目配额且强制执行的 XFS 或 ext4 数据盘。管理服务使用 `quotactl_fd` 设置与回读硬限制，管理库中的 `environment_quota_projects` 记录环境 ID 和项目 ID 的对应关系。首次配置递归标记已有目录，新文件继承项目 ID。超过上限的已有目录无法启动。移除环境保留分配记录，避免复用。

## 7. 创建、停止、重建和删除流程

### 创建环境

1. 环境管理服务收到一个稳定 `environmentId`，创建专属 bridge、服务器目录及 `session/`、`workspace/` 子目录。已启用硬配额时，为环境目录设置项目配额。
2. 管理服务将自身、APISIX 与 Consul 接入该 bridge，再通过 Docker Engine 启动发布好的 runtime 镜像。容器限制为 2 vCPU、2 GiB 内存、只读根文件系统，并把两个目录按原路径挂载。
3. 管理服务使用从 Docker 获取的地址读取 Agent 的 `/info`，核对环境与实例 ID 后向 Consul 注册服务名、实例地址和健康检查配置。
4. Consul 从该环境专属网络访问带实例 ID 的健康检查端点，管理服务等到唯一健康实例和实际容器地址一致。
5. 健康检查通过后，环境管理服务通过 APISIX Admin API 创建或启用该环境路由。该路由将环境路径/路由键映射到固定 Consul service name。
6. 只有 runtime 健康且路由就绪后，环境才可视为可用。

### 停止环境

1. 环境管理服务先阻止新请求进入该环境（禁用/删除 APISIX 路由，或按维护策略暂时摘除）。
2. Docker Engine 向容器发送正常停止信号。
3. 环境管理服务通过 Consul HTTP API 注销该环境实例。
4. 如果突然掉电，Consul 健康检查会将失效实例标记为不健康并按配置清理。
5. 服务器 `session/`、`workspace/` 目录保留。

### 同机重建容器

1. 停止旧 runtime。首期一个环境只有一个活动实例，因此重建期间该环境会短暂不可用。
2. 保留 `environmentId` 和原服务器目录。
3. 删除旧容器并启动新容器，重新 bind mount 相同目录；新容器 ID、实例 ID和网络地址可以变化。
4. 管理服务按同一个 Consul service name 注册新实例。健康检查通过后，APISIX 路由继续使用该名称指向新实例。
5. session 路径与 workspace `cwd` 保持一致，Pi 才能按已有索引找到历史记录。

### 删除环境入口

管理服务撤销路由、停止和移除容器、注销服务、断开共享服务的网络连接并移除该环境的 bridge。保留挂载数据及项目配额记录，保留期限和最终清理流程未定。

## 8. Consul 注册与 APISIX 路由

### 管理服务注册

环境管理服务通过共享 Consul 实例的 `/v1/agent/service/register` 登记 Agent。每次检查核对实例 ID、地址和端口，发现注册丢失时重新登记。

注册内容需要满足：

- 服务名稳定（建议 `serviceName = environmentId`）。
- 实例 ID 每次容器启动唯一，可用容器实例标识生成。
- 注册地址必须能从 APISIX 与 Consul 接入的环境专属网络访问，端口是 runtime 容器监听端口。
- Consul 每 5 秒检查一次带实例 ID 的 `/health`，超时 2 秒，禁止跟随重定向。持续失效 2 分钟后可清理旧注册。
- 控制网络中的 Consul 地址为 `http://consul:8500`。Consul ACL 尚未接入。

### APISIX 路由

- 环境管理服务通过 APISIX Admin API 管理环境级路由。
- 每个环境的路由绑定稳定的 `environmentId` 和 Consul `serviceName`。APISIX upstream 使用 Consul discovery；环境路由不绑定容易变化的容器 IP。
- APISIX 根据服务发现结果选择健康实例，直接代理到 Pi runtime。
- runtime 重建时 service name 不变，管理服务更新实例地址并在新实例通过健康检查后恢复路由。
- 删除环境入口时移除/禁用对应 APISIX 路由；停止 runtime 后 Consul 中不再有健康实例。
- Admin API 密钥只交给环境管理控制链路，不能暴露给 Pi runtime 或请求方。

每个环境的路由为 `/api/environments/{environmentId}/*`，保留完整路径。APISIX 采用传统模式并将配置保存在 etcd 中。管理服务通过网关请求 `/info` 核对环境和实例标识。

资源用量另走只读路由 `GET /api/environments/usage/{environmentId}`。APISIX 将请求转给管理服务在控制网络上单独监听的 3201 端口，管理操作仍只监听容器内的回环地址。管理服务核对当前就绪容器，按需读取 Docker Stats，短时间内共享同一容器的采样。设置页可见时每 5 秒刷新一次。开启硬配额后复用最近一次内核项目配额校验的用量，未开启时省略 `disk` 字段。界面不触发目录遍历，也不保存用量历史。

### 客户端和任务

发布环境由 Caddy 提供 Web 静态文件，并将同源的环境请求转给 APISIX。Desktop 主进程连接同一入口，preload 使用受限 IPC。开发时 Web 由 Vite 代理，Desktop 默认直连本地 APISIX。两端复用 `@omnibuddy/remote`。UI 只使用宿主提供的项目、会话、模型与资源契约。Desktop 在本机模式下独立管理私有 SSH 主机，官方环境不安装 SSH Server。

| 环境路径下的接口 | 用途 |
|---|---|
| `GET info` | 核对环境、进程实例与协议版本 |
| `POST <group>/<method>` | 执行契约白名单中的操作。分组为 `projects`、`conversations`、`models` 和 `resources`。读取使用 JSON 参数数组，第二版协议的写入使用 `{requestId, args}`。成功返回含可选 `result` 的对象 |
| `WebSocket events` | 首帧发送当前实例和运行中任务快照，随后推送心跳、会话事件与列表、设置变化通知 |

服务端用 `AgentRuntime` 和 `PiAgentRunner` 持有任务，同一会话一次只运行一轮。客户端主动取消时发 HTTP 请求。断开 WebSocket 只释放订阅。重连时客户端刷新会话列表和当前历史，服务端将运行中的内容合并到历史末尾。容器进程退出后，已完成的对话可重新加载，尚在执行的任务不会自动续跑。

### 同一环境的双端同步

- 每轮任务有唯一的 `runId`。Agent 给实时事件和运行中快照附上该轮的 `sequence`。客户端读取历史期间暂存收到的事件，按轮次及序号跳过已经包含的内容。已结束的任务不会被旧的流式片段重新打开。
- 服务商配置属于整个环境。单个 Agent 按顺序处理配置写入，校验对应服务商的版本。保存后通过 `models` 事件通知服务商 ID，打开的设置页和对话模型选择器重新读取目录。通知和目录均不包含 API Key 原文。Agent 重启后版本会更新，仍在编辑的客户端需要确认草稿。
- 已选模型和思考强度由 Pi 的 `model_change` 和 `thinking_level_change` 记录。适配器优先读取当前分支的显式选择，避免服务商不可用时由默认模型覆盖原选择。会话级 `models` 事件只刷新打开此会话的选择器。运行中锁定选择，停用或删除模型后需要重新选择才能发起下一轮。
- 每端独立保留当前视图、输入内容、滚动位置和折叠状态。切换官方环境时释放旧环境的订阅和界面状态。

## 9. 健康检查与故障行为

### 断线、写入与中断恢复

- Web 和 Desktop 共同使用 `@omnibuddy/remote`。10 秒内未收到有效首帧，或第二版协议连续 45 秒未收到消息，客户端会重建连接。Agent 每 15 秒发送应用心跳和 WebSocket Ping，下一次检查时释放未响应 Pong 的连接。重连间隔带随机偏移，逐步增加到最多 10 秒。只接受当前连接且环境 ID 匹配的快照。恢复后刷新列表、历史和设置，断线期间不排队发送新任务。
- 读请求和有去重保护的写请求遇到暂时的网络或网关故障时最多自动重试一次。写请求沿用原标识和参数。旧 Agent 未声明第二版协议时，客户端不会自动重试写入。没有请求标识的旧请求不具备去重保证。
- 每个云端环境在自己的 `catalog.sqlite` 中用 `cloud_requests` 记录请求标识、操作和参数的摘要、时间及小型回执。并发相同请求共享执行结果，完成后可重放回执，标识与内容冲突返回 409。进程在记录回执前退出时，结果未明的请求会被拦截。清理在写入时触发，间隔一小时，清理超过 24 小时的记录。已过期的标识和用户主动发起的全新请求不跨次去重。
- 会话内容由 Pi SDK 持久化。云端任务在用户消息前记录 `omnibuddy.run-start`，保留运行标识与请求标识。读取历史时，已有消息但缺少结束标记的任务和未完成工具调用显示为已中断，仍在运行的任务以实时快照为准。重启不会自动重复执行模型请求或工具。尚未写入 Pi 的流式片段无法恢复。
- 容器按 Docker 的 `unless-stopped` 策略重启。管理服务识别重启中的容器和内存不足退出，等待健康检查通过并核实网关指向当前实例。只有符合隔离要求的常规版本升级才会跳过忙碌环境。

### 健康检查

Runtime 建议提供轻量 `GET /health`。检查进程是否已开始监听、所需 session/workspace 目录是否存在且可写、runtime 是否完成初始化；健康检查不应调用模型 API，以免健康探测产生计费请求或受模型服务抖动影响。

| 故障 | 预期行为 |
|---|---|
| Runtime 启动失败 | Consul 不应报告健康；APISIX 不应把流量发给该实例；环境管理服务记录启动失败并可重试 |
| 容器正常停止 | 管理服务摘除 APISIX 环境路由并注销 Consul 实例，保留数据目录 |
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
| 服务发现 | Docker 网络别名作为 APISIX upstream | 管理服务代注册，APISIX 原生 Consul discovery 查找健康实例 |
| Consul | Demo 没有 runtime Consul 注册 | Consul 按实例 ID 检查健康状态 |
| 镜像 | demo 脚本部署时可以构建镜像 | 发布阶段构建，创建环境时复用发布镜像 |

## 11. 实施阶段

1. 云端基础架构。APISIX、etcd、Consul 和 Agent Server 已通过双环境检查。
2. 环境管理。SQLite、Docker 生命周期、路由和内部命令行已接通，验证了停止、启动和同机重建。
3. Agent 业务。已构建本地镜像，接入 Pi SDK、项目和会话、模型和资源配置、任务管理和 WebSocket 事件。用模拟模型验证了真实 Pi 流、跨端取消和同机恢复。
4. 客户端接入。Web 与 Desktop 已接入官方环境，界面和真实模型待人工验收。私有 SSH 主机仅由 Desktop 直连。
   - 4.5.2 单机部署标准化。Compose 管理 Caddy 与 Web，部署脚本使用版本目录，环境管理服务负责逐个升级与回退 Agent。
   - 4.5.3 双端体验。同步会话流、模型配置与思考强度，处理并发发送、跨端停止、重连和编辑冲突。双端界面待人工验收。
   - 4.5.4 稳定性与容错。已统一项目存储和本地开发目录，完成会话存储整理、空会话恢复、断线重连、请求去重、Agent 异常中断处理与环境状态提示。真实网关与双端验收待完成。
5. 用户系统。注册、登录、自动分配容器、环境授权、Consul ACL 和宿主机级网络访问控制。

## 12. 明确决定与未决项

### 已确认

- 每个环境一个活动 Pi runtime；多个环境可以同时在线。
- 环境运行后立即启动 runtime；通过健康检查后才视为可用。
- runtime 镜像在发布阶段构建；创建环境时直接运行该镜像。
- 每环境有独立服务器目录，session 与 workspace 分开挂载到 `/data/omnibuddy/session` 和 `/workspace`。
- 同机删除并重建容器要复用原目录；首期不承诺 A 服务器目录可在 B 服务器直接读取。
- 环境管理服务负责容器管理、Consul 注册与注销、APISIX 路由管理。
- 每个环境 2 vCPU、2 GiB 内存，可选 20 GiB 持久化数据硬配额，环境之间使用独立的 Docker bridge 网络。
- 删除环境入口后先保留数据；保留期限未定。

### 尚未锁定

- 生产环境的 Consul ACL 策略、宿主机服务网络隔离和凭证下发方式。
- 正式镜像发布方式、凭证加密与按环境授权的存储策略。
- 删除入口后数据保留时长与最终清理策略。
- 用户 runtime 的网络访问范围与最终容器安全配置。
