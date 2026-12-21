#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
root=$PWD
conf=$root/deploy/cloud
state=$conf/.state
envfile=$conf/.env
umask 077

die() { echo "$*" >&2; exit 1; }
# Host shell variables take precedence in Compose. Pin all deployment inputs to the snapshot.
unset WEB_BIND WEB_PORT WEB_ORIGIN GATEWAY_PORT APISIX_ADMIN_KEY DATA_ROOT ENVIRONMENTS_DIR MANAGER_DIR \
  CLOUD_VERSION AGENT_REPOSITORY AGENT_IMAGE COMPOSE_PROJECT_NAME
usage() {
  cat <<'USAGE'
bash deploy.sh init [http://host:port]     Create or update server configuration
bash deploy.sh install [--disk-quota]      Build and start the shared services
bash deploy.sh upgrade [--disk-quota] [--services-only]
  --disk-quota  Enable 20 GiB kernel quotas. Off by default, retained after successful activation.
                Enabling quotas replaces running Agents, even with --services-only.
bash deploy.sh rollback                   Restore the previous shared release and converge idle Agents
bash deploy.sh status | logs [service] | backup
bash deploy.sh env list | create <userId> <name> | start|stop|rebuild|remove <id>
bash deploy.sh env upgrade|rollback <id|--all>
bash deploy.sh env limits [id]            Verify Agent resources, network and on-disk quota
USAGE
}

# Treat .env as Compose data, never source it as a shell program.
value() { sed -n "s/^$2=//p" "$1" | tail -n 1 | tr -d '\r'; }
# Quota policy belongs to the active release. A generated .env from a failed
# deployment must never opt a server into kernel quotas.
configuration() {
  sed -E 's/\r$//; /^[[:space:]]*$/d; /^CLOUD_VERSION=/d; /^ENVIRONMENT_DISK_(QUOTA|LIMIT_GB)=/d; /^AGENT_IMAGE=omnibuddy\/agent-server:local$/d' "$1"
}
init_config() {
  local origin=$1 bind=127.0.0.1 port=5173 draft=$state/init.env source=$envfile
  if [[ -n $origin ]]; then
    [[ $origin =~ ^http://([a-zA-Z0-9.-]+)(:([0-9]{1,5}))?/?$ ]] || die "Expected http://host:port. Use .env for an external HTTPS proxy."
    port=$((10#${BASH_REMATCH[3]:-80}))
    [[ ${BASH_REMATCH[1],,} == localhost || ${BASH_REMATCH[1]} == 127.0.0.1 ]] || bind=0.0.0.0
    (( port > 0 && port < 65536 )) || die "Invalid port"
  fi
  if [[ ! -f $source ]]; then
    if [[ -f $state/current.env ]]; then
      source=$state/current.env
    elif [[ -f $conf/compose.yaml && -f $root/.env && -n $(value "$root/.env" APISIX_ADMIN_KEY) ]]; then
      source=$root/.env
    else
      source=$conf/.env.example
    fi
  else
    cp "$envfile" "$state/before-init-$(date +%s%N).env"
  fi
  # Normalize Windows line endings; an old hand-written file may lack its final newline.
  configuration "$source" > "$draft"
  if [[ -z $(value "$draft" APISIX_ADMIN_KEY) ]]; then
    local key
    key=$(openssl rand -hex 32)
    sed -i '/^APISIX_ADMIN_KEY=/d' "$draft"
    printf '\nAPISIX_ADMIN_KEY=%s\n' "$key" >> "$draft"
  fi
  if [[ -n $origin ]]; then
    sed -i '/^WEB_BIND=/d; /^WEB_PORT=/d; /^WEB_ORIGIN=/d' "$draft"
    printf '\nWEB_BIND=%s\nWEB_PORT=%s\nWEB_ORIGIN=%s\n' "$bind" "$port" "${origin%/}" >> "$draft"
  fi
  if [[ -z $(value "$draft" ENVIRONMENTS_DIR) && -z $(value "$draft" DATA_ROOT) ]]; then
    printf '\nDATA_ROOT=/data/omnibuddy\n' >> "$draft"
  fi
  sed -i '/^[[:space:]]*$/d' "$draft"
  chmod 600 "$draft"
  mv "$draft" "$envfile"
  echo "Configuration: $envfile"
}

# Each snapshot points to its own code, Compose file and immutable image tags.
# -f deliberately excludes the old hand-written compose.override.yaml.
compose() {
  local snapshot=$1 release file
  shift
  release=$(value "$snapshot" CLOUD_VERSION)
  [[ $release =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || { echo "Invalid release" >&2; return 1; }
  file=$root/releases/$release/deploy/cloud/compose.yaml
  [[ -f $file ]] || { echo "Missing release $release" >&2; return 1; }
  local -a files=(-f "$file")
  if [[ $(value "$snapshot" ENVIRONMENT_DISK_QUOTA) == required ]]; then
    files+=(-f "${file%/*}/compose.quota.yaml")
  fi
  docker compose -p omnibuddy-cloud --env-file "$snapshot" "${files[@]}" "$@"
}
manager() { compose "$state/current.env" exec -T environment-manager node src/cli.ts "$@"; }
require_current() { [[ -f $state/current.env ]] || die "Run install or upgrade first."; }
prepare_release() {
  local next=$1 version data base container mounted repository
  local -a missing=()
  version=$(value "$next" CLOUD_VERSION)
  compose "$next" --profile images config --quiet
  [[ -s $root/releases/$version/apps/web/dist/index.html ]] || die "Missing Web assets for $version"
  [[ -z $(value "$next" AGENT_IMAGE) ]] || die "Use AGENT_REPOSITORY without a tag. The release supplies the version."
  data=$(value "$next" ENVIRONMENTS_DIR)
  if [[ -z $data ]]; then
    base=$(value "$next" DATA_ROOT)
    [[ -n $base ]] || die "Set DATA_ROOT or ENVIRONMENTS_DIR"
    data=${base%/}/environments
  fi
  [[ $data == /* ]] || die "Use an absolute data path"
  container=$(compose "$next" ps -a -q environment-manager)
  if [[ -n $container ]]; then
    mounted=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/environments"}}{{.Source}}{{end}}{{end}}' "$container")
    [[ -n $mounted && $(realpath -m "$data") == "$(realpath -m "$mounted")" ]] || die "Data path differs from the existing mount $mounted"
  fi
  mkdir -p "$data"
  local mode filesystem mount_options
  mode=$(value "$next" ENVIRONMENT_DISK_QUOTA)
  case $mode in
    disabled) echo "Disk quota: disabled" ;;
    required)
      echo "Disk quota: required (20 GiB per environment)"
      read -r filesystem mount_options < <(findmnt --noheadings --raw --output FSTYPE,OPTIONS --target "$data") \
        || die "Cannot inspect the filesystem containing $data. Install util-linux and check the data path."
      [[ $filesystem == xfs || $filesystem == ext4 ]] \
        || die "The 20 GiB hard limit requires XFS or ext4 project quotas. Found $filesystem at $data."
      [[ ",$mount_options," == *,pquota,* || ",$mount_options," == *,prjquota,* ]] \
        || die "Missing project quotas on $data. Enable XFS pquota or ext4 prjquota before using --disk-quota."
      ;;
    *) die "Invalid disk quota policy in deployment snapshot." ;;
  esac
  # Reuse a release's images for retries, Origin changes and rollbacks.
  repository=$(value "$next" AGENT_REPOSITORY)
  docker image inspect "${repository:-omnibuddy/agent-server}:$version" >/dev/null 2>&1 || missing+=(agent-server)
  docker image inspect "omnibuddy/environment-manager:$version" >/dev/null 2>&1 || missing+=(environment-manager)
  if (( ${#missing[@]} )); then
    compose "$next" --profile images build "${missing[@]}"
  fi
  # Check the real kernel and both images before replacing any running service.
  local agent="${repository:-omnibuddy/agent-server}:$version"
  if [[ $mode == required ]]; then
    docker run --rm --network none --read-only --cap-add SYS_ADMIN \
      --mount "type=bind,src=$data,dst=/data/environments,readonly" \
      --entrypoint quota-check "omnibuddy/environment-manager:$version" /data/environments \
      || die "Project quota preflight failed. Check the kernel, project enforcement and Docker permissions."
  fi
  [[ $(docker image inspect -f '{{index .Config.Labels "omnibuddy.isolation"}}' "$agent") == 1 ]] \
    || die "Agent image does not provide network isolation."
  docker run --rm --network none --read-only --cpus 2 --memory 2g --memory-swap 2g \
    --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777 --cap-drop ALL --cap-add NET_ADMIN \
    --cap-add SETUID --cap-add SETGID --cap-add SETPCAP --security-opt no-new-privileges:true \
    -e SESSION_ROOT=/tmp -e GATEWAY_IPV4=203.0.113.1 "$agent" \
    node -e 'if (process.getuid() !== 1000 || process.getgid() !== 1000) process.exit(1)' \
    || die "Agent isolation preflight failed. Check nftables, seccomp and cgroup support."
}

can_restore() {
  [[ -f $1 && $(value "$1" ENVIRONMENT_DISK_QUOTA) =~ ^(required|disabled)$ ]]
}

activate() {
  local next=$state/next.env
  configuration "$1" > "$next"
  printf '\nCLOUD_VERSION=%s\nENVIRONMENT_DISK_QUOTA=%s\n' "$2" "$3" >> "$next"
  prepare_release "$next"
  if ! compose "$next" up --no-build -d --wait --wait-timeout 150 environment-manager web; then
    if can_restore "$state/current.env"; then
      echo "Service startup failed. Restoring the previously active services." >&2
      compose "$state/current.env" up --no-build -d --wait --wait-timeout 150 environment-manager web \
        || die "Previous services also failed to start. Check bash deploy.sh logs."
    fi
    die "Release was not activated."
  fi
  # A change in quota policy alone must not consume the previous code release.
  if can_restore "$state/current.env" && ! cmp -s \
      <(sed '/^ENVIRONMENT_DISK_QUOTA=/d' "$state/current.env") <(sed '/^ENVIRONMENT_DISK_QUOTA=/d' "$next"); then
    cp "$state/current.env" "$state/previous.env"
  fi
  mv "$next" "$state/current.env"
  echo "Active release $(value "$state/current.env" CLOUD_VERSION)  $(value "$state/current.env" WEB_ORIGIN)"
}

case ${1:-help} in
  help|--help|-h) usage; exit 0 ;;
  init|install|upgrade|rollback|backup|status|logs|env) ;;
  *) usage; exit 1 ;;
esac
[[ -f $conf/VERSION ]] || die "Run the deploy.sh from the extracted cloud package."
mkdir -p "$state"
chmod 700 "$state"
action=$1
shift
case $action in
  init|install|upgrade|rollback|backup|env)
    exec 9>"$state/lock"
    flock -n 9 || die "Another deployment is in progress."
    ;;
esac

# Only a successful deployment can carry an opt-in across upgrades and rollbacks.
mode=disabled
if [[ -f $state/current.env && $(value "$state/current.env" ENVIRONMENT_DISK_QUOTA) == required ]]; then
  mode=required
fi

case $action in
  init) [[ $# -le 1 ]] || die "Unexpected arguments"; init_config "${1:-}" ;;
  install|upgrade)
    services_only=false
    for option in "$@"; do
      case "$option" in
        --disk-quota) mode=required ;;
        --services-only)
          [[ $action == upgrade ]] || die "Use --services-only with upgrade."
          services_only=true ;;
        *) die "Unexpected argument $option" ;;
      esac
    done
    if [[ ! -s $envfile || -z $(value "$envfile" APISIX_ADMIN_KEY) || -n $(value "$envfile" ENVIRONMENT_DISK_QUOTA) ]]; then
      init_config ""
    fi
    origin=$(value "$envfile" WEB_ORIGIN)
    [[ $origin =~ ^https?://[^/?#@[:space:]]+/?$ ]] || die "Run bash deploy.sh init http://host:port first."
    version=$(tr -d '\r\n' < "$conf/VERSION")
    activate "$envfile" "$version" "$mode"
    if [[ $action == upgrade && $services_only == false ]]; then manager upgrade --all; fi
    ;;
  rollback)
    [[ $# == 0 ]] || die "Unexpected arguments"
    require_current
    can_restore "$state/previous.env" || die "No previous release with the required isolation policy."
    activate "$state/previous.env" "$(value "$state/previous.env" CLOUD_VERSION)" "$mode"
    configuration "$state/current.env" > "$envfile"
    manager upgrade --all
    ;;
  status)
    require_current
    echo "Release $(value "$state/current.env" CLOUD_VERSION)  $(value "$state/current.env" WEB_ORIGIN)"
    echo "Disk quota: $(value "$state/current.env" ENVIRONMENT_DISK_QUOTA)"
    compose "$state/current.env" ps
    manager list
    ;;
  logs) require_current; compose "$state/current.env" logs --tail 100 "$@" ;;
  env) require_current; manager "$@" ;;
  backup)
    require_current
    archive=$state/deployment-$(date +%Y%m%d-%H%M%S).tar.gz
    release=$(value "$state/current.env" CLOUD_VERSION)
    # The last extracted VERSION may differ from the active one after a rollback.
    mkdir -p "$state/backup/deploy/cloud"
    printf '%s\n' "$release" > "$state/backup/deploy/cloud/VERSION"
    configuration "$state/current.env" > "$state/backup/deploy/cloud/.env"
    tar -czf "$archive" deploy.sh deploy/cloud/.state/current.env deploy/cloud/.env.example \
      "releases/$release" -C "$state/backup" deploy/cloud/.env deploy/cloud/VERSION
    echo "Deployment and configuration only (contains secrets, excludes user data): $archive"
    ;;
esac
