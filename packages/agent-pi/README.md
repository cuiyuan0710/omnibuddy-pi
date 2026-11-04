# @omnibuddy/agent-pi

This package owns the direct dependency on `@earendil-works/pi-coding-agent` and is the boundary for Node-based Pi hosts such as the Electron main process or a remote Agent container. It must not be imported by UI, the Electron renderer, Web, or the remote transport. Version 1.5.0 requires Node.js >=22.19.0.

The concrete session driver is intentionally pending verification of the SDK's supported persistent session creation and recovery APIs. The remote Agent architecture requires real session recovery; an in-memory session or transcript-only persistence would not satisfy that requirement.
