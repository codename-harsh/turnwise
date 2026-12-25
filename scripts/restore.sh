#!/usr/bin/env bash
# Puts a backup into a database and REPLACES the tables that are there. Try it on an empty one first.
#   DATABASE_URL=... BACKUP_PASSPHRASE=... scripts/restore.sh file
set -euo pipefail
: "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE:?}" "${1:?which file?}"
gpg --batch --quiet --decrypt --pinentry-mode loopback --passphrase-fd 3 "$1" 3<<<"$BACKUP_PASSPHRASE" |
  docker run --rm --interactive --network host -e DATABASE_URL postgres:18 \
    sh -c 'pg_restore --clean --if-exists --no-owner --exit-on-error --dbname "$DATABASE_URL"'
