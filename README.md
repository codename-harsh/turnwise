# Turnwise

**Know when to leave. Skip the wait.**

Turnwise is a live queue for small clinics. The reception desk presses one button, *Next*. Each patient sees the current number, their wait and when to leave home in one notification that stays at the top of the phone and keeps itself up to date.

**Live: [turnwise-app.vercel.app](https://turnwise-app.vercel.app)** · [demo without an account](https://turnwise-app.vercel.app/demo)

No app to install, no patient names, and the desk keeps working when the internet does not.

## Run it

You need Node.js 22.12 or newer. Nothing else.

```sh
npm install
npm run dev
```

| Page | Address |
| --- | --- |
| Landing page | http://localhost:5173 |
| Interactive demo | http://localhost:5173/demo |
| Reception desk | http://localhost:5173/desk |

Without `DATABASE_URL` the data goes into `./data`. The production build with a real PostgreSQL is `docker compose up --build`, then http://localhost:3000.

## What it does

- **Desk:** Next, new token, urgent token, did not come, bring back, undo, doctor away. Hindi and English. QR code and WhatsApp link for each token.
- **Connect:** a patient scans the poster at the desk, or types the clinic's five letters, and enters the token number. The desk can also share a private link that may cancel the token or say "I have reached".
- **Live notification:** `25 min · Now 13 · You 18`, updated in silence. It rings only for "time to leave" and "your turn". The small icon at the top of the phone is the current number.
- **Patient page:** when to leave, a range for the turn, people ahead, "I have reached", cancel, and an alert that arrives with the page closed.
- **Waiting room screen:** every doctor's current number, spoken in Hindi and English.
- **Several doctors:** up to 12 in one clinic, each with their own queue and their own speed.
- **Several desks:** a second phone joins with a six-digit code. It can run the queue but not change doctors, desks or the clinic. Both can work offline and still end up with the same queue.
- **Accuracy report:** every prediction is stored and compared with what happened.

## How it works

The queue is an append-only list of events such as "call token 13". The same TypeScript module builds the queue from that list on every phone and on the server, so they cannot disagree about the rules. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

```
packages/core   queue rules, event ordering, prediction, offline desk. No dependencies.
apps/server     Hono, PostgreSQL, live updates, push alerts. Runs on Node and on Supabase Edge Functions
apps/web        React: desk, patient page, TV screen, demo, 3D landing page
e2e             one browser test through the whole product, with the internet cut
```

## Checks

```sh
npm test                           # rules, sync, API (add TEST_DATABASE=postgres for a real PostgreSQL)
npm run build && npm run e2e       # needs Google Chrome
npm run backtest                   # prediction against a plain average, on invented days
npm run loadtest -- 3000           # open phones on one clinic
URL=https://turnwise-app.vercel.app npm run e2e   # the same browser test against the live site
```

GitHub Actions runs the tests on PostgreSQL 18, the browser test, and the Docker image for every push.

## Where it runs

| Part | Place |
| --- | --- |
| Pages | Vercel. `vercel.json` sends `/api` on to the API, so the browser sees one site |
| API | Supabase Edge Function `api`, from `supabase/functions/api` |
| Database | Supabase PostgreSQL, tables in `apps/server/migrations` |
| Once a minute | `pg_cron` calls `/api/tick`, because alerts depend on time passing. Set up in `supabase/scheduler.sql` |

The `live` workflow in GitHub Actions runs the browser test against the live site. Start it by hand after a release.

How to release, roll back, watch and back up: [docs/OPERATIONS.md](docs/OPERATIONS.md).

To host it yourself on one machine, use the Docker image instead.

## Limits today

- Predictions have only been tested on invented data. Real accuracy will come from the first clinic.
- On iPhone, alerts work only after the page is added to the Home Screen, and the live line is off, because an iPhone would ring for every update.
- A website cannot make a notification that refuses to be swiped away. If it is swiped, it comes back with the next change. The button on it stops the live line.
- The live site uses free plans. An edge worker lives 150 seconds, so open pages reconnect about every two minutes. Supabase may pause a free project after a week with little use.
