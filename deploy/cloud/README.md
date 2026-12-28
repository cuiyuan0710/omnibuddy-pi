# OmniBuddy 官方云端环境

这套单机配置用 APISIX 和 etcd 管理路由，用 Consul 发现健康的 Agent 实例。环境管理服务通过 Docker Engine 创建每个环境的容器。官方 Agent 镜像不含 SSH。Desktop 的本地和私有 SSH 工作流保持独立。

Web 静态文件由 Caddy 提供。Web 和 Desktop 可以共用同一个入口，Caddy 将 `/api/environments/*` 的 HTTP 和 WebSocket 请求按原路径交给 APISIX。APISIX 只在服务器回环地址发布端口。

**目前没有登录和环境授权。** 在公网开放 Web 也会开放环境接口，知道环境 ID 的人可以执行任务、读取会话或修改配置。HTTP 会明文传输请求，包括模型密钥。请将访问来源限制在可信网络，使用实际凭证前配置 HTTPS。Origin 校验不能替代授权。

### 资源和网络边界

| 每个官方环境 | 限制 |
|---|---|
| CPU | 最多 2 vCPU，共享宿主机调度 |
| 内存 | 2 GiB，无额外 swap。`/tmp` 最多使用 256 MiB 内存 |
| 持久数据 | `session` 和 `workspace` 默认不设磁盘配额。可选 20 GiB 硬配额覆盖这两个目录，包括项目、日常会话、JSONL、模型配置、用户 Skills 和 MCP。容器根文件系统只读 |
| 网络 | 独立 Docker bridge，只有该环境 Agent、环境管理服务、APISIX 和 Consul 接入。Agent 端口不发布到宿主机 |

Web 和桌面端在「设置 → 远程主机 → 官方云端环境」显示当前容器的资源用量。页面可见并已连接时每 5 秒刷新 CPU 和内存，CPU 百分比以分配的 2 核为基准。关闭设置、切换到其他设置或窗口进入后台后停止刷新。未开启硬配额时不显示磁盘，也不扫描用户目录。启用硬配额后显示两个持久化目录的合计用量和 20 GiB 上限，数据来自约每 30 秒一次的内核配额校验。

APISIX、Consul 和管理服务可向 Agent 发起请求，Agent 可以回复。Agent 不能主动连接其他环境、内网控制面、桥接网关、链路本地地址或常用云元数据地址。保留回环、Docker DNS 和公网 IPv4 出站，公网模型 API 可用。仅通过内网地址提供的模型、MCP 或其他服务将无法访问。关闭外部 IPv6。当前 `WEB_ORIGIN` 使用公网 IPv4 时，Agent 也不能直连该 IP。使用域名、其他公网入口或代理时仍需独立的访问控制。

**替换会中断当前任务。** 管理服务启动后会直接重建需要运行且不符合隔离要求的容器，不等待旧 Agent 就绪或空闲。停止的环境在下次启动时检查并替换。保留环境 ID、管理数据库和两个挂载目录，已落盘的文件继续使用。替换时清除旧镜像的回滚记录。请先备份用户数据。

### 第 4.5.5 阶段可选磁盘硬配额

默认安装和升级无需配置文件系统项目配额。管理服务不扫描用户目录、不额外申请 `SYS_ADMIN` 权限，发起对话时也不检查磁盘用量。用户数据按实际占用共享磁盘空间，部署方负责监控宿主机剩余容量。

| 操作 | 普通部署 | 首次启用 20 GiB 硬配额 |
|---|---|---|
| 安装 | `sudo bash deploy.sh install` | `sudo bash deploy.sh install --disk-quota` |
| 升级 | `sudo bash deploy.sh upgrade` | `sudo bash deploy.sh upgrade --disk-quota` |

`--disk-quota` 仅在部署成功后生效。后续升级和版本回滚沿用已启用的策略，省略参数不会撤销已有内核配额。旧配置文件中遗留的配额选项和失败的预检不会触发启用。CPU、内存和网络隔离始终生效。**首次启用时会替换运行中的 Agent，请先结束任务并备份持久数据。**

