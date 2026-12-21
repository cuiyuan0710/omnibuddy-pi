#!/bin/sh
set -eu
# Only this image-owned bootstrap runs with NET_ADMIN, in the container's own
# network namespace. Do not consult configuration in the mounted user home.
export HOME=/root
nft -f /etc/omnibuddy.nft
if [ -n "$GATEWAY_IPV4" ]; then
  nft add rule inet omnibuddy outbound ip daddr "$GATEWAY_IPV4" reject
fi
export HOME="$SESSION_ROOT"
exec setpriv --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all \
  --reuid=1000 --regid=1000 --clear-groups /usr/local/bin/agent-exec "$@"
