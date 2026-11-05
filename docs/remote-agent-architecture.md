# 自托管 Web Remote Agent 架构调研与方案

## 目标与边界

本文记录 OmniBuddy Web Remote Agent 的讨论结论和建议架构，供后续继续评审。当前已实现一个 Provider-only 连接验证，细节见 [provider-catalog-poc.md](./provider-catalog-poc.md)；本文描述的工作区、Session、事件流、多用户等其余内容仍是后续方案，不代表已经实现。

长期目标是让用户通过 Web 页面连接到自托管服务，在服务器上运行 Pi Agent，并操作服务器上的项目工作区；目标部署模型是每个用户拥有一个独立 Agent 容器。当前方案讨论先以单个固定用户和预先启动的固定 Agent 容器验证 Web Remote 链路。Pi Runtime 在 Agent 容器内运行，浏览器不运行 Pi SDK，也不直接访问 Agent 容器。

```text
Web 浏览器
    │ HTTPS + 实时事件通道
    ▼
OmniBuddy Gateway（公网入口）
    │ 固定的内部服务地址
    ▼
固定用户的 Agent 容器
    ├── Agent 服务 + Pi Runtime
    ├── /workspace/<workspaceId>/
    ├── Pi Session（每工作区可有多个）
    ├── Pi Tools / Extensions / Subagents
    └── 用户级持久卷
```

当前调研阶段只模拟一个固定用户：Agent 容器预先创建并常驻，Gateway 将请求固定转发到该容器。当前不实现用户注册、管理员、动态容器创建、容器回收或多用户路由。无论容器如何运行，用户数据都必须挂载到容器外的持久存储。

## 讨论中已经确认的共识