### 仅启用硬配额时准备文件系统

硬配额要求 Linux 5.14 或更高版本和支持资源限制的 Docker Engine。先创建数据目录并检查承载它的文件系统。选择硬配额后，部署脚本在切换服务前检查挂载，并用新镜像验证内核项目配额。检查失败会停止部署。脚本不会格式化磁盘或改动挂载配置。

```bash
sudo mkdir -p /data/omnibuddy/environments
uname -r
sudo findmnt --target /data/omnibuddy/environments --output TARGET,FSTYPE,OPTIONS
```

推荐把环境数据放在启用了 `pquota` 的 XFS 文件系统上。需要在该文件系统的挂载配置中加入项目配额选项，并按服务器维护流程重新挂载。ext4 也可使用项目配额，但需确认文件系统已启用 project 特性，并使用 `prjquota` 挂载。若当前数据盘没有这些能力，请先安排备份和文件系统维护，再修改挂载配置。不要在尚未确认分区和挂载点时直接运行格式化或磁盘维护命令。

项目 ID 从 1000001 开始，数据库记录每个环境的分配结果。请为该部署保留对应的 ID 范围。首次设置时会在 Agent 停止后递归标记该环境的文件和目录。已用量超过 20 GiB、项目 ID 冲突或配额未生效时，环境无法启动，需先处理报错。运行中达到上限后，内核会拒绝增加占用的写入。重建复用同一个 ID，删除环境保留数据和 ID。配额不会为环境提前预留磁盘空间。

管理容器持有 Docker Socket。仅在开启硬配额时额外授予 `CAP_SYS_ADMIN`，通过 `quotactl_fd` 管理挂载目录的项目配额。Agent 启动脚本先在自己的网络命名空间安装 nftables 规则，再清空 Linux 能力并切换到 UID/GID 1000。业务进程没有 Docker Socket，无法修改项目编号或继承标志。每个环境会占用一个 Docker 私有子网，请按环境数量规划 Docker 地址池，避免与宿主机现有网络冲突。

## 第 4.5.2 阶段单机部署

在开发机准备 Node.js 24、Bun 和 tar。在 Ubuntu 服务器准备 Docker Engine、Docker Compose v2、Bash、OpenSSL 和 flock。发布包包含 Web 成品、容器构建文件和部署脚本。服务器首次构建需要能下载基础镜像和依赖，开发机无需运行 Docker。下文中的 `203.0.113.10`、用户名和文件名请替换为实际值。

### 在 Windows 打包并上传

在项目根目录执行。已装依赖可跳过 `bun install`。新服务器先创建 `~/omnibuddy` 目录。

```powershell
bun install
bun run cloud:pack
$package = Get-ChildItem .\out\cloud\omnibuddy-cloud-*.tar.gz | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Get-FileHash -Algorithm SHA256 $package.FullName
scp $package.FullName ubuntu@203.0.113.10:~/omnibuddy/
```

文件名中的版本由应用版本和发布内容的摘要组成。打包会自动构建 Web，排除服务器 `.env`、运行数据和本地依赖目录。服务器使用 `releases/<版本>/` 存放每次发布的代码、Compose 和 Web 文件。保留当前和上一版目录与镜像。

### 在已有服务器上替换

先备份数据，再在原部署根目录解压。已有服务的入口保持不变时可跳过 `init`。不要删除 Docker 卷。

```bash
cd ~/omnibuddy
tar -xzf ./omnibuddy-cloud-实际版本.tar.gz
sudo bash deploy.sh init http://203.0.113.10:5173
sudo bash deploy.sh upgrade
sudo bash deploy.sh status
sudo bash deploy.sh env limits
```

