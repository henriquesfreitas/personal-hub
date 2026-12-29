#!/usr/bin/env bash
set -euo pipefail

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — SSL Setup (Let's Encrypt via Certbot)
# Run AFTER DNS is pointing to the VPS IP and ports 80/443 are open.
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

if [[ -z "${DOMAIN:-}" ]]; then
  echo "ERROR: DOMAIN not set in .env" >&2
  exit 1
fi
if [[ ! "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then
  echo "ERROR: DOMAIN '$DOMAIN' contains invalid characters. Expected a hostname or IP address." >&2
  exit 1
fi

EMAIL="${CERTBOT_EMAIL:-}"
if [[ -z "$EMAIL" ]]; then
  read -r -p "Enter email for Let's Encrypt notifications: " EMAIL
fi

if [[ -z "$EMAIL" ]]; then
  echo "ERROR: A Let's Encrypt notification email is required." >&2
  exit 1
fi

COMPOSE=(docker compose --env-file .env -f docker-compose.prod.yml)
NGINX_CONF="nginx/conf.d/default.conf"
BACKUP_CONF="$(mktemp)"
CERT_APPLIED=0

if [[ -f "$NGINX_CONF" ]]; then
  cp "$NGINX_CONF" "$BACKUP_CONF"
fi

restore_nginx_on_failure() {
  local exit_code=$?
  if [[ "$CERT_APPLIED" -eq 0 && -s "$BACKUP_CONF" ]]; then
    echo "⚠ SSL setup failed; restoring previous Nginx configuration..." >&2
    cp "$BACKUP_CONF" "$NGINX_CONF"
    "${COMPOSE[@]}" exec -T nginx nginx -s reload >/dev/null 2>&1 || true
  fi
  rm -f "$BACKUP_CONF"
  exit "$exit_code"
}
trap restore_nginx_on_failure EXIT

echo ""
echo "══════════════════════════════════════════════════════════════"
echo "  SSL Setup for: $DOMAIN"
echo "══════════════════════════════════════════════════════════════"

mkdir -p certbot/www certbot/conf

# Step 1: Serve ACME webroot challenge over HTTP
echo "→ Configuring Nginx for ACME challenge..."
cat > "$NGINX_CONF" <<EOF
server {
    listen 80;
    server_name $DOMAIN;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 200 'SSL setup in progress...';
        add_header Content-Type text/plain;
    }
}
EOF

"${COMPOSE[@]}" up -d --no-deps nginx
# Reload explicitly in case the Nginx container was already running with a prior config.
"${COMPOSE[@]}" exec -T nginx nginx -t
"${COMPOSE[@]}" exec -T nginx nginx -s reload
sleep 2

# Step 2: Request certificate
echo "→ Requesting SSL certificate..."
docker run --rm \
  -v "$PROJECT_DIR/certbot/www:/var/www/certbot" \
  -v "$PROJECT_DIR/certbot/conf:/etc/letsencrypt" \
  certbot/certbot certonly \
  --webroot \
  --webroot-path=/var/www/certbot \
  --key-type ecdsa \
  --elliptic-curve secp384r1 \
  --email "$EMAIL" \
  --agree-tos \
  --no-eff-email \
  --non-interactive \
  -d "$DOMAIN"

# Step 3: Write full HTTPS Nginx config
echo "→ Writing HTTPS Nginx config..."
cat > "$NGINX_CONF" <<'NGINXEOF'
resolver 127.0.0.11 valid=10s;

# Drop requests with unexpected Host headers / SNI
server {
    listen 80 default_server;
    server_name _;
    return 444;
}

server {
    listen 443 ssl default_server;
    server_name _;
    ssl_reject_handshake on;
}

# Redirect HTTP to HTTPS for the configured domain only
server {
    listen 80;
    server_name DOMAIN_PLACEHOLDER;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://DOMAIN_PLACEHOLDER$request_uri;
    }
}

# HTTPS server
server {
    listen 443 ssl;
    http2 on;
    server_name DOMAIN_PLACEHOLDER;
    limit_conn conn_per_ip 50;

    ssl_certificate /etc/letsencrypt/live/DOMAIN_PLACEHOLDER/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/DOMAIN_PLACEHOLDER/privkey.pem;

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
    proxy_hide_header Strict-Transport-Security;

    add_header X-Frame-Options "DENY" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    add_header Strict-Transport-Security "max-age=63072000" always;

    location /api/auth/login {
        limit_req zone=login burst=3 nodelay;
        set $backend server:3000;
        proxy_pass http://$backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /api/ {
        limit_req zone=api burst=80 delay=30;
        set $backend server:3000;
        proxy_pass http://$backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }

    location /health {
        limit_req zone=general burst=20 nodelay;
        set $backend server:3000;
        proxy_pass http://$backend;
        proxy_set_header Host $host;
    }

    # RSS feed endpoints (/news/feed and /news/feed/:source) — scoped so the
    # client SPA's /news page (location /) still reaches the client container.
    location ~ ^/news/feed(/|$) {
        limit_req zone=news_feed burst=10 nodelay;
        set $backend server:3000;
        proxy_pass http://$backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        limit_req zone=general burst=60 delay=20;
        set $backend client:80;
        proxy_pass http://$backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
NGINXEOF

sed -i "s/DOMAIN_PLACEHOLDER/$DOMAIN/g" "$NGINX_CONF"

# Step 4: Validate and reload Nginx without stopping the database or app containers
echo "→ Reloading Nginx with HTTPS..."
"${COMPOSE[@]}" up -d --no-deps nginx
"${COMPOSE[@]}" exec -T nginx nginx -t
"${COMPOSE[@]}" exec -T nginx nginx -s reload
CERT_APPLIED=1

echo ""
echo "══════════════════════════════════════════════════════════════"
echo "  ✓ SSL setup complete!"
echo "  → https://$DOMAIN"
echo "  → Run bash scripts/setup-prod-config.sh to install schedules, renewal, and Telegram bot"
echo "══════════════════════════════════════════════════════════════"
