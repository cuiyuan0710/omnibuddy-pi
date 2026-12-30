# Remote Worker image

This image runs the Pi SDK and an OpenSSH server inside one dedicated remote development container. The server owner prepares and starts the container. The client connects directly to the container's reachable SSH address and published port; it does not SSH into the Docker host, deploy files to that host, or start the container.

## Container contract

- SSH user: `omnibuddy`
- SSH port: `22` inside the container, published as host port `2222` by the sample Compose file.
- Worker command: `/usr/local/bin/omnibuddy-worker`
- Runtime probe: `/usr/local/bin/omnibuddy-worker --version`
- Workspace root: `/workspaces`
- Pi config and session data: `/var/lib/omnibuddy/agent`
- Persistent SSH host key: `/var/lib/omnibuddy/ssh-host-keys`; sshd uses a protected runtime copy at `/run/omnibuddy/ssh-host-keys`.
- Client public keys can be supplied with `OMNIBUDDY_SSH_PUBLIC_KEY` or, for compatibility, mounted at `/run/omnibuddy/authorized_keys`.

## Prepare and start the container

On the remote Docker host, place this project checkout (or at least the `apps/remote-worker` folder) on disk. From the `apps/remote-worker` directory, prepare the bind-mount paths used by `compose.yaml`:

```sh
mkdir -p ../workspaces ../data
```

You can provide the client SSH credentials when the container starts. `OMNIBUDDY_SSH_PUBLIC_KEY` is the client's **public** key; `OMNIBUDDY_SSH_PASSWORD` is an optional password. You may provide either or both. The private key stays on the client and must never be copied into the container.

On Windows PowerShell, set the values in the same terminal where you run Compose:

```powershell
$env:OMNIBUDDY_SSH_PUBLIC_KEY = (Get-Content "$env:USERPROFILE\.ssh\id_ed25519.pub" -Raw).Trim()
# If you only want key login, omit the password lines below.
$securePassword = Read-Host "SSH password" -AsSecureString # optional
$env:OMNIBUDDY_SSH_PASSWORD = [System.Net.NetworkCredential]::new("", $securePassword).Password
docker compose up --build -d
$env:OMNIBUDDY_SSH_PASSWORD = $null
$securePassword.Dispose()
```

On Linux or macOS, you can set them in the same way:

```sh
export OMNIBUDDY_SSH_PUBLIC_KEY="$(cat ~/.ssh/id_ed25519.pub)"
read -rsp "SSH password: " OMNIBUDDY_SSH_PASSWORD # optional
export OMNIBUDDY_SSH_PASSWORD
printf '\n'
docker compose up --build -d
```

The environment variables are applied when the container starts and are not baked into the image. Docker administrators can see configured environment values, so for deployments where that matters, use the existing password-file option for the password. Public-key file mounting remains available as a compatibility option through `compose.authorized-keys.yaml`.

## Download a prebuilt container image from GitHub Releases

The repository's release workflow builds container image archives when a version tag is pushed and attaches them to the same GitHub Release as the desktop installers. It creates four archives: preinstalled and SSH-only images for Linux `amd64` and `arm64`. No image is published to GHCR. Each release also includes `compose.release.yaml` and `compose.ssh-only.release.yaml`, which start the downloaded images without building from source.

Download the image for the server's architecture and the Compose file for the chosen container type into the same server folder. For a 64-bit Raspberry Pi, use the `linux-arm64` archive. Create the persistent data folders in that folder, then load and start the image. For example, for a preinstalled container:

```sh
mkdir -p workspaces data
docker load -i omnibuddy-remote-worker-preinstalled-linux-arm64-v0.1.3.tar.gz
docker compose -f compose.release.yaml up -d
```

Replace `v0.1.3` with the version of the downloaded Release asset. For an empty SSH container, load the `ssh-only` archive and use `compose.ssh-only.release.yaml` instead. Set `OMNIBUDDY_SSH_PUBLIC_KEY` and/or `OMNIBUDDY_SSH_PASSWORD` in the server environment before running Compose, as described above. The image archive keeps the same local image tag expected by its Compose file, so `docker load` followed by `docker compose up -d` is enough to apply an update.