`init` 备份当前配置并设置入口。`upgrade` 继续使用 `omnibuddy-cloud` 项目及其数据库和卷。后续统一在部署根目录执行 `sudo bash deploy.sh`。`env limits` 查看所有环境，也可以在末尾附加单个环境 ID。正常运行时应看到 `cpu: 2`、`memoryGiB: 2`、`swapGiB: 0`、`readOnlyRoot: true` 和独立网络。默认 `status` 显示 `Disk quota: disabled`，`env limits` 显示 `disk: 'disabled'`。已启用硬配额时，`status` 显示 `Disk quota: required`，`env limits` 显示项目 ID、实际用量和 `limit=21474836480`，单位为字节。

### 全新安装

```bash
cd ~/omnibuddy
tar -xzf ./omnibuddy-cloud-实际版本.tar.gz
sudo bash deploy.sh init http://203.0.113.10:5173
sudo bash deploy.sh install
sudo bash deploy.sh env create dev-user "默认云端环境"
sudo bash deploy.sh status
```

新建环境时的 `dev-user` 是运维指定的用户标识。保存输出的 `env-` 开头的环境 ID。访问配置的 Web 地址，在“设置 → 远程主机 → 官方云端环境”中填写该 ID。云服务器防火墙只需为客户端允许 Web 入口的 TCP 端口。

### 修改地址与数据目录

`sudo bash deploy.sh init` 不带地址时会为新安装创建回环配置。传入公网 HTTP 地址时，脚本会设置监听地址、外部端口和浏览器来源。可以用 `sudoedit deploy/cloud/.env` 调整以下值，每项写为一行 `KEY=value`。修改后执行 `sudo bash deploy.sh upgrade`。同一个版本已有的镜像会直接复用。

| 配置项 | 用途 |
|---|---|
| `WEB_BIND`、`WEB_PORT` | Caddy 在服务器上的监听地址和端口。默认 `127.0.0.1` 和 `5173`，公网直接访问时使用 `0.0.0.0` |
| `WEB_ORIGIN` | 浏览器实际使用的协议、主机和端口，例如 `http://203.0.113.10:5173`。HTTP 和 WebSocket 都使用它校验来源。不要填写路径或通配符 |
| `GATEWAY_PORT` | APISIX 在服务器回环地址上的端口，默认 `9080` |
| `DATA_ROOT`、`ENVIRONMENTS_DIR` | 新装默认 `/data/omnibuddy/environments`。指定 `ENVIRONMENTS_DIR` 时优先使用这个绝对路径，已有数据不会自动搬迁 |
| `APISIX_ADMIN_KEY` | 首次初始化自动生成。保留原值，不向客户端分发 |
| `AGENT_REPOSITORY` | Agent 镜像名，默认 `omnibuddy/agent-server`。脚本添加版本标签 |

如果已有外层 HTTPS 代理，将 `WEB_ORIGIN` 填成外部 HTTPS 地址，代理同时转发 HTTP 和 WebSocket 到 Caddy 的 HTTP 入口。更改入口后也要更新 Desktop 地址，仍使用旧来源的 Agent 需完成升级后才能接受新来源。

### 日常升级、查看和回滚

后续发布上传新包，在同一目录解压并运行 `sudo bash deploy.sh upgrade`。脚本构建缺少的镜像，通过预检后切换共享服务并等待健康检查。启动失败时尝试恢复符合隔离要求的上一版共享服务。切换期间可能短暂断线。

```bash
sudo bash deploy.sh status
sudo bash deploy.sh logs web
sudo bash deploy.sh logs environment-manager apisix
sudo bash deploy.sh env list
sudo bash deploy.sh env limits env-实际ID
```

所有运行环境都符合隔离要求后，常规镜像升级可以分步发布，将 `env-实际ID` 替换成列表中的 ID。`--services-only` 无法跳过强制隔离替换。

```bash
sudo bash deploy.sh upgrade --services-only
sudo bash deploy.sh env upgrade env-实际ID
sudo bash deploy.sh env upgrade --all
```

