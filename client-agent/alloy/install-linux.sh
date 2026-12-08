#!/usr/bin/env bash
set -euo pipefail

# One-command Grafana Alloy installer for Linux client servers (Debian/Ubuntu & RHEL/Rocky)
# Usage: sudo ./install-linux.sh /path/to/config.alloy

CONFIG_SRC="${1:-./config.alloy}"

if [[ ! -f "$CONFIG_SRC" ]]; then
  echo "ERROR: Alloy config file not found at: $CONFIG_SRC" >&2
  echo "Usage: sudo $0 /path/to/config.alloy" >&2
  exit 1
fi

if [[ "$EUID" -ne 0 ]]; then
  echo "ERROR: Please run as root (sudo)." >&2
  exit 1
fi

install_debian() {
  apt-get update -y
  apt-get install -y gpg wget curl
  mkdir -p /etc/apt/keyrings
  wget -q -O - https://apt.grafana.com/gpg.key | gpg --dearmor | tee /etc/apt/keyrings/grafana.gpg > /dev/null
  echo "deb [signed-by=/etc/apt/keyrings/grafana.gpg] https://apt.grafana.com stable main" | tee /etc/apt/sources.list.d/grafana.list > /dev/null
  apt-get update -y
  apt-get install -y alloy
}

install_rhel() {
  cat <<'EOF' > /etc/yum.repos.d/grafana.repo
[grafana]
name=grafana
baseurl=https://rpm.grafana.com
repo_gpgcheck=1
enabled=1
gpgcheck=1
gpgkey=https://rpm.grafana.com/gpg.key
sslverify=1
sslcacert=/etc/pki/tls/certs/ca-bundle.crt
EOF
  dnf install -y alloy || yum install -y alloy
}

if command -v apt-get >/dev/null 2>&1; then
  install_debian
elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
  install_rhel
else
  echo "Unsupported Linux distro. Download Grafana Alloy binary from https://grafana.com/docs/alloy/latest/set-up/install/binary/" >&2
  exit 1
fi

mkdir -p /etc/alloy
cp "$CONFIG_SRC" /etc/alloy/config.alloy
chmod 600 /etc/alloy/config.alloy
chown alloy:alloy /etc/alloy/config.alloy || true

systemctl daemon-reload
systemctl enable --now alloy
systemctl status alloy --no-pager

echo ""
echo "Grafana Alloy installed and running! Verify outbound pushes with: journalctl -u alloy -f"
