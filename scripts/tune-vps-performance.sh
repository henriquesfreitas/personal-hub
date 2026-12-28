#!/usr/bin/env bash
set -euo pipefail

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Reusable VPS Performance & Reliability Tuning
#
# Idempotent root script (called by scripts/setup-vps.sh and safe to run
# directly on an existing or replacement VPS):
#   1. Configures /etc/docker/daemon.json with BuildKit GC (3GB keep / 5GB max)
#      and default json-file log rotation (10m x 3).
#   2. Enables Linux TCP BBR congestion control (fq + bbr) and vm.swappiness=10.
#   3. Caps systemd-journald disk usage to 200M and vacuums existing journals.
#   4. Installs & activates zram compressed RAM swap (zstd, priority 100) via
#      systemd-zram-generator so bursts avoid slow disk swap thrashing.
#   5. Safely disables unused host daemons (ModemManager, fwupd, udisks2; plus
#      rsyslog when Fail2ban uses systemd, and iscsid/multipathd only when no
#      active iSCSI sessions or multipath devices exist).
#
# Options:
#   --prune   Also prune unused Docker images and BuildKit cache (>3GB).
# ══════════════════════════════════════════════════════════════════════════════

if [[ "$EUID" -ne 0 ]]; then
  echo "ERROR: Run this script with sudo: sudo bash scripts/tune-vps-performance.sh [--prune]" >&2
  exit 1
fi

DO_PRUNE=0
while (($# > 0)); do
  case "$1" in
    --prune)
      DO_PRUNE=1
      shift
      ;;
    -h|--help)
      echo "Usage: sudo bash scripts/tune-vps-performance.sh [--prune]"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

echo "══════════════════════════════════════════════════════════════"
echo "  Finance Manager — VPS Performance & Reliability Tuning"
echo "══════════════════════════════════════════════════════════════"

# ── 1. Docker daemon BuildKit GC & default log rotation ──────────────────────
echo "→ Configuring /etc/docker/daemon.json (BuildKit GC & log rotation)..."
install -d -m 0755 /etc/docker
docker_changed="$(python3 - <<'PY'
import json
from pathlib import Path

path = Path("/etc/docker/daemon.json")
current = {}
if path.exists() and path.read_text(encoding="utf-8").strip():
    current = json.loads(path.read_text(encoding="utf-8"))

updated = json.loads(json.dumps(current))
updated.setdefault("log-driver", "json-file")
log_opts = updated.setdefault("log-opts", {})
log_opts.setdefault("max-size", "10m")
log_opts.setdefault("max-file", "3")

builder = updated.setdefault("builder", {})
gc = builder.setdefault("gc", {})
gc["enabled"] = True
gc["defaultKeepStorage"] = "3GB"
gc["policy"] = [
    {"keepStorage": "3GB", "filter": ["unused-for=48h"]},
    {"keepStorage": "5GB", "all": True},
]

if updated != current:
    path.write_text(json.dumps(updated, indent=2) + "\n", encoding="utf-8")
    print("changed")
else:
    print("unchanged")
PY
)"
chmod 0644 /etc/docker/daemon.json

if [[ "$docker_changed" == "changed" ]] && systemctl is-active --quiet docker 2>/dev/null; then
  echo "→ Reloading/restarting Docker daemon to apply /etc/docker/daemon.json..."
  systemctl restart docker
fi

# ── 2. Kernel TCP BBR + swappiness ───────────────────────────────────────────
echo "→ Configuring sysctl (TCP BBR + vm.swappiness=10)..."
bbr_available=0
if modprobe tcp_bbr 2>/dev/null || grep -qw bbr /proc/sys/net/ipv4/tcp_available_congestion_control 2>/dev/null; then
  bbr_available=1
  install -d -m 0755 /etc/modules-load.d
  printf 'tcp_bbr\n' > /etc/modules-load.d/bbr.conf
  chmod 0644 /etc/modules-load.d/bbr.conf
fi