- `status` 显示当前发布、服务状态、目标镜像和各环境的版本信息。`ready` 表示网关已能访问对应实例。检查 `image` 和 `origin` 是否符合目标。
- 升级已运行的旧 Agent 时，管理服务会等待正在进行的检查和路由恢复，最多等待 20 秒。超时会报告错误并停止批量升级。忙碌、已停止及已是目标版本的环境仍会跳过。Agent 确认空闲后才短暂停止接收新任务。停止的环境按需执行 `env start env-实际ID` 后再单独升级。
- Web 更新后，旧 Agent 仍能提供对话，但可能缺少文件浏览接口。用 `sudo bash deploy.sh env list` 对照 `Target` 和该环境的 `image`。等环境恢复 `ready` 且任务结束后，执行 `sudo bash deploy.sh env upgrade env-实际ID` 补升单个环境，或用 `sudo bash deploy.sh env upgrade --all` 继续批量升级。
- 升级期间会检查容器、Consul 实例及网关带来源的 `/info` 请求。替换失败或 90 秒仍未就绪，管理服务尝试按原镜像 ID 和来源恢复该环境并记录错误。批量操作在首个错误处停止，已成功的环境保持原结果。排查后可重试。
- `sudo bash deploy.sh env rollback env-实际ID` 恢复该环境上一次升级前的镜像与来源。`env rollback --all` 按每个环境各自的记录回退，成功后消耗该记录。原镜像必须还在服务器上。
- `sudo bash deploy.sh rollback` 切回上一份符合隔离要求的共享服务与配置，再逐个将空闲环境切换到该版本。回滚不会撤销工作区和会话写入。
- `sudo bash deploy.sh backup` 将当前发布和配置保存在 `deploy/cloud/.state/`。**该文件含管理密钥，不包含用户目录、数据库卷或镜像。** 请单独保护和备份这些数据。不要执行 `docker compose down -v` 或清理回滚所需的镜像。

### Desktop 一次配置

在开发机项目根目录运行以下命令之一，重启对应的 Desktop。地址使用和 Web 相同的公网入口，连接时只需填写环境 ID。

```powershell
# 开发版
bun run cloud:gateway http://203.0.113.10:5173
# 已安装的打包版
bun run cloud:gateway http://203.0.113.10:5173 packaged
```

开发版读写 `~/.omnibuddy-dev/cloud-gateway.txt`，打包版读写 `~/.omnibuddy/cloud-gateway.txt`。运行时的 `OMNIBUDDY_CLOUD_GATEWAY` 优先，其次是该文件，最后使用构建时的默认地址。发布 Desktop 前可在构建终端设置 `OMNIBUDDY_CLOUD_GATEWAY` 来内置地址，未设置时默认为 `http://127.0.0.1:9080`。本机和私有 SSH 连接独立使用。

## 第 4.5.3 阶段双端验收

沿用上面的单机升级流程。升级后通过 `sudo bash deploy.sh status` 确认目标环境也已切到新版 Agent，再刷新 Web 并重启更新后的 Desktop。开发版可在项目根目录运行 `bun run dev:desktop`。两端使用相同的入口和环境 ID。旧客户端提交配置时可能缺少版本信息，请更新后再进行双端编辑。

1. 两端从侧栏打开同一会话。在 Web 发送一条消息，Desktop 应能同步看到提问、模型返回的思考、工具执行和回答。在 Desktop 停止任务，两端都应结束本轮。关闭其中一端再打开，记录应完整且没有重复。
2. 两端同时向同一会话发送消息。只接受一轮，未发出的文字保留在对应端输入框。换到不同会话可以分别运行任务。
3. 在空闲会话中调整模型或思考强度，另一端打开的同一会话应同步更新。生成中不能切换。停用所选模型后，两端应提示重新选择。
4. 两端都打开模型设置。修改服务商地址、凭证、模型开关或上下文参数，另一端应自动刷新。两端同时编辑同一服务商时，后保存的一端应保留草稿并提示冲突。选择“保留草稿”后还要再保存一次才会写入云端。

客户端的输入草稿、侧栏选择、滚动位置和折叠状态各自独立。云端只同步已经提交的消息和配置。模型密钥只在设置时提交给 Agent，变更通知只包含标识。

