FROM node:22-bookworm-slim

ARG OMNIBUDDY_WORKER_VERSION=0.2.33

ENV NODE_ENV=production \
    OMNIBUDDY_WORKER_VERSION=${OMNIBUDDY_WORKER_VERSION} \
    HOME=/home/omnibuddy \
    OMNIBUDDY_WORKSPACE_ROOT=/workspaces \
    OMNIBUDDY_AGENT_DIR=/var/lib/omnibuddy/agent

RUN apt-get -o Acquire::Retries=5 update \
    && apt-get -o Acquire::Retries=5 install -y --no-install-recommends openssh-server ca-certificates git bash \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 omnibuddy \
    && useradd --system --uid 10001 --gid omnibuddy --home-dir /home/omnibuddy --create-home --shell /bin/bash omnibuddy \
    && usermod --password 'NP' omnibuddy \
    && install -d -o root -g root -m 0755 /run/sshd /run/omnibuddy \
    && install -d -o omnibuddy -g omnibuddy -m 0755 /workspaces /var/lib/omnibuddy /var/lib/omnibuddy/agent /var/lib/omnibuddy/attachments

WORKDIR /opt/omnibuddy
COPY apps/remote-worker/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY apps/remote-worker/worker.mjs ./worker.mjs
COPY packages/contracts/src/prompt.ts ./prompt.ts
COPY packages/project-store/src/attachments.ts ./attachments.ts
COPY packages/project-store/src/index.ts ./project-store.ts
COPY packages/project-store/src/workspace-files.ts ./workspace-files.ts
COPY packages/agent-pi/resources.mjs ./resources.mjs
COPY packages/agent-pi/plugins ./plugins
COPY packages/agent-pi/src/narration.ts ./src/narration.ts
COPY packages/agent-pi/src/transcript.ts ./transcript.ts
COPY packages/agent-pi/src/session-files.ts ./session-files.ts
COPY packages/agent-pi/src/session-fork.ts ./session-fork.ts
COPY packages/agent-pi/src/prompt-queue.ts ./prompt-queue.ts
COPY packages/turn-changes/src ./turn-changes
COPY packages/agent-pi/model-settings.mjs ./model-settings.mjs
COPY packages/agent-pi/builtin-skills ./builtin-skills
COPY apps/remote-worker/sshd_config /etc/ssh/sshd_config
COPY apps/remote-worker/entrypoint.sh /usr/local/sbin/omnibuddy-entrypoint

RUN chmod 0755 /usr/local/sbin/omnibuddy-entrypoint \
    && sed -i 's/\r$//' /usr/local/sbin/omnibuddy-entrypoint /etc/ssh/sshd_config /opt/omnibuddy/worker.mjs /opt/omnibuddy/resources.mjs /opt/omnibuddy/model-settings.mjs \
    && chmod 0755 /opt/omnibuddy/worker.mjs \
    && ln -s /opt/omnibuddy/worker.mjs /usr/local/bin/omnibuddy-worker

EXPOSE 22
ENTRYPOINT ["/usr/local/sbin/omnibuddy-entrypoint"]