## 空 SSH 容器（首次连接后安装运行服务）

如果希望容器里**不预装 OmniBuddy 运行服务**，使用 `compose.ssh-only.yaml`。这个镜像只安装 OpenSSH Server、SFTP、`tar`、Shell 和 Git，不包含 Node.js、`worker.mjs` 或 `/usr/local/bin/omnibuddy-worker`。客户端第一次连接时会探测到“未安装”，然后通过同一个 SSH 连接上传运行包并安装到 `~/.omnibuddy`。

先在 `apps` 目录准备持久化目录：

```sh
mkdir -p ../workspaces ../data
```

在启动前按上面的说明设置 `OMNIBUDDY_SSH_PUBLIC_KEY`（公钥登录）和/或 `OMNIBUDDY_SSH_PASSWORD`（密码登录），然后在 `apps/remote-worker` 目录启动空 SSH 容器：

```sh
docker compose -f compose.ssh-only.yaml up --build -d
```

它仍然把容器的 22 端口映射到 Docker 主机的 2222 端口。客户端填写 Docker 主机可访问的地址、端口 `2222`、用户名 `omnibuddy`，并选择与容器配置相同的登录方式。连接成功后，在远程主机列表点击“安装”，客户端会上传运行包；安装完成后再次点击“连接”即可开始使用。

如果使用用户名密码，也可以叠加密码配置：

```sh
docker compose -f compose.ssh-only.yaml -f compose.password.yaml up --build -d
```

这种组合启用密码文件登录；同时设置 `OMNIBUDDY_SSH_PUBLIC_KEY` 时也保留公钥登录。如果只使用密码文件、不设置公钥，也不准备 `authorized_keys` 文件，使用：

```sh
docker compose -f compose.ssh-only.yaml -f compose.password-only.yaml up --build -d
```

空 SSH 容器只负责提供安装所需的 SSH/SFTP 通道。它不会自动运行 OmniBuddy，客户端安装成功后才会在远端用户目录创建运行服务。

The Compose file mounts `../workspaces` at `/workspaces` and `../data` at `/var/lib/omnibuddy`. For a checkout in this repository, the host paths are `apps/workspaces` and `apps/data`. Workspace folders must be writable by container UID/GID `10001`. Keep `../data` when replacing the image or container so Pi sessions, configuration, and the container's SSH host identity persist. At startup, the entrypoint copies the persistent host key into the container's Linux runtime filesystem with restrictive permissions, so Windows bind-mount permission reporting does not prevent sshd from starting. To keep using a host `authorized_keys` file, add `-f compose.authorized-keys.yaml` to the Compose command and create `../authorized_keys` first.

The sample publishes container port 22 as host TCP port 2222. It binds to `0.0.0.0` by default so a client on another machine can reach it. The client connects directly to the Docker host's public or otherwise reachable address on port `2222` as user `omnibuddy`; it does not need SSH access to the Docker host. For example, you can verify the endpoint with `ssh -p 2222 omnibuddy@<reachable-host>` using the same client key. The Desktop app automatically records the container's SSH fingerprint the first time it connects and rejects later fingerprint changes.

Restrict inbound TCP port `2222` in the host or cloud firewall to trusted client IP addresses. Do not expose this port to all sources unless that is an intentional choice. If the client connects only through a private network or VPN, bind the port to the host's corresponding private interface by setting `OMNIBUDDY_SSH_BIND_ADDRESS` when running Compose. The remote host's own SSH service may be used by its administrator to prepare the container, but it is not part of the client connection.

The container configures SSH login credentials when it starts. After changing an environment variable, a password file, or an `authorized_keys` file, recreate the service so it reloads those values and files:

```sh
docker compose up -d --force-recreate
```

For the legacy public-key file option, include `-f compose.authorized-keys.yaml` in that command.

## Model providers

The Desktop model settings can manage every provider supplied by the Pi SDK as well as custom OpenAI-compatible or other Pi-supported API providers. Select a connected SSH host in **Settings → General → Model Settings**. Provider definitions are written to `../data/agent/models.json` and API keys to `../data/agent/auth.json` with file mode `0600`; the Desktop does not copy local credentials to the server.

