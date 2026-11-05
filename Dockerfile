FROM oven/bun:1.4.0 AS source
WORKDIR /repo
COPY . .

FROM source AS agent-build
RUN bun install --frozen-lockfile --filter @omnibuddy/agent-server
RUN bun run --cwd packages/agent-pi build \
    && bun run --cwd packages/agent-server build

FROM source AS gateway-build
RUN bun install --frozen-lockfile --filter @omnibuddy/gateway
RUN bun run --cwd packages/gateway build

FROM node:24-bookworm-slim AS agent-server
WORKDIR /app
ENV NODE_ENV=production PORT=8081
COPY --from=agent-build /repo/package.json ./package.json
COPY --from=agent-build /repo/node_modules ./node_modules
COPY --from=agent-build /repo/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=agent-build /repo/packages/contracts/src/pi-provider-path.js ./packages/contracts/src/pi-provider-path.js
COPY --from=agent-build /repo/packages/agent-pi/package.json ./packages/agent-pi/package.json
COPY --from=agent-build /repo/packages/agent-pi/node_modules ./packages/agent-pi/node_modules
COPY --from=agent-build /repo/packages/agent-pi/dist ./packages/agent-pi/dist
COPY --from=agent-build /repo/packages/agent-server/package.json ./packages/agent-server/package.json
COPY --from=agent-build /repo/packages/agent-server/node_modules ./packages/agent-server/node_modules
COPY --from=agent-build /repo/packages/agent-server/dist ./packages/agent-server/dist
USER node
EXPOSE 8081
HEALTHCHECK --interval=5s --timeout=2s --retries=12 CMD node -e "fetch('http://127.0.0.1:8081/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "packages/agent-server/dist/index.js"]

FROM node:24-bookworm-slim AS gateway
WORKDIR /app
ENV NODE_ENV=production PORT=8080 AGENT_BASE_URL=http://agent-server:8081
COPY --from=gateway-build /repo/package.json ./package.json
COPY --from=gateway-build /repo/node_modules ./node_modules
COPY --from=gateway-build /repo/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=gateway-build /repo/packages/contracts/src/pi-provider-path.js ./packages/contracts/src/pi-provider-path.js
COPY --from=gateway-build /repo/packages/gateway/package.json ./packages/gateway/package.json
COPY --from=gateway-build /repo/packages/gateway/node_modules ./packages/gateway/node_modules
COPY --from=gateway-build /repo/packages/gateway/dist ./packages/gateway/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=2s --retries=12 CMD node -e "fetch('http://127.0.0.1:8080/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "packages/gateway/dist/index.js"]
