# @omnibuddy/remote

Client-side Gateway transport. Web builds bundle this package into browser JavaScript; Desktop can use it from the host process. It does not load the Pi SDK. `createRemoteBuiltinProviderClient({ baseUrl, token })` exercises the initial remote Agent capability by fetching Pi's built-in provider IDs through Gateway.