install -d -m 0755 /etc/sysctl.d
{
  printf 'vm.swappiness=10\n'
  if [[ "$bbr_available" -eq 1 ]]; then
    printf 'net.core.default_qdisc=fq\n'
    printf 'net.ipv4.tcp_congestion_control=bbr\n'
  fi
} > /etc/sysctl.d/99-finance-manager.conf
chmod 0644 /etc/sysctl.d/99-finance-manager.conf
sysctl --system >/dev/null

# ── 3. Journald cap (200M) + immediate vacuum ────────────────────────────────
echo "→ Configuring journald cap (200M) and vacuuming old journals..."
install -d -m 0755 /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/finance-manager.conf <<'EOF'
[Journal]
SystemMaxUse=200M
EOF
chmod 0644 /etc/systemd/journald.conf.d/finance-manager.conf
systemctl restart systemd-journald || true
journalctl --vacuum-size=200M || true

# ── 4. zram compressed RAM swap (priority 100 > disk swapfile) ───────────────
echo "→ Configuring zram compressed swap (systemd-zram-generator)..."
if ! dpkg -s systemd-zram-generator >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y systemd-zram-generator
fi

cat > /etc/systemd/zram-generator.conf <<'EOF'
[zram0]
zram-size = min(ram / 2, 512)
compression-algorithm = zstd
swap-priority = 100
EOF
chmod 0644 /etc/systemd/zram-generator.conf
systemctl daemon-reload
systemctl start systemd-zram-setup@zram0.service || true

# ── 5. Safely disable unneeded background daemons to free RAM ────────────────
echo "→ Disabling unused background daemons..."
disable_if_present() {
  local unit="$1"
  if systemctl list-unit-files "$unit" >/dev/null 2>&1; then
    systemctl disable --now "$unit" >/dev/null 2>&1 || true
  fi
}

for unit in ModemManager.service fwupd.service fwupd-refresh.timer udisks2.service; do
  disable_if_present "$unit"
done

# Only disable rsyslog when Fail2ban reads directly from systemd journald.
if [[ -f /etc/fail2ban/jail.local ]] && grep -Eq '^[[:space:]]*backend[[:space:]]*=[[:space:]]*systemd' /etc/fail2ban/jail.local; then
  disable_if_present rsyslog.service
  disable_if_present syslog.socket
fi

# Only disable iSCSI if no active iSCSI sessions are attached.
if command -v iscsiadm >/dev/null 2>&1; then
  if ! iscsiadm -m session >/dev/null 2>&1; then
    disable_if_present iscsid.service
    disable_if_present iscsid.socket
    disable_if_present open-iscsi.service
  else
    echo "  Keeping iscsid (active iSCSI session detected)."
  fi
else
  disable_if_present iscsid.service
  disable_if_present iscsid.socket
fi

# Only disable multipathd if no active multipath devices exist.
if command -v multipath >/dev/null 2>&1; then
  if [[ -z "$(multipath -ll 2>/dev/null | tr -d '[:space:]')" ]]; then
    disable_if_present multipathd.service
    disable_if_present multipathd.socket
  else
    echo "  Keeping multipathd (active multipath device detected)."
  fi
else
  disable_if_present multipathd.service
  disable_if_present multipathd.socket
fi

# ── 6. Optional immediate Docker image & build-cache cleanup ─────────────────
if [[ "$DO_PRUNE" -eq 1 ]] && command -v docker >/dev/null 2>&1; then
  echo "→ Pruning unused Docker images and BuildKit cache (keeping 3GB)..."
  docker image prune -f || true
  docker builder prune -af --keep-storage=3GB || true
fi

echo ""
echo "✓ VPS performance tuning complete!"
echo "  TCP congestion control: $(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo unknown)"
echo "  Active swap devices:"
swapon --show || true
echo "  Journal disk usage:     $(journalctl --disk-usage 2>/dev/null || echo unknown)"
echo "  Root disk usage:        $(df -h / | awk 'NR==2 {print $3 " / " $2 " (" $5 ")"}')"
