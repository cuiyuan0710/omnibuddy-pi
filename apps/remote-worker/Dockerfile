FROM node:22-bookworm-slim

ARG OMNIBUDDY_WORKER_VERSION=0.1.0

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
    && install -d -o omnibuddy -g omnibuddy -m 0755 /workspaces /var/lib/omnibuddy/agent

WORKDIR /opt/omnibuddy
COPY package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY worker.mjs ./worker.mjs
COPY sshd_config /etc/ssh/sshd_config
COPY entrypoint.sh /usr/local/sbin/omnibuddy-entrypoint

RUN chmod 0755 /usr/local/sbin/omnibuddy-entrypoint \
    && sed -i 's/\r$//' /usr/local/sbin/omnibuddy-entrypoint /etc/ssh/sshd_config /opt/omnibuddy/worker.mjs \
    && chmod 0755 /opt/omnibuddy/worker.mjs \
    && ln -s /opt/omnibuddy/worker.mjs /usr/local/bin/omnibuddy-worker

EXPOSE 22
ENTRYPOINT ["/usr/local/sbin/omnibuddy-entrypoint"]