1. **部署形态是自托管。** 本方案不依赖 OmniBuddy 托管的云端 Agent 服务。
2. **每个用户一个 Agent 容器。** Pi 在对应用户的容器内运行，不在浏览器或公网 Gateway 进程中运行。
3. **一个用户容器可有多个工作区；一个工作区可有多个 Pi Session。** Session 绑定工作区，Pi 使用该工作区作为会话 cwd。
4. **工作区只允许建在固定根目录下。** 例如容器内 `/workspace/<workspaceId>`。Web 只提交由服务端管理的 workspace ID，不提交任意路径或 cwd。
5. **Pi 的运行时能力属于 Pi。** Tool、Extension、Subagent 的定义、SDK 类型和执行由 Pi 及其扩展负责；OmniBuddy 不复制 Pi 的契约。
6. **OmniBuddy 只定义应用与传输边界。** 这包括用户/工作区/会话归属、Gateway 如何寻址 Agent 容器、Web 发起的操作，以及连接、错误和事件流的传输方式。
7. **Pi 事件需要完整透传。** 传输适配层不得因 UI 暂时不支持显示而丢弃事件；应保留事件类型、内容和顺序。UI 可以逐步支持展示。
8. **第一版可以不开放用户动态选择能力，但接口要预留。** 请求模型应能容纳能力选择/配置引用；第一版可以使用服务端默认配置。客户端不能传任意扩展代码、服务器路径或可绕过策略的工具定义。
9. **Gateway 不负责保存会话历史或完整事件日志。** Agent 容器内的 Pi Session 存储拥有会话数据；Gateway 负责认证、路由、权限边界和实时转发。
10. **当前只有一个固定 Agent 容器。** 容器预先创建并常驻，Gateway 使用固定的内部服务地址转发请求。
11. **当前不实现 Agent Manager。** 不实现用户注册、动态容器创建、容器回收、用户到容器的运行时注册表或管理员控制面。
12. **未来可能支持动态容器和 Kubernetes。** 只有在需要“每用户一个容器”动态 provisioning 时，才增加 Agent Manager 或等价的 provider 组件。
13. **Pi Session 使用正式持久化机制。** Agent 容器重启后恢复已完成或可恢复的 Session；重启时正在执行且无法恢复的任务标记为“已中断”，不伪装成仍在运行，也不自动重复可能已经执行过的工具。
14. **模型凭据由部署配置提供。** 固定用户版本由部署者在服务端配置模型凭据，Agent 使用该凭据；浏览器不接触密钥，第一版不实现用户自行填写、保存或轮换模型凭据。
15. **第一版工作区从空目录开始。** 先支持在固定 Agent 容器的 `/workspace/` 下创建空工作区；文件上传、压缩包导入和 Git clone 后续再设计。
16. **固定开发身份使用 Gateway Token。** Gateway 校验部署时配置的固定开发 Token，并将合法请求映射到唯一模拟用户；当前不实现管理员、注册或正式多用户账号体系。
17. **开发阶段固定使用 `dev123`。** 该值只用于本地/开发环境验证 Web 到 Gateway 的链路，不是真正的访问安全边界，也不能作为生产默认值；正式部署必须通过外部配置注入随机 Secret 或使用正式身份认证。
18. **同一工作区允许多个 Session 同时运行。** 第一版不对同一 workspace 做全局写锁或排队，文件覆盖、Git 状态竞争和构建产物冲突由用户自行避免；服务端仍须保证单个 Session 内部状态与事件顺序正确。
19. **第一版不做断线期间的逐事件回放。** 浏览器重连后重新加载 Session 历史和当前状态，只接收重连之后的新事件；Gateway 不保存带序号的完整事件日志，也不承诺补发断线期间的每条流式事件。
20. **第一版实时通道使用 SSE。** 浏览器通过普通 HTTP 发送 prompt、abort 等操作，Gateway 通过 SSE 推送 Pi 事件；WebSocket 作为未来需要双向交互时的扩展选项，不纳入第一版。
21. **第一版 Gateway 与 Agent 不做内部认证。** 当前按单用户自托管和私有容器网络处理；Agent 端口只允许 Gateway 在内部网络访问，不发布为公网端口。浏览器开发 Token `dev123` 只由 Gateway 校验，不传给 Agent。
22. **第一版不提供工作区删除。** 只支持创建、列出和进入工作区；软删除、永久删除、数据清理和关联 Session 处理后续单独设计。
23. **浏览器断线不取消正在运行的 Agent turn。** Agent 在容器中继续运行；只有显式 abort 才取消。容器重启时无法恢复的运行任务仍标记为“已中断”。
24. **命令与事件流分离。** `POST` 启动 Agent turn 并返回 `runId`；浏览器通过独立的 `GET` SSE 端点订阅该 Session/turn 的事件。SSE 连接不是任务本身。
25. **prompt 请求具有幂等性。** 每次 prompt 携带客户端生成的 `requestId`；同一个 Session 收到重复 `requestId` 时返回原 `runId`，不重复执行。Agent 持久化必要的 requestId/runId/状态元数据，不因此保存完整流式事件日志。
26. **同一 Pi Session 同时只允许一个 active turn。** 不同 Session 可以并行运行；同一 Session 对不同 requestId 的并发 turn 请求在已有 turn 运行时拒绝，不排队、不覆盖。
27. **本节是早期讨论结论。** 随后已实现仅查询 Pi 内置 Provider ID 的最小连接验证；完整 Agent 会话、工作区和事件流功能仍未实现。

### 当前阶段：固定 Agent 容器

当前不需要专门的容器生命周期服务。部署者使用 Docker Compose 或等价的固定部署方式启动 Gateway 和一个 Agent 容器，并为 Gateway 配置该 Agent 的内部 DNS 名称和端口。第一版不做 Gateway-Agent 内部认证，因此 Agent 端口必须只在私有容器网络中可达，不发布为公网端口。Gateway 只允许连接这个预先配置的目标，不接受浏览器传入容器名、IP、端口、镜像、挂载或启动命令。

因此，当前部署中没有 Docker socket，也没有组件需要调用 Docker Engine API。Agent 容器是否由 rootful Docker、rootless Docker 或 Kubernetes 启动，是部署层选择，不改变 Web 到 Agent 的应用协议。

