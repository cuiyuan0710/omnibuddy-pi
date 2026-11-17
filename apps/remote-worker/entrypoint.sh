#!/bin/sh
set -eu

data_dir=/var/lib/omnibuddy
host_key_store_dir="$data_dir/ssh-host-keys"
host_key_runtime_dir=/run/omnibuddy/ssh-host-keys
authorized_keys_source=${OMNIBUDDY_AUTHORIZED_KEYS_FILE:-/run/omnibuddy/authorized_keys}
authorized_keys_target=/home/omnibuddy/.ssh/authorized_keys

mkdir -p "$host_key_store_dir" "$host_key_runtime_dir" "$data_dir/agent" /home/omnibuddy/.ssh /run/sshd
chmod 0700 "$host_key_store_dir" 2>/dev/null || true
if [ ! -s "$host_key_store_dir/ssh_host_ed25519_key" ]; then
  ssh-keygen -q -t ed25519 -N '' -f "$host_key_store_dir/ssh_host_ed25519_key"
fi
# Windows bind mounts can report permissive Unix modes that sshd rejects. Keep
# the stable key in the data mount, but give sshd a protected Linux-local copy.
# Windows filesystems may also store this generated PEM-style text with CRLF;
# normalize line endings before OpenSSH parses the runtime copy.
tr -d '\r' < "$host_key_store_dir/ssh_host_ed25519_key" > "$host_key_runtime_dir/ssh_host_ed25519_key"
chown root:root "$host_key_runtime_dir/ssh_host_ed25519_key"
chmod 0600 "$host_key_runtime_dir/ssh_host_ed25519_key"
if ! ssh-keygen -y -f "$host_key_runtime_dir/ssh_host_ed25519_key" > "$host_key_runtime_dir/ssh_host_ed25519_key.pub"; then
  echo "Stored SSH host key is invalid; refusing to replace it automatically" >&2
  exit 1
fi
chown root:root "$host_key_runtime_dir/ssh_host_ed25519_key.pub"
chmod 0644 "$host_key_runtime_dir/ssh_host_ed25519_key.pub"

password_file=${OMNIBUDDY_SSH_PASSWORD_FILE:-}
if [ ! -s "$authorized_keys_source" ] && [ -z "$password_file" ]; then
  echo "Missing authorized public keys at $authorized_keys_source" >&2
  exit 1
fi
if [ -s "$authorized_keys_source" ]; then
  install -o omnibuddy -g omnibuddy -m 0600 "$authorized_keys_source" "$authorized_keys_target"
else
  : > "$authorized_keys_target"
  chown omnibuddy:omnibuddy "$authorized_keys_target"
  chmod 0600 "$authorized_keys_target"
fi
chown omnibuddy:omnibuddy /home/omnibuddy/.ssh
chmod 0700 /home/omnibuddy/.ssh
chown omnibuddy:omnibuddy "$data_dir/agent" /workspaces

if [ -n "$password_file" ]; then
  if [ ! -s "$password_file" ]; then
    echo "Configured SSH password file is missing or empty" >&2
    exit 1
  fi
  password=$(tr -d '\r' < "$password_file")
  case "$password" in
    *:*) echo "SSH password cannot contain a colon" >&2; exit 1 ;;
  esac
  if printf '%s' "$password" | grep -q '[[:cntrl:]]'; then
    echo "SSH password cannot contain control characters" >&2
    exit 1
  fi
  printf 'omnibuddy:%s\n' "$password" | chpasswd
  unset password
  sed -i 's/^PasswordAuthentication no$/PasswordAuthentication yes/' /etc/ssh/sshd_config
fi

exec /usr/sbin/sshd -D -e
