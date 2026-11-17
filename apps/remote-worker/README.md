# Remote Worker image

This image runs the Pi SDK and an OpenSSH server inside one dedicated remote development container. The server owner prepares and starts the container. The client connects directly to the container's reachable SSH address and published port; it does not SSH into the Docker host, deploy files to that host, or start the container.

## Container contract

- SSH user: `omnibuddy`
- SSH port: `22` inside the container, published as host port `2222` by the sample Compose file.
- Worker command: `/usr/local/bin/omnibuddy-worker`
- Workspace root: `/workspaces`
- Pi config and session data: `/var/lib/omnibuddy/agent`
- Persistent SSH host key: `/var/lib/omnibuddy/ssh-host-keys`; sshd uses a protected runtime copy at `/run/omnibuddy/ssh-host-keys`.
- Authorized client keys are read from `/run/omnibuddy/authorized_keys` at startup.

## Prepare and start the container

On the remote Docker host, place this project checkout (or at least the `apps/remote-worker` folder) on disk. From the `apps/remote-worker` directory, prepare the bind-mount paths used by `compose.yaml`:

```sh
mkdir -p ../workspaces ../data
```

Before starting the container, create `../authorized_keys`. If you want key login, put the SSH **public key** that the client will use in it, one key per line. For password-only login, create an empty file instead. For example, securely copy the public key to the host and install it as follows:

```sh
install -m 600 /path/to/omnibuddy-client.pub ../authorized_keys
```

Keep the matching private key on the client. Never put a private key in `authorized_keys` or copy it to the Docker host. The file must exist before Compose starts because it is mounted as a read-only file. When using password-only login, create it empty, for example with `New-Item -ItemType File -Force ..\authorized_keys` in PowerShell.

Start the worker yourself from `apps/remote-worker`:

```sh
docker compose up --build -d
```

The Compose file mounts `../workspaces` at `/workspaces`, `../data` at `/var/lib/omnibuddy`, and `../authorized_keys` at `/run/omnibuddy/authorized_keys`. For a checkout in this repository, the host paths are `apps/workspaces`, `apps/data`, and `apps/authorized_keys`. Workspace folders must be writable by container UID/GID `10001`. Keep `../data` when replacing the image or container so Pi sessions, configuration, and the container's SSH host identity persist. At startup, the entrypoint copies the persistent host key into the container's Linux runtime filesystem with restrictive permissions, so Windows bind-mount permission reporting does not prevent sshd from starting.

The sample publishes container port 22 as host TCP port 2222. It binds to `0.0.0.0` by default so a client on another machine can reach it. The client connects directly to the Docker host's public or otherwise reachable address on port `2222` as user `omnibuddy`; it does not need SSH access to the Docker host. For example, you can verify the endpoint with `ssh -p 2222 omnibuddy@<reachable-host>` using the same client key. The Desktop app automatically records the container's SSH fingerprint the first time it connects and rejects later fingerprint changes.

Restrict inbound TCP port `2222` in the host or cloud firewall to trusted client IP addresses. Do not expose this port to all sources unless that is an intentional choice. If the client connects only through a private network or VPN, bind the port to the host's corresponding private interface by setting `OMNIBUDDY_SSH_BIND_ADDRESS` when running Compose. The remote host's own SSH service may be used by its administrator to prepare the container, but it is not part of the client connection.

The container copies `authorized_keys` into the `omnibuddy` user's SSH directory when it starts. If you add, remove, or replace a client public key, restart the service for the change to take effect:

```sh
docker compose restart omnibuddy-worker
```

## Model credentials

After connecting, enter a provider API key in the Desktop remote-host settings. The worker stores it in `../data/agent/auth.json` with file mode `0600`; the selected provider is stored beside it and used for new Pi sessions. Credentials are sent only after you enter them and press **Save**. Local Pi credentials are not copied automatically. Supported providers are DeepSeek, Anthropic, OpenAI, Google, and OpenRouter. DeepSeek keys use the Pi provider name `deepseek`.

## JSONL worker protocol

On startup, the worker writes `{"type":"ready"}` as its first stdout line. Then each input line is one JSON request with a string `id` and a `command`:

```json
{"id":"0","command":"list-workspaces"}
{"id":"1","command":"create-workspace","name":"my-project"}
{"id":"2","command":"list-workspaces"}
{"id":"3","command":"create-session","cwd":"my-project"}
{"id":"4","command":"list-sessions","cwd":"my-project"}
{"id":"5","command":"prompt","cwd":"my-project","sessionId":"...","prompt":"Inspect this project"}
{"id":"6","command":"abort","runId":"..."}
{"id":"7","command":"set-api-key","provider":"deepseek","apiKey":"..."}
{"id":"8","command":"session-history","cwd":"my-project","sessionId":"..."}
```

`list-workspaces` returns the names of first-level directories under `/workspaces`. `create-workspace` creates one such directory and returns `{ "name": "my-project", "cwd": "my-project" }`; its `name` must be a single directory name, not a path. `set-api-key` only accepts a supported provider and stores a Pi-compatible API-key credential; the secret is never printed in worker output. `session-history` returns visible user and assistant text from the selected session's active history. `cwd` for session commands is relative to `/workspaces` (or an absolute path inside it). The worker rejects project directories outside the mounted root. Each request gets a `response` line, except `prompt`, which first gets an accepted response with a `runId`, streams Pi SDK messages as `event` lines, and then gets a terminal response with `completed`, `cancelled`, or `failed` status. Events and responses are JSON only on stdout; diagnostic messages go to stderr.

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

The override mounts the password file read-only and sets `OMNIBUDDY_SSH_PASSWORD_FILE`. The entrypoint then enables password login for the `omnibuddy` account. SSH public-key login remains enabled too, so either method can be used from the client. In the client, select **用户名 + 密码**, enter username `omnibuddy`, and enter the same password. The password cannot contain a colon (`:`) or line breaks. Changing the password file takes effect after recreating the container with the command above. Keep the file out of version control; its path is ignored by Git.
