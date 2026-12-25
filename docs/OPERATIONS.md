# Operations

## Release and roll back

The API and the pages are both built from one commit of this repository, named in the release. To roll back, release the previous commit. On Vercel, Promote on an older deployment does the same for the pages in seconds. Migrations only add things, so an older version still runs existing queues. One limit: a version from before migration 002 or 003 cannot set up a new clinic or desk, because it does not fill in the columns they added.

After each release, start the `live` workflow. It runs the whole browser test against the live site. Automatic rollback is not set up: it needs a deploy token in GitHub, and with one release at a time a person can press the button.

## Watch

- The `monitor` workflow asks the live site 20 times, four times a day. It fails when the site is down or when p95 is above 1.5 seconds, and GitHub sends an email. It runs from the USA, so its numbers contain the way to Mumbai and back.
- Every request writes one JSON line with route, status and milliseconds. Errors carry the code that the visitor saw. p95 by route, in the Supabase log explorer:

```sql
select JSONExtractString(event_message, 'method') as method, JSONExtractString(event_message, 'route') as route,
  count(*) as n, round(quantile(0.5)(JSONExtractFloat(event_message, 'ms'))) as p50, round(quantile(0.95)(JSONExtractFloat(event_message, 'ms'))) as p95
from logs where source = 'function_logs' and JSONExtractString(event_message, 'event') = 'request'
group by method, route order by p95 desc
```

## Backups

Supabase makes no backups on the free plan. `scripts/backup.sh` writes an encrypted copy and `scripts/restore.sh` puts it back. CI makes a backup and restores it on every push, and compares the rows.

**Not switched on yet.** Before the first real clinic: create a private repository, add the secrets `DATABASE_URL` (the session pooler address from Supabase, because GitHub has no IPv6) and `BACKUP_PASSPHRASE`, and run `scripts/backup.sh` there every night. This repository is public, so its workflow files must never store a copy of the data.

## The 32-point list

| | Done here | How |
| --- | --- | --- |
| 1 Redis | No | Each server keeps today's queues in memory and PostgreSQL is the truth. There is nothing slow to cache yet |
| 2 Debounced search | No | There is no search |
| 3 Lazy loading | Yes | Each screen and the 3D room are separate downloads |
| 4 WebP | Yes | Except the link preview, which some apps read only as JPEG |
| 5 Pagination | Yes | A sync returns only what is after the desk's cursor |
| 6 N+1 queries | Fixed | `getAll`, `after` and `history` take many sessions at once. A test counts the queries |
| 7 Brotli | Yes | Vercel, and `.br` files for our own server |
| 8 Skeletons | Yes | Patient, connect and setup pages |
| 9 Optimistic UI | Yes | The desk is local first. Patient buttons answer at once and take it back on failure |
| 10 Layout shifts | Yes | Font preloaded, numbers have fixed places |
| 11 Responsive | Yes | Checked from 320 to 1366 px |
| 12 Empty states | Yes | |
| 13 Page transitions | Yes | Public pages only |
| 14 Argon2id | No | There are no passwords. Keys are long and random, so a slow hash adds nothing |
| 15 Keys on the server | Yes | They are made in the database and never leave it |
| 16 RBAC | Yes | Owner and desk |
| 17 SQL injection | Yes | Parameters everywhere, and a test |
| 18 Rate limits | Yes | Counted in the database, for all servers together |
| 19 Secure cookies | Yes | HttpOnly, Secure, SameSite, `/api` only |
| 20, 22, 23 Scaling, stateless, load balancing | Yes | Any copy can answer any request. The platform starts copies and spreads the load |
| 21 Job queue | Partly | Alerts are rows with a lease and a retry each minute, which is a small queue in PostgreSQL |
| 24 Circuit breaker | No | The only outside call is a push message, with a 10-second limit and a retry each minute |
| 25 Idempotency | Yes | Event ids are made on the phone |
| 26 Backups | Ready, not switched on | See above |
| 27 Structured logs | Yes | |
| 28 OpenTelemetry | No | One service and one database. The request code in the log is enough |
| 29 Timeouts | Yes | Browser 12 s, database 8 s, push 10 s |
| 30 Integration tests | Yes | API on real PostgreSQL, and a browser test |
| 31 Automatic rollback | No | See above |
| 32 p95 | Yes | See above |