## 第 4.5.4 阶段会话存储验收

Agent 容器的持久化目录统一为 `/data/omnibuddy/session`。按上面的升级流程同时更新管理服务和目标 Agent，宿主机上的 `session` 与 `workspace` 目录保持原位。升级后在 Skills 设置中确认用户目录为 `/data/omnibuddy/session/skills`。若手写的 MCP 命令或脚本含旧的绝对路径，请同步调整。

升级目标环境后，核对原有项目和日常会话。选一个已有会话，在其中一端更改模型和思考强度，暂不发送消息。等环境空闲后重启该环境，确认两端仍能看到原历史与新选择。停用该模型后应提示重新选择。重新选择可用模型，发送消息，确认两端都只新增一轮。

### 第 4.5.4 阶段断线与异常恢复验收

按日常升级流程更新管理服务、Web 和目标环境的 Agent。检查 `sudo bash deploy.sh status`，如果环境因忙碌跳过升级，待任务结束后单独升级该环境。刷新 Web，更新并重启 Desktop。两端的自动重试保护依赖新版 Agent 的协议快照。

1. 两端进入同一会话，在一端发起任务。仅让其中一端断网，另一端应继续显示进度。断网端会显示“重连中”，能保留输入草稿。恢复网络后应自动同步已有进度或最终结果，历史中只有一轮。也可在“设置 → 远程主机 → 官方云端环境”点击“立即重连”。
2. 在独立测试环境中验证 Agent 意外退出。选择不修改文件、没有外部副作用的测试任务，等用户消息写入后再中断进程。Docker 拉起进程后，确认界面提示 Agent 已重启、已保存的历史仍可读、中断的任务不再显示运行中。检查工具已有结果后再决定是否发起新任务。
3. 客户端会复用同一请求标识重试一次临时故障。若提示“操作结果尚未确认”，先查看会话、项目或配置的实际状态，再决定是否重新提交。手动再次发送属于新操作。去重记录保存在该环境的 `catalog.sqlite` 中，超过 24 小时后定期清理，不保存请求正文或模型密钥。

## 本地开发

本地 `cloud:up` 和 `cloud:check` 默认关闭磁盘配额，CPU、内存、只读根目录和网络策略仍生效。若 Linux 开发机数据盘支持项目配额，可执行 `bun run cloud:up --disk-quota` 或 `bun run cloud:check --disk-quota`。本地启动脚本每次按本次参数选择 Compose 配置。

### 已有开发环境首次迁移

Desktop 下次启动时把本机和 SSH 项目从用户目录的 `projects.json` 一次性导入同目录的 `catalog.sqlite`。原 JSON 保留为备份。切回旧版 Desktop 期间的项目修改不会同步到新库。Pi 会话文件位置保持不变。

旧版默认 Docker 开发环境使用仓库的 `deploy/cloud/data/environments` 和命名卷 `manager`。首次迁移请在原仓库进行。结束任务，记下需要恢复的环境 ID，再执行以下命令。已完成迁移的环境直接使用平时的启动流程。

```sh
bun run cloud:env list
bun run cloud:down
bun run cloud:up
bun run cloud:env start "env-实际ID"
```

`cloud:up` 从已停止的管理容器复制数据库，并将原环境目录一起复制到 `~/.omnibuddy-dev/cloud`。原目录和卷保留。再次启动环境时，管理服务会替换仍挂载旧工作区的已停止容器。显式设置过 `DATA_ROOT`、`ENVIRONMENTS_DIR` 或 `MANAGER_DIR` 的配置保留原设置。

### 连接 Web 和 Desktop

需要 Node.js 24、Bun、Docker Compose v2 和 Linux 容器，镜像仓库需能访问 Docker Hub 与 Quay。首次在仓库根目录运行以下命令。

```sh
bun install
bun run cloud:up
bun run cloud:env create dev-user "默认云端环境"
bun run dev:web
```

