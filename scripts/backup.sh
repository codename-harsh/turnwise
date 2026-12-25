#!/usr/bin/env bash
# Writes an encrypted copy of the database. Needs Docker and gpg.
#   DATABASE_URL=... BACKUP_PASSPHRASE=... scripts/backup.sh [file]
set -euo pipefail
: "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE:?}"
file="${1:-turnwise-$(date -u +%F).dump.gpg}"
docker run --rm --network host -e DATABASE_URL postgres:18 \
  sh -c 'pg_dump "$DATABASE_URL" --schema=public --no-owner --no-privileges --format=custom' |
  gpg --batch --yes --symmetric --cipher-algo AES256 --pinentry-mode loopback --passphrase-fd 3 --output "$file" 3<<<"$BACKUP_PASSPHRASE"
echo "wrote $file"
