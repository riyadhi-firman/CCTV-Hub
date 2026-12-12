#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/.env"
EXAMPLE_FILE="$ROOT_DIR/.env.example"

if [[ -f "$ENV_FILE" ]]; then
  echo "File .env sudah ada di $ENV_FILE (tidak ditimpa)."
  exit 0
fi

if [[ ! -f "$EXAMPLE_FILE" ]]; then
  echo "Error: .env.example tidak ditemukan di $EXAMPLE_FILE" >&2
  exit 1
fi

gen_hex32() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  fi
}

JWT_KEY="$(gen_hex32)"
AES_KEY="$(gen_hex32)"
DB_PASS="$(gen_hex32 | cut -c1-32)"

cp "$EXAMPLE_FILE" "$ENV_FILE"

sed -i.bak \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$DB_PASS|" \
  -e "s|^DATABASE_URL=postgres://cctvhub:change_me_db_password@|DATABASE_URL=postgres://cctvhub:$DB_PASS@|" \
  -e "s|^JWT_SECRET=.*|JWT_SECRET=$JWT_KEY|" \
  -e "s|^DEVICE_ENCRYPTION_KEY=.*|DEVICE_ENCRYPTION_KEY=$AES_KEY|" \
  "$ENV_FILE"
rm -f "$ENV_FILE.bak"

chmod 600 "$ENV_FILE"
echo "File .env berhasil dibuat di $ENV_FILE dengan kunci acak 256-bit."
echo "Sesuaikan ALLOWED_DEVICE_CIDRS dan CORS_ALLOWED_ORIGINS sesuai jaringan Anda."