1. 复制 `create` 输出中以 `env-` 开头的环境 ID。已有环境可通过 `bun run cloud:env list` 查询，状态应为 `ready`。
2. 在浏览器打开 `http://127.0.0.1:5173/`，首次使用时在连接对话框填写环境 ID。Web 仅提供官方环境。开发服务器把同源的 HTTP 和 WebSocket 请求转给 APISIX。
3. 在另一个终端运行 `bun run dev:desktop`，进入“设置 → 远程主机 → 官方云端环境”，填写同一个环境 ID，点击“连接环境”。桌面端在本机模式下还会显示同级的“SSH 主机”菜单，私有 SSH 主机不经过平台。
4. 首次使用点击“配置云端模型”，或在“设置 → 模型设置 → 官方云端环境”配置服务商并启用模型。桌面本机的模型密钥不会自动上传。真实请求可能产生模型费用。
5. 可以直接发起日常对话，也可以在项目旁点“+ → 新建或打开项目”，输入项目名称。云端为新项目创建 `/workspace/<项目 UUID>` 目录。移除项目会保留目录，再次输入同一项目名称即可重新添加。勾选删除会话会永久删除对应历史。

鼠标悬停在一级菜单的云朵图标上，右侧列出最近成功连接的 4 个云端环境，桌面端还会列出“本机”。当前环境带有对勾，点击其他环境即可切换。需要输入新的环境 ID 时，点击云朵图标或侧栏顶部的环境标识，打开“设置 → 远程主机 → 官方云端环境”。

Desktop 每次启动默认进入“本机”，可使用本机 Pi 和私有 SSH。退出重启或切回“本机”后，仍可从侧栏或设置里的“最近连接”选择已保存的环境 ID。刷新当前窗口或从托盘重新打开时保留当前环境。

Web 会记住上次成功连接的环境 ID，最近连接列表仅在当前窗口内保留。在设置中点击“断开连接”会清空列表并回到首次连接对话框。

两端可从侧栏打开同一会话查看进度或停止任务。关闭页面、切换环境和网络断线不会取消已提交的任务。停止或重建容器会中断本次执行，已落盘的历史可在同机恢复。

开发网关默认使用 `http://127.0.0.1:9080`。修改 Compose 的 `GATEWAY_PORT` 后，在启动 Web 的终端设置 `OMNIBUDDY_CLOUD_GATEWAY` 并更新 Desktop 配置。浏览器开发入口固定为回环地址的 5173 端口。`cloud:up` 只启动管理服务及其依赖，开发时 5173 留给 Vite。

重复运行 `bun run dev:web` 会显示当前工作目录已启动的 Web 地址并退出，原服务继续运行。调整网关地址后，先在原终端按 Ctrl+C 停止 Web 服务，再重新启动。若 5173 被其他服务占用，启动脚本会提示冲突并保留该服务。

### 一条命令验证

在仓库根目录执行以下命令，无需配置模型。

```sh
bun run cloud:check
```

首次启动会在 `deploy/cloud/.env` 生成随机的 APISIX 管理密钥。脚本构建两个本地镜像，启动共享服务，创建两个临时环境。检查资源、独立网络和跨环境访问限制，核对路由、WebSocket 首帧和工作区边界。并发创建会话和重建后再次提交同一标识，都应返回同一个会话。随后检查项目、空会话和工具设置仍存在，第二个环境仍能访问。结束时移除测试环境、专属网络和对应路由，保留数据目录，共享服务继续运行。检查不会向模型发送消息。

如果拉取镜像失败，先确认 Docker 引擎能访问镜像仓库，再重新运行上面的命令。启动失败时可以在仓库根目录查看日志。

```sh
docker compose -f deploy/cloud/compose.yaml ps
docker compose -f deploy/cloud/compose.yaml logs --tail 80 environment-manager apisix consul etcd
```

### 手动管理环境

```sh
bun run cloud:up
bun run cloud:env create test-user-001 "默认云端环境"
bun run cloud:env list
```

将以下示例中的 `env-<uuid>` 替换成创建时打印的 ID。在 Windows PowerShell 中可用 `Invoke-RestMethod` 获取实例信息。

