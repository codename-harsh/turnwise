# Architecture

## The problem behind the problem

A clinic's internet drops, and two people may press *Next* on two phones. If the queue is stored as a number that goes up, two offline presses turn 12 into 14 and a patient is skipped. Everything below follows from avoiding that.

## Events, not numbers

A press is stored as `call token 13`, with the token named. Two desks that both press at 12 store the same fact, and the second one changes nothing. `buildQueue` in `packages/core/src/queue.ts` turns a set of events into the queue. Its result depends only on which events exist, not on the order or number of times they arrive.

Undo is an event too. It points at an earlier event, and the queue is rebuilt without it. That restores the previous patient, their consultation time and everything else, with no special case for each action.

**Cost:** the queue is rebuilt from the whole day after each press. A clinic day is a few hundred events, so this is cheap. For days with tens of thousands it would need snapshots.

## Order without a trusted clock

Phone clocks are wrong by minutes. Events are sorted by a hybrid logical clock (`clock.ts`): real time, plus a counter that moves past anything the device has already seen. A cause always sorts before its effect. Real time is kept separately and used only for durations. Each sync also measures the difference to the server's clock.

## Numbers without asking the server

Two offline desks would both hand out token 35. Each desk has its own lane instead: the first prints 35, the second prints B-1. No coordination is needed. The day's session id is built from the clinic id and the date, so a desk can even start a new day offline.

## Sync

`POST /api/sync` sends unconfirmed events and a cursor, and returns every event after that cursor. Event ids are made on the phone, so a lost reply is solved by sending again.

The cursor needs care. With an ordinary `SERIAL` column, transaction A can take number 41, transaction B can take 42 and commit first, and a reader that saw 42 will never ask for 41. `EventLog.sync` locks the session's row, so writers of one queue take turns and numbers appear in order. Different clinics never block each other.

## Prediction

`predict.ts` plays the rest of the queue 400 times. Each run draws real consultation lengths from today and from the last days, with the doctor's own no-show rate. Today counts more as more patients are seen.

- Each run first draws a small deck of lengths and uses only that. This stands for not knowing how fast the doctor is today, and it widens the range for patients far back.
- A consultation that has run for 9 minutes can only end at one of the lengths above 9.
- "Leave at" uses the 10th percentile minus travel time and five minutes. Being early costs a short wait. Being late costs the turn. The two mistakes are not equal, so the average would be the wrong choice.

The server stores the first prediction for each token and the first one with five or fewer ahead. `/api/stats` compares them with the real times and with a plain average.

## Live updates and alerts

Screens listen with server-sent events: the traffic goes one way, it is plain HTTP, and browsers reconnect by themselves. Desks only get "something changed" and then sync, so there is one path for data.

Phones stop background pages, so the leave alert is a push message from the server. It is marked as sent after the push service accepts it. A crash in between repeats the alert instead of losing it, and the repeat has the same tag, so the phone shows one notification.

## Privacy and security

- No names, phone numbers or illnesses are stored. A patient's link has about 81 random bits and is their only key. It is masked in logs and never sent as a referrer.
- Desks sign in with a random secret in an HTTP-only cookie. The database has only its hash.
- The server posts to push addresses that visitors supply, so only known push services are allowed.
- Event bodies are parsed into clean copies. Sizes, dates and request rates are limited.

## What was left out, and when it would come back

| Not used | Reason | Add it when |
| --- | --- | --- |
| Redis, Kafka | One process and PostgreSQL are enough | A second server is needed: PostgreSQL `LISTEN/NOTIFY` first, then Redis |
| WebSockets | Patients only listen | Patients need to talk back constantly |
| Machine learning | Resampling real lengths is explainable and needs no training | Months of data show a pattern it misses |
| GSAP, Lenis | One scroll number drives the film | Never, probably |

## Landing page

`apps/web/src/landing/scene.ts` is one scene and one camera path. Everything on screen is computed from scroll progress, 0 to 1, so scrolling up is the same film backwards. All shapes are made in code. The city is one instanced mesh with a shader that draws and lights the windows. Frames are drawn only when something changes. With reduced motion there are five still views, and without WebGL a picture.