未来如果恢复“每个用户动态创建一个容器”的目标，再增加私有的 **Agent Manager**。它负责按逻辑用户 ID 查找或创建容器、挂载用户卷、加入内部网络、检查健康状态、处理并发首次创建和删除策略。它不执行 Pi 工具、不持有 Pi Session，也不保存 transcript；Gateway 仍只调用窄化的内部生命周期接口。届时 Docker Engine API/SDK 和 Kubernetes API 的细节应留在各自 provider adapter 中。

## 服务职责

### OmniBuddy Gateway

Gateway 是唯一对浏览器开放的应用入口，建议负责：

- 当前把固定开发身份映射到配置中的固定 Agent 容器；未来启用多用户时，再将已认证身份映射到所属 Agent。
- 固定开发阶段由 Gateway 校验开发 Token `dev123`；它只用于开发链路验证和模拟身份映射，不构成真正的访问安全边界，也不向 Agent 或 Pi 透传。正式部署不得复用该固定值，应通过外部配置注入随机 Secret 或使用正式身份认证。
- 验证请求只能访问该用户拥有的工作区和 Session；单用户阶段也必须校验 workspace/session 归属，避免任意 ID 越权。
- 将 workspace、session 和 action 请求路由到所属 Agent 容器；当前路由目标固定。
- 转发 Pi 的完整实时事件流，处理连接建立、断开和重新连接。
- 对 Agent 容器实行内部网络访问；Agent API 不公开到公网。
- 在响应式请求/事件流中做大小、超时、频率等边界检查。
- 未来若使用 WebSocket URL 连接，采用短时连接凭证，不把长期访问令牌放进 URL。

Gateway 不负责：

- 创建或持有 Pi AgentSession。
- 执行工具、扩展、shell 或 subagent。
- 保存 Pi transcript、消息正文或完整事件日志。
- 决定 Pi SDK 的内部事件与工具定义。

如果采用外部 OIDC 提供商，身份提供商是自托管部署的外部依赖，不是 OmniBuddy 必须自建的应用服务。如果产品第一版必须支持账号密码，则需另行选定并部署身份方案。

### 用户 Agent 容器

每位用户的容器运行一个 OmniBuddy Agent 服务，并在容器内集成 Pi SDK 或 Pi runtime。服务端负责：

- 启动、恢复、列出、取消和关闭 Pi Session。
- 持久化 Pi Session 数据，使完成后的会话能在容器重启后恢复。
- 管理当前用户的多个工作区与 Session 元数据。
- 将受控 workspace ID 映射到固定根目录下的实际目录。
- 为 Pi Session 设置工作区 cwd。
- 加载服务端批准的 Pi Tools、Extensions、Subagents 与默认策略。
- 将 Pi SDK 发出的完整事件交给 Gateway 转发。
- 在容器重启后检查旧 Session 状态：可恢复的恢复；无法恢复的运行任务标记为中断，不伪装成仍在运行。

每用户一个容器提供了用户之间的容器边界，但不能自动解决同一用户不同工作区之间的系统级隔离。若 Agent 有 shell 能力，通常同一用户容器中的 shell 进程可能访问该用户容器内的其他工作区。若未来要求一个用户的不同工作区彼此互不信任，需要在容器内进一步使用 OS 权限、挂载隔离或每工作区独立执行环境；固定目录规则本身不是完整的安全沙箱。

### Agent Manager 与 Agent Registry（后续动态 provisioning 时）

Agent Manager 不是 Pi Runtime，也不是当前第一版的必需服务。它只在需要动态 provisioning 时作为仅内网可访问的控制面引入。Docker Engine API/SDK 和未来 Kubernetes API 的差异封装在 provider adapter 中。届时它负责：