## JSONL worker protocol (v14)

On startup, the worker writes `{"type":"ready"}` as its first stdout line. Each input line contains one JSON request with a string `id` and a `command`.

`create-workspace` assigns a UUID and returns an object such as `{ "name": "my-project", "path": "/workspaces/9c3b5359-7fbf-4390-b49a-3fdffe3e418c" }`. The worker saves the project name and path in `catalog.sqlite` under the agent directory. `list-workspaces` returns an array of these objects. Folders added directly on the host use their folder names as display names. For session commands, replace `<path>` below with the returned `path`.

```json
{"id":"0","command":"list-workspaces"}
{"id":"0a","command":"workspace-root"}
{"id":"1","command":"create-workspace","name":"my-project"}
{"id":"2","command":"list-workspaces"}
{"id":"3","command":"create-session","cwd":"<path>"}
{"id":"4","command":"list-sessions","cwd":"<path>"}
{"id":"5","command":"prompt","cwd":"<path>","sessionId":"...","prompt":"Inspect this project"}
{"id":"6","command":"abort","runId":"..."}
{"id":"7","command":"update-session","cwd":"<path>","sessionId":"...","changes":{"title":"Project notes"}}
{"id":"7a","command":"update-session","cwd":"<path>","sessionId":"...","changes":{"archived":true}}
{"id":"8","command":"session-history","cwd":"<path>","sessionId":"..."}
{"id":"8a","command":"model-list","cwd":"<path>"}
{"id":"8b","command":"model-get-session","cwd":"<path>","sessionId":"..."}
{"id":"8c","command":"model-set-session","cwd":"<path>","sessionId":"...","settings":{"providerId":"openai","modelId":"gpt-example","thinkingLevel":"high"}}
{"id":"8d","command":"context-usage","cwd":"<path>","sessionId":"..."}
{"id":"8e","command":"compact","cwd":"<path>","sessionId":"...","instructions":"Keep design decisions and pending tasks"}
{"id":"8f","command":"fork-session","cwd":"<path>","sessionId":"...","point":{"runId":"...","turnIndex":0}}
{"id":"9","command":"model-list-providers"}
{"id":"10","command":"model-save-provider-settings","providerId":"openai","baseUrl":"https://api.example.com/v1","apiKey":"..."}
{"id":"10a","command":"model-test-network","providerId":"openai"}
{"id":"10b","command":"model-test-model","providerId":"openai","modelId":"gpt-example"}
{"id":"11","command":"model-add-custom-provider","input":{"id":"my-provider","name":"My Provider","baseUrl":"https://api.example.com/v1","api":"openai-completions","models":[{"id":"my-model"}]}}
```

The `model-list`, `model-get-session`, and `model-set-session` commands power the Prompt model and thinking-level controls. `context-usage` returns the selected Pi session's current token count, context window, and percentage for the Prompt footer indicator. `prompt` accepts an optional `model` selection for a new conversation. Model settings commands use the same Pi provider catalog as the local runtime. API keys are never printed in worker output or returned by the provider-list command. `session-history` returns visible user and assistant text by default. Pass `"format":"runs"` to get the ordered runs, steps, and content blocks of the active branch, including tool results and terminal status. `cwd` for session commands is relative to `/workspaces` (or an absolute path inside it). The worker rejects project directories outside the mounted root. Each request gets a `response` line, except `prompt`, which first gets an accepted response with a `runId`, streams Pi SDK messages as `event` lines, and then gets a terminal response with `completed`, `cancelled`, or `failed` status. Events and responses are JSON only on stdout; diagnostic messages go to stderr.

`compact` asks Pi to summarize an idle session using optional `instructions`. Once Pi has selected messages to summarize, the worker sends a `manual_compaction_start` line with the request `id` and `sessionId`. The final response includes `tokensBefore` and, when available, `entryId` and `estimatedTokensAfter`. If there is nothing to summarize, the worker skips the start notification and returns a `skipped` value of `empty`, `already_compacted`, or `too_short`. The session history stays intact and new turns are blocked until the request finishes.

