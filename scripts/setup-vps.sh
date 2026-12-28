#!/usr/bin/env bash
set -euo pipefail

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — VPS Initial Setup (Ubuntu 24.04 / Debian-based VPS)
# Run this ONCE on a fresh VPS to configure security, Docker, rclone, and logs.
# Execute as: sudo bash scripts/setup-vps.sh
# ══════════════════════════════════════════════════════════════════════════════

if [[ "$EUID" -ne 0 ]]; then
  echo "ERROR: Run this script with sudo: sudo bash scripts/setup-vps.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
TARGET_USER="${VPS_USER:-${SUDO_USER:-}}"

if [[ -z "$TARGET_USER" || "$TARGET_USER" == "root" ]]; then
  if id -u ubuntu >/dev/null 2>&1; then
    TARGET_USER="ubuntu"
  else
    echo "ERROR: Could not detect a non-root VPS user. Run via sudo from your user account or pass VPS_USER=<user>." >&2
    exit 1
  fi
fi

if ! id -u "$TARGET_USER" >/dev/null 2>&1; then
  echo "ERROR: Target user '$TARGET_USER' does not exist." >&2
  exit 1
fi

TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"

echo "══════════════════════════════════════════════════════════════"
echo "  VPS Security & Environment Setup (user: $TARGET_USER)"
echo "══════════════════════════════════════════════════════════════"

# ── System updates & base prerequisites ───────────────────────────────────────
echo "→ Updating system packages and installing prerequisites..."
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get upgrade -y
apt-get install -y \
  ca-certificates \
  cron \
  curl \
  fail2ban \
  git \
  logrotate \
  python3 \
  ufw \
  unattended-upgrades

# ── Host timezone (required by managed UTC cron schedules) ────────────────────
echo "→ Setting host timezone to UTC..."
if command -v timedatectl >/dev/null 2>&1; then
  timedatectl set-timezone UTC
else
  ln -sf /usr/share/zoneinfo/UTC /etc/localtime
  echo "UTC" > /etc/timezone
fi

# ── Firewall (UFW) ────────────────────────────────────────────────────────────
echo "→ Configuring firewall (UFW)..."
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp    # SSH
ufw allow 80/tcp    # HTTP (redirect to HTTPS + ACME challenge)
ufw allow 443/tcp   # HTTPS

ufw --force enable
ufw status verbose

# ── Disable unnecessary network listeners (rpcbind) ───────────────────────────
if systemctl list-unit-files rpcbind.socket >/dev/null 2>&1 || systemctl list-unit-files rpcbind.service >/dev/null 2>&1; then
  echo "→ Disabling unused rpcbind service..."
  systemctl disable --now rpcbind.service rpcbind.socket >/dev/null 2>&1 || true
fi

# ── Fail2ban ──────────────────────────────────────────────────────────────────
echo "→ Configuring fail2ban..."
# Ubuntu 24.04 logs SSH via systemd journald (rsyslog may be absent on minimal images).
cat > /etc/fail2ban/jail.local <<'EOF'
[DEFAULT]
bantime = 3600
bantime.increment = true
bantime.factor = 2
bantime.maxtime = 604800
findtime = 600
maxretry = 5

[sshd]
enabled = true
port = ssh
backend = systemd
maxretry = 3
bantime = 7200
EOF

fail2ban-client -t
systemctl enable fail2ban
systemctl restart fail2ban

# ── SSH hardening ─────────────────────────────────────────────────────────────
echo "→ Hardening SSH..."
AUTH_KEYS_FILE="${TARGET_HOME}/.ssh/authorized_keys"
install -d -m 0755 /etc/ssh/sshd_config.d
if [[ -s "$AUTH_KEYS_FILE" ]]; then
  # Ubuntu cloud images may define SSH settings in an included cloud-init file;
  # an early drop-in reliably overrides those defaults on a fresh VPS.
  cat > /etc/ssh/sshd_config.d/00-finance-manager.conf <<EOF
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
PubkeyAuthentication yes
X11Forwarding no
MaxAuthTries 3
LoginGraceTime 30
ClientAliveInterval 300
ClientAliveCountMax 2
AllowUsers ${TARGET_USER}
EOF
  chmod 0644 /etc/ssh/sshd_config.d/00-finance-manager.conf
  sshd -t
  if systemctl list-unit-files ssh.service >/dev/null 2>&1 && systemctl is-active --quiet ssh; then
    systemctl reload ssh
  elif systemctl list-unit-files sshd.service >/dev/null 2>&1 && systemctl is-active --quiet sshd; then
    systemctl reload sshd
  fi
else
  echo "⚠ WARNING: $AUTH_KEYS_FILE is missing or empty."
  echo "  Skipping SSH hardening to avoid locking you out."
  echo "  Add your SSH public key to $AUTH_KEYS_FILE and re-apply SSH hardening manually."
fi

# ── Docker & Compose plugin ───────────────────────────────────────────────────
if ! command -v docker >/dev/null 2>&1; then
  echo "→ Installing Docker..."
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
else
  echo "→ Docker already installed."
fi

usermod -aG docker "$TARGET_USER"

if ! docker compose version >/dev/null 2>&1; then
  echo "→ Installing Docker Compose plugin..."
  apt-get install -y docker-compose-plugin
else
  echo "→ Docker Compose already installed."
fi

# ── rclone (for Cloudflare R2 backups & restores) ─────────────────────────────
if ! command -v rclone >/dev/null 2>&1; then
  echo "→ Installing rclone..."
  curl -fsSL https://rclone.org/install.sh | bash
else
  echo "→ rclone already installed."
fi

# ── Automatic security updates & scheduled 02:00 BRT reboot + boot check ──────
echo "→ Enabling automatic security updates, 02:00 BRT reboot check, and post-boot Docker verification..."
dpkg-reconfigure -f noninteractive unattended-upgrades
bash "$SCRIPT_DIR/install-os-security-updates.sh"

# ── Swap file (important on 1-2 GB RAM VPS tiers) ─────────────────────────────
if [[ ! -f /swapfile ]]; then
  echo "→ Creating 2GB swap file..."
  if ! fallocate -l 2G /swapfile 2>/dev/null; then
    dd if=/dev/zero of=/swapfile bs=1M count=2048 status=progress
  fi
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
else
  echo "→ Swap already configured."
fi

install -d -m 0755 /etc/sysctl.d
cat > /etc/sysctl.d/99-finance-manager.conf <<'EOF'
vm.swappiness=10
EOF
sysctl --system >/dev/null

# ── Log caps (journald; logrotate is configured by install-os-security-updates.sh) ──
echo "→ Configuring journald size limits..."
install -d -m 0755 /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/finance-manager.conf <<'EOF'
[Journal]
SystemMaxUse=500M
EOF
systemctl restart systemd-journald || true

systemctl enable --now cron

echo ""
echo "══════════════════════════════════════════════════════════════"
echo "  ✓ VPS setup complete!"
echo ""
echo "  Next steps:"
echo "  1. Log out and back in as '${TARGET_USER}' so Docker group access takes effect"
echo "  2. Copy .env.production.example to .env (chmod 600 .env) and fill in values"
echo "  3. Configure rclone remote 'r2' (or copy ~/.config/rclone/rclone.conf)"
echo "  4. Run the guided bootstrap:  bash scripts/bootstrap-vps.sh"
echo "     (or run manually: deploy.sh -> restore-db.sh -> setup-ssl.sh -> setup-prod-config.sh -> verify-prod.sh)"
echo "══════════════════════════════════════════════════════════════"
