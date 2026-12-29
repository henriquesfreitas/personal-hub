#!/usr/bin/env bash
set -euo pipefail

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Self-Signed SSL for IP-only deployment
# Use when no domain is available. Browser shows a warning once, but traffic
# is encrypted (credentials/cookies protected in transit).
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

cd "$PROJECT_DIR"

if [[ ! -f .env ]]; then
  echo "ERROR: .env file not found." >&2
  exit 1
fi
chmod 600 .env

set -a
# shellcheck disable=SC1091
source .env
set +a

IP="${DOMAIN:-}"
if [[ -z "$IP" ]]; then
  echo "ERROR: DOMAIN not set in .env. Set DOMAIN to your VPS public IP before running self-signed SSL setup." >&2
  exit 1
fi
if [[ ! "$IP" =~ ^[A-Za-z0-9]([A-Za-z0-9.:-]*[A-Za-z0-9])?$ ]]; then
  echo "ERROR: DOMAIN '$IP' contains invalid characters. Expected an IP address or hostname." >&2
  exit 1
fi

COMPOSE=(docker compose --env-file .env -f docker-compose.prod.yml)

echo ""
echo "══════════════════════════════════════════════════════════════"
echo "  Self-Signed SSL Setup for IP: $IP"
echo "══════════════════════════════════════════════════════════════"

SSL_DIR="$PROJECT_DIR/nginx/ssl"
mkdir -p "$SSL_DIR"

echo "→ Generating self-signed certificate..."
openssl req -x509 -nodes -days 825 -sha256 \
  -newkey rsa:4096 \
  -keyout "$SSL_DIR/privkey.pem" \
  -out "$SSL_DIR/fullchain.pem" \
  -subj "/C=BR/ST=SP/L=SP/O=Finance Manager/CN=$IP" \
  -addext "subjectAltName=IP:$IP"

chmod 600 "$SSL_DIR/privkey.pem"

echo "→ Writing nginx HTTPS config..."
cat > nginx/conf.d/default.conf <<'NGINXEOF'
# Drop requests with unexpected Host headers
server {
    listen 80 default_server;
    server_name _;
    return 444;
}

# Redirect HTTP to HTTPS for the configured IP only
server {
    listen 80;
    server_name DOMAIN_PLACEHOLDER;

    location / {
        return 301 https://DOMAIN_PLACEHOLDER$request_uri;
    }
}

# HTTPS server (self-signed)
server {
    listen 443 ssl;
    http2 on;
    server_name DOMAIN_PLACEHOLDER;
    limit_conn conn_per_ip 50;

    resolver 127.0.0.11 valid=10s;

    ssl_certificate /etc/nginx/ssl/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/privkey.pem;

    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;

    # Hide upstream copies of headers managed below so responses emit one
    # consistent value across /, /api/, /health, and /news/feed.
    proxy_hide_header X-Frame-Options;
    proxy_hide_header X-Content-Type-Options;
    proxy_hide_header Referrer-Policy;
    proxy_hide_header Permissions-Policy;

    # Security headers
    add_header X-Frame-Options "DENY" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;

    # API proxy — rate limited
    location /api/auth/login {
        limit_req zone=login burst=3 nodelay;
        set $backend_server server:3000;
        proxy_pass http://$backend_server;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /api/ {
        limit_req zone=api burst=80 delay=30;
        set $backend_server server:3000;
        proxy_pass http://$backend_server;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }

    # Health check
    location /health {
        limit_req zone=general burst=20 nodelay;
        set $backend_server server:3000;
        proxy_pass http://$backend_server;
        proxy_set_header Host $host;
    }

    # RSS feed endpoints (/news/feed and /news/feed/:source) — scoped so the
    # client SPA's /news page (location /) still reaches the client container.
    location ~ ^/news/feed(/|$) {
        limit_req zone=news_feed burst=10 nodelay;
        set $backend_server server:3000;
        proxy_pass http://$backend_server;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Static frontend
    location / {
        limit_req zone=general burst=60 delay=20;
        set $backend_client client:80;
        proxy_pass http://$backend_client;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
NGINXEOF

sed -i "s/DOMAIN_PLACEHOLDER/$IP/g" nginx/conf.d/default.conf

"${COMPOSE[@]}" up -d --no-deps nginx
"${COMPOSE[@]}" exec -T nginx nginx -t
"${COMPOSE[@]}" exec -T nginx nginx -s reload

echo ""
echo "══════════════════════════════════════════════════════════════"
echo "  ✓ Self-signed SSL ready!"
echo "  → Certificate: $SSL_DIR/fullchain.pem"
echo "  → Key: $SSL_DIR/privkey.pem"
echo ""
echo "  Nginx has been reloaded without stopping the database or app containers."
echo "  Access: https://$IP"
echo "  (Browser will warn about self-signed cert — accept once)"
echo "══════════════════════════════════════════════════════════════"