`fork-session` returns a new conversation in the same project, including the selected reply and its preceding history. `turnIndex` starts at zero and increments with each delivered input inside the run. The worker copies the referenced attachments and leaves workspace files unchanged.

## Optional password login

Password login is disabled by default. To enable it, create a file named `apps/ssh_password` beside the `apps` directory and put one strong password in it. Keep this file private; it is ignored by Git. From `apps/remote-worker`, start the same worker with the password override:

The bundled worker image has one SSH account named `omnibuddy`. Other usernames will be rejected by its SSH server. On Windows PowerShell, you can create the password file without echoing the password as you type:

```powershell
$securePassword = Read-Host "输入 SSH 密码" -AsSecureString
$plainPassword = [System.Net.NetworkCredential]::new("", $securePassword).Password
[System.IO.File]::WriteAllText("..\ssh_password", $plainPassword, [System.Text.UTF8Encoding]::new($false))
$plainPassword = $null
$securePassword.Dispose()
```

```sh
docker compose -f compose.yaml -f compose.password.yaml up --build -d
```

如果只使用用户名和密码，不准备公钥文件：

```sh
docker compose -f compose.yaml -f compose.password-only.yaml up --build -d
```

The `compose.password.yaml` override mounts the password file read-only and sets `OMNIBUDDY_SSH_PASSWORD_FILE`. Combine it with the optional `compose.authorized-keys.yaml` override if you also want to load public keys from a host file. If you want password-only login without creating an `authorized_keys` file, use `compose.password-only.yaml`; it keeps the workspace and agent data mounts and adds the password-file mount. The entrypoint then enables password login for the `omnibuddy` account. In the client, select **用户名 + 密码**, enter username `omnibuddy`, and enter the same password. The password cannot contain a colon (`:`) or line breaks. Changing the password file takes effect after restarting the container with the same Compose files. Keep the file out of version control; its path is ignored by Git. The `!override` merge tag requires Docker Compose 2.24 or newer; update Docker Desktop if Compose reports an unknown YAML tag.

The password is applied when the container starts; it is not baked into the image. This means the same preinstalled image can be reused on different servers with different passwords. For simple setups, use `OMNIBUDDY_SSH_PASSWORD` as shown above; for a password-file setup, keep `apps/ssh_password` on the server and provide it through the password Compose override. The worker runtime version is reported without starting the JSONL service:

```sh
docker compose exec omnibuddy-worker /usr/local/bin/omnibuddy-worker --version
```

The Desktop client can use that probe to recognize a preinstalled OmniBuddy runtime before opening the worker session. If the command is missing, the container is only an SSH environment and must receive the runtime installation package first.

## Build and install a runtime package

The first-connect installer accepts a Linux `tar.gz` runtime package. Build it on Windows or Linux; the build script downloads the official Linux Node.js runtime and only needs local Node.js, npm, and `tar`:

```sh
bun run build:runtime
```

The archive contains the worker, its production dependencies, an official Linux Node.js runtime, and version metadata. Build on Windows or Linux for `x64` (the default on an x64 builder) or explicitly for `arm64` with `OMNIBUDDY_RUNTIME_ARCH=arm64`. It is installed under the SSH user's home directory at `~/.omnibuddy/releases/<version>` and published through `~/.omnibuddy/current`; project files and Pi data under `/workspaces` and `/var/lib/omnibuddy` are not replaced.

The GitHub Release workflow builds the Linux runtime archives separately and includes the matching archive inside each desktop installer. It also publishes the matching `omnibuddy-remote-runtime-linux-x64-<version>.tar.gz` and `omnibuddy-remote-runtime-linux-arm64-<version>.tar.gz` archives as standalone downloads. When running the app from source with `bun run dev:desktop`, download the archive matching your local desktop architecture, place it in `apps/remote-worker/release`, and retry installation. The desktop looks there automatically. It uploads the bundle over the already authenticated SSH connection, validates `--version`, and publishes it only after extraction succeeds. The remote account only needs a POSIX shell and `tar`; the archive supplies Node.js itself.