- 以认证后的用户 ID 查找该用户唯一的 Agent 容器和持久卷。
- 首次使用时按固定镜像和资源模板创建用户 Agent；容器创建后保持常驻，不接受来自浏览器的镜像、挂载、网络或启动参数。
- 以幂等操作确保一个 user ID 只有一个 Agent 实例。并发首次请求必须通过唯一约束/锁和创建后复核避免重复容器。
- Agent Manager 重启后根据注册表与 provider 资源标签/metadata 对账，修复过期记录或找回已存在容器，而不是盲目创建新实例。
- 删除容器与删除用户数据卷是不同操作；删除用户数据必须是明确、可审计的独立操作。
- 将 Agent 服务只放在内部网络中，并向 Gateway 提供可重新解析的内部目标。
- 维护路由所需元数据和状态，不保存会话内容。

#### Provider-neutral provisioning 接口建议

应用层只表达用户 Agent 的生命周期意图，不表达 Docker container、Kubernetes Pod 或 Deployment：

```text
ensureAgent(userId) -> AgentTarget
resolveAgent(userId) -> AgentTarget | NotFound
inspectAgent(userId) -> AgentHealth
deleteAgent(userId, { preserveData })
```

`AgentTarget` 是 Agent Manager/Gateway 内部使用的服务目标，不进入 Web 响应或共享 UI 契约。注册表保存稳定的逻辑 Agent ID、user ID、数据卷/存储引用、provider 类型、provider resource reference、镜像版本和状态；运行时端点由 provider adapter 查找。Docker container ID、Kubernetes Pod name/IP 是可变的 provider 细节，不应成为跨层的用户会话 ID。

Docker adapter 使用维护中的 TypeScript Docker Engine SDK/API client 创建固定规格的容器；不执行字符串拼接的 `docker run` 命令。Kubernetes adapter 将来把同一用户 Agent 生命周期映射到 Deployment/Stateful workload、Service 和 PVC。共享接口只覆盖动态 provisioning 真正需要的 ensure、route、health、delete 行为，不抽象 Kubernetes 的全部资源模型，也不预先实现未使用的 pause/resume 能力。

### Rootless Docker 的定位

Rootless Docker 是 Docker Engine 的宿主机安全配置：Docker daemon 和它启动的容器由普通宿主机用户运行，容器内的 root 通常映射为宿主机上的非特权 UID。这样可以降低 Docker daemon 或容器被攻破后直接取得宿主机 root 权限的风险。

Rootless Docker 不是 Agent Manager，也不是应用层的租户隔离方案。它不会负责用户路由、工作区权限、Pi Session 或容器生命周期；它也不能保证同一容器内的多个工作区彼此隔离。它还可能带来端口、网络、存储、设备和 cgroup 能力上的部署限制，因此应根据自托管环境验证后再选择。

当前固定单用户版本不依赖 Rootless Docker。若未来引入 Agent Manager，且它需要访问 Docker Engine API，Rootless Docker 可以作为降低宿主机风险的一项部署加固措施，但仍必须限制 Agent Manager 可创建的容器规格，不能把 Docker socket 暴露给 Gateway 或浏览器。

## 工作区、会话与文件布局

建议的逻辑关系：

```text
User
  ├── Workspace A
  │     ├── Session 1
  │     └── Session 2
  └── Workspace B
        └── Session 3
```

建议的容器内布局：

```text
/workspace/
  ├── ws_<opaque-id>/          # 用户项目文件
  └── ws_<opaque-id>/

/var/lib/omnibuddy/
  ├── metadata.sqlite         # workspace/session 索引及状态
  ├── sessions/               # Pi SDK 持久 Session 文件（若 SDK 使用文件存储）
  └── logs/                   # 受控、脱敏的服务诊断日志

/opt/omnibuddy/extensions/    # 镜像内或部署配置提供的扩展，不放在用户 workspace
```

workspace ID 应由服务端生成，不由路径推导。Agent 服务在创建/恢复会话时按 ID 查元数据并解析实际目录；外部 API 不接受绝对 cwd。目录解析要阻止路径穿越与符号链接越界。工作区删除需要明确是软删除还是永久删除，并应避免一个仍有运行 Session 的工作区被意外移除。第一版只创建空工作区，不处理上传、压缩包解压或 Git clone；这些导入方式需要另行设计大小限制、路径穿越、覆盖、凭据和网络访问策略。

