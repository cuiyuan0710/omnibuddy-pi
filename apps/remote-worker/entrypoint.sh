#!/bin/sh
set -eu

data_dir=/var/lib/omnibuddy
host_key_store_dir="$data_dir/ssh-host-keys"
host_key_runtime_dir=/run/omnibuddy/ssh-host-keys
authorized_keys_source=${OMNIBUDDY_AUTHORIZED_KEYS_FILE:-/run/omnibuddy/authorized_keys}
authorized_keys_target=/home/omnibuddy/.ssh/authorized_keys
authorized_keys_runtime=/run/omnibuddy/authorized_keys.runtime
client_public_key=${OMNIBUDDY_SSH_PUBLIC_KEY:-}
password=${OMNIBUDDY_SSH_PASSWORD:-}

mkdir -p "$host_key_store_dir" "$host_key_runtime_dir" "$data_dir/agent" "$data_dir/attachments" /home/omnibuddy/.ssh /run/sshd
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
password_auth_enabled=no
if [ -n "$password_file" ]; then
  if [ ! -s "$password_file" ]; then
    echo "Configured SSH password file is missing or empty" >&2
    exit 1
  fi
  if [ -z "$password" ]; then password=$(tr -d '\r' < "$password_file"); fi
fi

: > "$authorized_keys_runtime"
if [ -f "$authorized_keys_source" ] && [ -s "$authorized_keys_source" ]; then
  tr -d '\r' < "$authorized_keys_source" > "$authorized_keys_runtime"
fi
if [ -n "$client_public_key" ]; then
  if printf '%s' "$client_public_key" | grep -q 'PRIVATE KEY'; then
    echo "OMNIBUDDY_SSH_PUBLIC_KEY must contain a public key, never a private key" >&2
    exit 1
  fi
  printf '\n%s\n' "$client_public_key" | tr -d '\r' >> "$authorized_keys_runtime"
fi
if [ ! -s "$authorized_keys_runtime" ] && [ -z "$password" ]; then
  echo "Provide OMNIBUDDY_SSH_PUBLIC_KEY, OMNIBUDDY_SSH_PASSWORD, or an authorized_keys file" >&2
  exit 1
fi
install -o omnibuddy -g omnibuddy -m 0600 "$authorized_keys_runtime" "$authorized_keys_target"
rm -f "$authorized_keys_runtime"
chown omnibuddy:omnibuddy /home/omnibuddy/.ssh
chmod 0700 /home/omnibuddy/.ssh
chown omnibuddy:omnibuddy "$data_dir/agent" "$data_dir/attachments" /workspaces

if [ -n "$password" ]; then
  case "$password" in
    *:*) echo "SSH password cannot contain a colon" >&2; exit 1 ;;
  esac
  if printf '%s' "$password" | grep -q '[[:cntrl:]]'; then
    echo "SSH password cannot contain control characters" >&2
    exit 1
  fi
  printf 'omnibuddy:%s\n' "$password" | chpasswd
  password_auth_enabled=yes
  unset password
fi

# Build the effective configuration in the container's ephemeral /run tree.
# This avoids modifying the image layer, so changing or removing the password
# file takes effect cleanly on the next restart.
runtime_sshd_config=/run/omnibuddy/sshd_config
if [ "$password_auth_enabled" = yes ]; then
  sed 's/^PasswordAuthentication no$/PasswordAuthentication yes/' /etc/ssh/sshd_config > "$runtime_sshd_config"
else
  cp /etc/ssh/sshd_config "$runtime_sshd_config"
fi
chmod 0644 "$runtime_sshd_config"

exec /usr/sbin/sshd -D -e -f "$runtime_sshd_config"