```sh
curl "http://127.0.0.1:9080/api/environments/env-<uuid>/info"
bun run cloud:env stop "env-<uuid>"
bun run cloud:env start "env-<uuid>"
bun run cloud:env rebuild "env-<uuid>"
bun run cloud:env remove "env-<uuid>"
```

- `cloud:up` 构建镜像并启动共享服务。已存在的环境沿用保存的期望状态。更新镜像后可用 `bun run cloud:env upgrade --all` 逐个升级空闲环境，`rebuild` 会强制替换指定容器并清除它的回滚记录。
- `stop` 先撤路由再停止容器。`start` 复用已停止的容器。重建会中断当前进程，环境 ID 与数据目录保持不变。
- `remove` 移除路由、容器和管理记录，保留宿主机文件。新建环境会获得新 ID。
- `bun run cloud:down` 将本项目的所有托管环境设为停止，再停止共享服务，不删除卷。下次 `cloud:up` 后用 `cloud:env start` 恢复所需环境。

## 数据和权限

| 位置 | 用途 |
|---|---|
| `~/.omnibuddy-dev/catalog.sqlite` | Desktop 的本机和 SSH 项目列表。正式版使用 `~/.omnibuddy/catalog.sqlite` |
| `~/.omnibuddy-dev/cloud/environments/<id>/session` | 挂载到 `/data/omnibuddy/session`，保存项目库 `catalog.sqlite`、Pi JSONL 会话及模型选择、服务商配置、凭证、用户技能和 MCP 设置 |
| `~/.omnibuddy-dev/cloud/environments/<id>/workspace` | 挂载到 `/workspace`，日常对话使用 `.daily/<sessionId>`，项目使用 `<projectId>`，会话附件使用 `.attachments/<sessionId>` |
| `~/.omnibuddy-dev/cloud/manager/environments.sqlite` | 保存环境记录、镜像、重建代次和期望状态 |
| Compose 卷 `etcd`、`consul` | 分别保存网关配置和服务目录 |

表中使用本地开发路径，`~` 表示当前用户的主目录。服务器部署默认使用 `/data/omnibuddy/environments`，管理数据库继续保存在 Compose 卷 `manager` 中。开发模式可用 `AGENT_IMAGE` 指定本地镜像，服务器部署使用 `AGENT_REPOSITORY` 和版本标签。管理服务从自己的挂载信息获取宿主机路径，创建目录时按 Agent 的 UID/GID 1000 初始化。

只有管理容器挂载 Docker Socket。管理 API 监听该容器内的 `127.0.0.1:3200`，命令行通过 `docker compose exec` 调用。APISIX Admin、etcd、Consul 和各 Agent 端口都不发布到宿主机。不要把 Docker Socket、管理密钥或管理接口提供给用户环境。

资源用量接口独立监听控制网络的 3201 端口，APISIX 仅转发 `GET /api/environments/usage/{environmentId}`。无需在宿主机发布新端口。响应只含已就绪环境的 ID 和资源用量，不含 Docker 原始数据、宿主机容量或项目配额编号。

环境目录可能含 `auth.json`、MCP 凭证和会话内容，当前按 Pi 默认方式存储在本机文件系统。请保护目录和备份，避免把它们放进代码仓库或静态文件服务。移除环境后保留的数据仍然敏感。

## 状态如何变化

管理服务每两秒处理变更，每三十秒复查稳定状态和失败记录。进程重启后按 SQLite 和 Docker 中的实际状态继续。每个容器用环境 ID 和重建代次标记，停止和移除时校验归属。

管理服务从 Docker 获取 Agent 的实际 IP，读取并核对实例信息，代为注册到 Consul。Consul 按实例 ID 检查存储可用性。管理服务等到唯一健康实例与当前容器 IP 匹配后，写入 APISIX 路由。通过网关读回正确的环境 ID 和实例 ID 后才标记为 `ready`。APISIX 保留完整的环境路径转发给 Agent。