同一工作区可以有多个 Session，且第一版允许多个 Session 同时运行。多个 Session 同时写同一目录可能造成文件覆盖、构建产物竞争或 Git 状态互相影响；这些冲突由用户自行避免，服务端不对同一 workspace 做全局写锁或排队。Agent 服务仍需保证每个 Session 自己的状态转换、请求幂等边界和事件顺序正确，不能只依靠 UI 禁用按钮来维持单个 Session 的状态一致性。

## 持久化：保存什么、由谁拥有

持久化的必要性来自用户重启或升级容器后需要保留项目和已完成会话，不意味着 Gateway 必须保存聊天记录。第一版必须使用目标 Pi SDK 正式支持的 Session 持久化/恢复机制；单纯保存 JSONL transcript 只能解决历史查看，不能自动证明 AgentSession 可以无损恢复。

| 数据 | 建议存储位置 | 用途 | 第一版要求 |
|---|---|---|---|
| Workspace 项目文件 | 用户级持久卷挂载到 `/workspace` | Agent 实际读写的代码与文件 | 必须持久化 |
| Pi Session 文件/Transcript | 用户级持久卷中的独立会话目录 | 由 Pi 恢复对话上下文、继续既有 Session | 必须持久化；使用 Pi SDK 正式支持的持久 Session 机制 |
| OmniBuddy 元数据 | 用户容器内 SQLite 或同等轻量存储 | workspace ID、显示名、目录映射、创建时间；session ID、workspace 归属、Pi Session 文件定位、状态、更新时间；必要的 requestId/runId/运行状态幂等记录 | 需要持久化 |
| 实时 Pi 事件副本 | 默认不另存 | Gateway 可实时透传；重连后以 Pi Session 历史和状态为准 | 第一版不需要单独事件库或断线事件回放 |
| 运行中进程/Socket/锁 | 容器内存与临时运行态 | 活跃任务、连接和互斥控制 | 不作为重启后可恢复状态；重启时重建或标记中断 |
| 长期凭据/用户密钥 | 服务端密钥配置或等价的受控 Secret | 模型访问和其他授权 | 固定用户版本由部署者配置；不放在 transcript、普通事件或项目文件中，也不发送给浏览器 |
| 诊断日志 | 容器日志或受限日志卷 | 排错 | 不记录 prompt 正文、密钥或未脱敏的工具数据 |

注意：`pi-sidecar` 是有价值的 Pi 运行时参考，但其当前实现中用户 Session 使用 `SessionManager.inMemory()`，运行时的 `SessionStore` 也持有内存中的会话对象；可选 transcript 记录是用于离线分析的 JSONL，不等同于能够完整恢复 AgentSession 的持久会话机制。因此不能直接把“接入 pi-sidecar”视为已经满足 Session 持久化。实现前需核实所采用 Pi SDK 版本提供的 session manager 持久化/恢复接口，或在 Agent 服务中实现受支持的持久化方案。若 Pi 本身无法从文件恢复 AgentSession，则不能把 transcript 重建冒充为正式恢复；第一版应明确能力降级，或先阻止宣称支持重启恢复。

建议 Gateway 不持有第二份历史库，避免双写、来源不一致、保留策略重复和敏感对话扩散。若未来产品明确需要跨设备事件回放、统一搜索或审计，再设计由谁拥有事件存储、保存哪些字段、保留多久和怎样脱敏；这属于显式新增能力。

## Pi 能力控制与完整事件流

### Tool、Extension 与 Subagent

- Pi SDK 决定能力的运行时接口；OmniBuddy 不定义一份重复的 Pi Tool/Extension/Subagent 协议。
- Agent 服务加载镜像内或部署配置提供的、版本固定的扩展与工具。
- 第一版可以使用服务端固定默认配置，不需要 UI 提供动态能力开关。
- OmniBuddy 的应用请求模型预留 `capabilityProfileId` 或等价的注册表 ID，以后可由 UI 选择**已登记**的能力 profile。
- 服务端负责把 profile 映射到 Pi 的工具、扩展和 subagent 配置，并验证权限；请求不得直接携带任意代码、文件路径或 shell 权限。
- subagent 通过 Pi 已有机制创建。OmniBuddy 可在外层传递任务取消、父 Session 标识和运行状态；无需重定义 subagent 本身。

