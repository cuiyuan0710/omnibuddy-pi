# @omnibuddy/agent-pi

This package owns the direct dependency on `@earendil-works/pi-coding-agent` and is the boundary for Node-based Pi hosts such as the Electron main process or a remote Agent container. It must not be imported by UI, the Electron renderer, Web, or the remote transport. Version 1.5.0 requires Node.js >=22.19.0.

The desktop stores the Pi agent root under its environment-specific application home (`agent`). Persistent sessions are created through the SDK's `SessionManager`, with a SHA-256 directory derived from the normalized working directory under `agent/sessions/`. This keeps development and production data separate and avoids relying on Pi's lossy default cwd encoding. Project removal deletes only JSONL session files for that cwd; it does not touch the project directory.
