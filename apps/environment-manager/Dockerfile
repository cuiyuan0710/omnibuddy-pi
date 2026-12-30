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
RUN bun install --frozen-lockfile --production --ignore-scripts --filter @omnibuddy/environment-manager

FROM node:24-bookworm-slim AS quota
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev
COPY apps/environment-manager/quota.c /tmp/quota.c
RUN cc -O2 -Wall -Wextra -Werror /tmp/quota.c -o /quota-check

FROM node:24-bookworm-slim
ENV NODE_ENV=production
COPY --from=quota /quota-check /usr/local/bin/
WORKDIR /opt/omnibuddy
COPY --from=deps /opt/omnibuddy/node_modules ./node_modules
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/contracts/src/cloud-origin.ts ./packages/contracts/src/
COPY --from=deps /opt/omnibuddy/apps/environment-manager ./apps/environment-manager
WORKDIR /opt/omnibuddy/apps/environment-manager
COPY apps/environment-manager/src ./src
RUN node --input-type=module -e "import { parseCloudOrigin } from '@omnibuddy/contracts/cloud-origin'; parseCloudOrigin('http://localhost')"
CMD ["node", "src/index.ts"]