预留接口不是要求第一版立即提供任意插件市场或在线安装能力。任意扩展是服务器端代码执行能力，需要单独的供应链校验、权限、隔离与升级策略，超出第一版范围。

### Pi 事件

完整透传要求适配器不要通过“只保留 UI 当前需要的事件”来裁剪。设计时应：

- 使用与目标 Pi SDK 版本相匹配的事件类型。
- 共享 contracts 只定义传输外壳（例如所属 session、传输序号/SDK 版本和原始 Pi payload），不重新枚举或改写 Pi 的每一种事件；Agent 适配器使用 Pi SDK 自身类型，Web 端可先将原始 payload 作为不透明数据接收。
- 对 Pi SDK 的事件联合类型完整处理；未知未来事件也保留其 type 和 payload，而不是静默丢弃。
- 保持单个 Session 内事件顺序。
- 清晰区分 Pi 事件与 OmniBuddy 传输控制消息（连接、心跳、错误等）。第一版没有事件重放游标。
- 对事件编码保持可往返，明确 SDK 对象中可能存在的非 JSON 数据如何序列化/反序列化，尤其是图像、二进制附件、错误对象和扩展自定义 payload。
- 不把凭据或环境变量混入会话 transcript 或事件日志；对诊断输出做脱敏。

“完整透传”指不有意丢弃 Pi 事件，不保证任意 SDK 内存对象可直接 JSON 化。具体 wire encoding 必须在核对 Pi SDK 类型后设计。第一版不跨断线恢复实时增量；重连后重新加载 Pi 持久 Session 的历史和当前状态，然后只推送重连后的新事件，并显示任务是运行中、已完成还是因进程重启中断。

## Web 到远程 Agent 的连接方式

建议公开 API 仅提供用户级资源，不暴露容器地址和物理路径。逻辑接口可包括：

```text
GET    /api/me
GET    /api/capabilities
GET    /api/workspaces
POST   /api/workspaces
GET    /api/workspaces/{workspaceId}
GET    /api/workspaces/{workspaceId}/sessions
POST   /api/workspaces/{workspaceId}/sessions
GET    /api/sessions/{sessionId}
POST   /api/sessions/{sessionId}/turns             # body: requestId, prompt
GET    /api/sessions/{sessionId}/runs/{runId}
POST   /api/sessions/{sessionId}/runs/{runId}/abort
GET    /api/sessions/{sessionId}/runs/{runId}/events  # SSE
```

这只是资源职责示意，不是已经冻结的 API 契约。创建 Session 的请求可预留能力 profile 字段，但默认省略时使用服务端默认配置。请求不能指定用户容器名、任意 cwd、扩展路径或任意扩展代码。

实时通道可选择 SSE 或 WebSocket：

- SSE 对“服务端连续推事件、客户端通过 HTTP 发送 prompt/abort”较简单，适合首版聊天事件流。
- WebSocket 适合双向的工具审批、交互式扩展 UI 等需求，但需设计心跳、重连、认证和连接背压。
- 两种方式都必须转发完整 Pi 事件流；区别是传输能力，不是事件裁剪。
- 若选择 SSE，需明确浏览器原生 EventSource 的认证限制；通常同源 HttpOnly Cookie 或 fetch streaming 更适合带认证的应用。
- 第一版不做完整事件持久化与序号回放；重连后重新获取 Session 历史和状态，并识别容器重启导致的中断任务。
- SSE 客户端断开只结束该客户端的订阅，不取消 Agent turn；用户显式调用 abort 才取消任务。
- 推荐的应用边界是：`POST /api/sessions/{sessionId}/turns` 返回 `runId`，`GET /api/sessions/{sessionId}/runs/{runId}/events` 建立 SSE；具体 URL 仍需在实现前冻结。
- Prompt POST 携带客户端生成的 `requestId`。Agent 侧对同一 Session 的重复 requestId 返回已登记的 runId，且持久化最小 run 元数据，以便容器重启后查询原任务结果/中断状态而不重新执行。
- 同一 Pi Session 同时只有一个 active turn。收到该 Session 不同 requestId 的新 turn 时，如果已有 turn 正在运行，应返回明确冲突状态；不并行操作同一 AgentSession，也不建立任务队列。

