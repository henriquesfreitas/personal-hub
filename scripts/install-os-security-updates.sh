#!/usr/bin/env bash
set -euo pipefail

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Install Automated OS Security Updates & Post-Boot Check
#
# Idempotent root installer (called by scripts/setup-vps.sh and safe to run
# directly on an existing VPS):
#   1. Configures unattended-upgrades for security-only updates + unused kernel
#      and dependency cleanup (disables unattended-upgrades' own reboot so the
#      managed 05:00 UTC wrapper coordinates locks and Telegram failure alerts).
#   2. Installs /etc/cron.d/finance-manager-os-updates at 05:00 UTC (02:00 BRT).
#   3. Installs and enables finance-manager-post-boot-check.service so Docker
#      and all 4 containers are verified after every reboot.
#   4. Ensures docker and containerd start automatically on boot and configures
#      logrotate for /var/log/finance-manager-os-updates.log.
# ══════════════════════════════════════════════════════════════════════════════

if [[ "$EUID" -ne 0 ]]; then
  echo "ERROR: Run this script with sudo: sudo bash scripts/install-os-security-updates.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

if [[ "$PROJECT_DIR" =~ [[:space:]] ]]; then
  echo "ERROR: Project path cannot contain whitespace: $PROJECT_DIR" >&2
  exit 1
fi

SYSTEM_TIMEZONE="$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo UTC)"
case "$SYSTEM_TIMEZONE" in
  UTC|Etc/UTC) ;;
  *)
    echo "ERROR: Expected host timezone to be UTC (found '$SYSTEM_TIMEZONE') so 05:00 UTC aligns with 02:00 America/Sao_Paulo." >&2
    exit 1
    ;;
esac

echo "→ Configuring security-only unattended-upgrades drop-in..."
install -d -m 0755 /etc/apt/apt.conf.d
cat > /etc/apt/apt.conf.d/52-finance-manager-unattended-upgrades <<'EOF'
// Managed by Finance Manager (scripts/install-os-security-updates.sh)
// Keeps Ubuntu's default security-only origins from 50unattended-upgrades,
// cleans up old kernels/unused dependencies, and delegates scheduled 05:00 UTC
// (02:00 BRT) reboots to /etc/cron.d/finance-manager-os-updates for lock
// coordination and Telegram failure alerting.
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "false";
EOF
chmod 0644 /etc/apt/apt.conf.d/52-finance-manager-unattended-upgrades

if command -v systemctl >/dev/null 2>&1; then
  systemctl enable unattended-upgrades >/dev/null 2>&1 || true
  if systemctl list-unit-files containerd.service >/dev/null 2>&1; then
    systemctl enable containerd >/dev/null 2>&1 || true
  fi
  if systemctl list-unit-files docker.service >/dev/null 2>&1; then
    systemctl enable docker >/dev/null 2>&1 || true
  fi
fi

echo "→ Installing daily OS security update cron (05:00 UTC / 02:00 America/Sao_Paulo)..."
cat > /etc/cron.d/finance-manager-os-updates <<EOF
# Managed by Finance Manager (scripts/install-os-security-updates.sh)
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# America/Sao_Paulo is UTC-3: 02:00 BRT becomes 05:00 UTC daily.
0 5 * * * root /bin/bash '${PROJECT_DIR}/scripts/os-security-update.sh' >> /var/log/finance-manager-os-updates.log 2>&1
EOF
chmod 0644 /etc/cron.d/finance-manager-os-updates

echo "→ Installing post-boot Docker health verification service..."
cat > /etc/systemd/system/finance-manager-post-boot-check.service <<EOF
[Unit]
Description=Finance Manager post-boot Docker health verification
After=network-online.target docker.service
Wants=network-online.target docker.service

[Service]
Type=oneshot
WorkingDirectory=${PROJECT_DIR}
ExecStart=/bin/bash ${PROJECT_DIR}/scripts/post-boot-check.sh
TimeoutStartSec=300

[Install]
WantedBy=multi-user.target
EOF
chmod 0644 /etc/systemd/system/finance-manager-post-boot-check.service

systemctl daemon-reload
systemctl enable finance-manager-post-boot-check.service

echo "→ Configuring logrotate for project and OS security update logs..."
install -d -m 0755 /etc/logrotate.d
cat > /etc/logrotate.d/finance-manager <<EOF
${PROJECT_DIR}/*.log /var/log/finance-manager-os-updates.log {
    weekly
    rotate 4
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
EOF
chmod 0644 /etc/logrotate.d/finance-manager

echo "✓ Automated OS security updates (05:00 UTC / 02:00 BRT) and post-boot Docker verification installed."
