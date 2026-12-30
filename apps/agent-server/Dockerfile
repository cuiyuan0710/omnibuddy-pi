FROM oven/bun:1.4.0 AS deps
WORKDIR /opt/omnibuddy
COPY package.json bun.lock ./
COPY patches patches
COPY apps/agent-server/package.json apps/agent-server/
COPY apps/desktop/package.json apps/desktop/
COPY apps/environment-manager/package.json apps/environment-manager/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
COPY packages/project-store/package.json packages/project-store/
COPY packages/turn-changes/package.json packages/turn-changes/
COPY packages/agent-runtime/package.json packages/agent-runtime/
COPY packages/agent-pi/package.json packages/agent-pi/
COPY packages/remote/package.json packages/remote/
COPY packages/office-preview/package.json packages/office-preview/
COPY packages/ui/package.json packages/ui/
RUN bun install --frozen-lockfile --production --ignore-scripts --filter @omnibuddy/agent-server
COPY packages/contracts packages/contracts
COPY packages/domain packages/domain
COPY packages/project-store packages/project-store
COPY packages/turn-changes packages/turn-changes
COPY packages/agent-runtime packages/agent-runtime
COPY packages/agent-pi packages/agent-pi
COPY apps/agent-server apps/agent-server
WORKDIR /opt/omnibuddy/apps/agent-server
RUN bun run build

FROM node:24-bookworm-slim AS isolation
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev libseccomp-dev
COPY apps/agent-server/isolation/exec.c /tmp/exec.c
RUN cc -O2 -Wall -Wextra -Werror /tmp/exec.c -lseccomp -o /agent-exec

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOME=/home/node
RUN apt-get update \
  && apt-get install -y --no-install-recommends nftables util-linux libseccomp2 git \
  && rm -rf /var/lib/apt/lists/*
COPY --from=isolation /agent-exec /usr/local/bin/
COPY apps/agent-server/isolation/outbound.nft /etc/omnibuddy.nft
COPY apps/agent-server/isolation/start.sh /usr/local/bin/agent-start
RUN sed -i 's/\r$//' /usr/local/bin/agent-start /etc/omnibuddy.nft && chmod 755 /usr/local/bin/agent-start
WORKDIR /opt/omnibuddy
COPY --from=deps /opt/omnibuddy/node_modules ./node_modules
WORKDIR /opt/omnibuddy/apps/agent-server
COPY --from=deps /opt/omnibuddy/apps/agent-server/node_modules ./node_modules
COPY --from=deps /opt/omnibuddy/apps/agent-server/dist ./dist
LABEL omnibuddy.isolation="1"
ENTRYPOINT ["/usr/local/bin/agent-start"]
EXPOSE 3100
CMD ["node", "dist/index.mjs"]