当前方案固定使用 SSE：浏览器通过普通 HTTP 提交 prompt、abort 等命令，Gateway 将 Agent 的事件流转换为 SSE 推送给浏览器。第一版不提供 WebSocket 兼容层；未来只有在需要双向工具审批、交互式扩展 UI 或其他持续双向控制时，才重新评估 WebSocket。

## 部署组件与持久卷

### 最小逻辑服务

1. **Gateway**：公网 HTTPS 入口，承载 API、认证集成和流量转发；不持有 Docker 管理权限。
2. **固定 Agent Container**：预先启动的远程 Agent 服务，承载 OmniBuddy Agent 服务、Pi Runtime、工作区和 Session 存储。Gateway 通过配置的内部 DNS 名称和端口访问它。
3. **固定开发身份配置**：第一版由 Gateway 校验固定开发 Token（开发环境为 `dev123`），不需要独立 Identity Provider。正式多用户阶段再接入 OIDC 或本地账号方案。

因此，当前固定单用户版本的最小部署逻辑上只有 Gateway 和一个 Agent Container；HTTPS 反向代理可以与 Gateway 合并或作为部署层组件加入。当前不需要单独部署 Agent Manager、PostgreSQL 或消息队列。用户 workspace、Pi Session 与用户元数据放在 Agent Container 的持久卷中。

如果将来改为每个用户动态创建容器，再把 Agent Manager / Agent Registry 加入部署。它不是 Pi Runtime，而是容器控制面；它负责容器的创建、查找、健康检查、停止/删除以及用户到容器的映射。

### 持久卷边界

```text
Gateway 容器
  - 不保存用户 transcript 或 workspace 文件
  - 可保存必要的部署配置与身份提供方元数据
  - 不挂载 Docker socket、不持有容器管理权限

当前固定版本不部署 Agent Manager
  - 不保存用户到容器的动态 Registry
  - 不访问 Docker Engine API
  - 不挂载 Docker socket

未来动态 provisioning 版本的 Agent Manager
  - 保存用户到逻辑 Agent/存储引用的 Registry 元数据
  - 通过 Docker Engine API 或 Kubernetes API 管理用户容器/工作负载
  - 独立、仅内网访问；与 Gateway 隔离高权限控制面

用户 A 持久卷
  - workspace/
  - sessions/
  - metadata.sqlite

用户 B 持久卷
  - 独立 workspace/
  - 独立 sessions/
  - 独立 metadata.sqlite
```

容器更新应通过挂载卷继续使用原数据。需要定义备份/恢复策略，至少覆盖工作区文件、Pi Session 文件和元数据。单用户卷损坏时只影响该用户。容器镜像升级时需考虑 Pi SDK Session 格式的兼容性；备份和迁移策略必须在稳定版本发布前明确。

## 参考项目可复用的经验与限制

### `pi-config-main` / `pi-sidecar`

可参考 Pi Runtime 初始化、模型/Provider 查询、创建/中止 Session、custom tools、subagent extension、agent directory 的配置边界，以及参数校验和敏感值脱敏。它默认按 localhost 服务使用；浏览器不应直接连接公开的 sidecar。其当前内存 Session 管理也意味着必须单独解决跨进程重启恢复。

### `pipod-main`

可参考控制面与 Agent 客户端分离、客户端只访问 Gateway、短时一次性 WebSocket ticket、明确的连接关闭原因、重连和带序号事件回放等模式。OmniBuddy 不需要照搬 PiPod 的 Pod 编排、多主机 sandbox fleet、组织/计费或运营控制面。用户容器已有本地工作区，不需要把项目抽象成外部 Pod 平台。

## 推荐的实现顺序

1. **核实 Pi SDK 持久会话能力。** 已确认产品行为要求正式持久化恢复；实现前仍需验证目标 SDK 的 session manager/API、存储格式和升级兼容性，不应先假设 sidecar 可直接恢复。
2. **完善 OmniBuddy Agent 应用边界。** 在唯一 contracts 包中定义 UI 要使用的 Agent 操作与类型，不复制 Pi SDK 内部类型；Pi 事件映射采用完整且可扩展的 envelope。
3. **实现固定用户的 Agent 容器服务。** 先支持工作区管理、多 Session、Pi Runtime 生命周期、Pi transcript/session 持久化和完整事件推送。
4. **实现 Gateway 到固定目标的转发。** 先使用配置中的固定内部 Agent 地址，不引入用户到容器的动态路由或 Docker API；Gateway 不保存对话历史。
5. **接 Web UI。** 通过 remote adapter 调用统一 Agent 接口；增加工作区列表/创建、Session 列表/新建、流式消息、中止、历史恢复和运行状态显示。
6. **预留能力 profile。** 第一版服务端固定 profile；确认注册表 ID 的传递和校验边界，后续再做 Web 动态选择。
7. **后续再加动态 provisioning 与隔离。** 若需要多用户容器、Kubernetes、开放 shell、不可信扩展、不同 workspace 间硬隔离或跨断线 event replay，再分别引入 Agent Manager、provider adapter、更强的 OS/容器隔离、运行时限制和事件日志设计。

## 尚未决定的问题

以下事项还没有讨论定案，不应在实现时默默假设：

- **正式身份认证（后续）：** 固定开发 Token 已确认用于第一版（开发环境为 `dev123`）；正式多用户阶段再选择外部 OIDC 或 OmniBuddy 本地账号方案。
- **动态 provisioning 安全边界（后续）：** 未来是否引入 Agent Manager，以及它连接 rootless Docker Engine 还是其他 provider？这影响自托管安装要求与宿主机风险；当前固定容器版本不涉及此问题。
- **多用户与威胁模型（后续）：** 当前按固定单用户模拟；若开放给多个互不信任用户，需重新评估 shell 和 workspace 的隔离级别。
- **Pi Session 恢复实现细节：** 已确认采用 Pi 正式持久化机制；仍需核实目标 SDK 的恢复 API、存储格式和升级兼容策略。若目标 SDK 不支持正式恢复，产品不能把 transcript 重建称为正式 Session 恢复。
- **模型凭据实现细节：** 已确认固定用户版本由部署者在服务端配置；仍需选择具体 Secret 注入方式、轮换方式和多用户版本的凭据归属。
- **工作区导入：** 已确认第一版只创建空工作区；上传、压缩包导入、Git clone 和其他导入方式后续单独设计。
- **工作区删除：** 已确认第一版不提供删除；软删除、永久删除、数据清理和关联 Session 处理后续单独设计。
- **Session 并发：** 已确认同一工作区允许多个 Session 同时运行，文件冲突由用户自行避免；服务端不提供 workspace 级全局排队或写锁。同一个 Pi Session 同时只允许一个 active turn，后续不同 requestId 的请求不排队。
- **事件恢复级别：** 已确认第一版只重新加载 Session 历史和状态，不补发断线期间的每条流式/工具事件；未来若需要精确回放，再增加事件日志或 Pi 可恢复的事件游标。
- **扩展与能力 profile：** 默认扩展集、服务端扩展部署流程、profile 版本化和切换 Session 的规则。
- **外部数据库需求：** 单用户卷内 SQLite 是否满足备份/并发需求，何时需要 PostgreSQL？

在这些问题中，优先应确认 **Pi SDK 正式 Session 恢复 API、固定开发 Token 在开发 Web 客户端中的传递方式，以及模型/扩展默认配置**。正式身份认证、Agent Manager、容器运行时安全加固和不互信多用户隔离属于后续阶段再确认的问题。
