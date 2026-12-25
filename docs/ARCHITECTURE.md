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

Two offline desks would both hand out token 35. Each desk has its own lane instead: the first prints 35, the second prints B-1. No coordination is needed. Each doctor has a queue, and the day's session id is built from the queue id and the date, so a desk can even start a new day offline.

## Sync

`POST /api/sync` sends unconfirmed events and a cursor, and returns every event after that cursor. Event ids are made on the phone, so a lost reply is solved by sending again.

The cursor needs care. With an ordinary `SERIAL` column, transaction A can take number 41, transaction B can take 42 and commit first, and a reader that saw 42 will never ask for 41. `EventLog.sync` locks the session's row, so writers of one queue take turns and numbers appear in order. Different doctors and clinics never block each other.

## Prediction

`predict.ts` plays the rest of the queue 400 times. Each run draws real consultation lengths from today and from the last days, with the doctor's own no-show rate. Today counts more as more patients are seen.

- Each run first draws a small deck of lengths and uses only that. This stands for not knowing how fast the doctor is today, and it widens the range for patients far back.
- A consultation that has run for 9 minutes can only end at one of the lengths above 9.
- "Leave at" uses the 10th percentile minus travel time and five minutes. Being early costs a short wait. Being late costs the turn. The two mistakes are not equal, so the average would be the wrong choice.

The server stores the first prediction for each token and the first one with five or fewer ahead. `/api/stats/:queue` compares them with the real times and with a plain average.

## Live updates and alerts

Screens listen with server-sent events: the traffic goes one way, it is plain HTTP, and browsers reconnect by themselves. Desks only get "something changed" and then sync, so there is one path for data.

Several copies of the server can run at once. Each copy looks once in a while at `last_seq` of the sessions that its own listeners have open, in one query, and reads only the new events. A change made on the same copy is sent at once. Whoever reads new events first, a poll or any other request, tells all listeners of that copy. Others see it within the polling interval: one second on Node, 1.5 seconds on Supabase. `LISTEN/NOTIFY` would be faster, but it needs a connection that stays open, and edge workers stop after 150 seconds. For the same reason a stream there ends itself after 110 seconds, and the browser reconnects and gets the full current view first.

Phones stop background pages, so the leave alert is a push message from the server. It is marked as sent after the push service accepts it. A crash in between repeats the alert instead of losing it, and the repeat has the same tag, so the phone shows one notification. A 30-second lease on the row keeps two servers from sending the same alert together.

### The live notification

`statusLine` in `packages/core/src/status.ts` turns a patient's view into one title and one line of text. The server sends it as a push message when that text differs from the text it sent last, which is stored in `alerts.shown`. Waits are rounded to five minutes, so a quiet queue causes no messages.

- The row is changed first, with `shown IS DISTINCT FROM`, and whoever changed it sends. Two servers cannot send the same line twice.
- All messages about one token carry the same tag, so there is never more than one notification. Lines are silent. Alerts ring.
- Lines carry a `Topic`, so a phone that was off gets only the newest one, and a time, so a late old line cannot replace a newer one.
- The page, the demo and the landing film use the same function, so what they show is what the phone gets.

"Time to leave" can become true while nobody presses anything, so something must look at the clock. On Node that is a timer. On Supabase no server is always awake, so the database calls `/api/tick` once a minute, and only when somebody is waiting for an alert.

## The API stays next to its database

Edge functions normally start close to the visitor. For this API that is the wrong end. One sync makes several queries, one after another, and with the function in the USA and the database in Mumbai a sync took 2 to 6 seconds. `vercel.json` therefore pins the function to `ap-south-1`: the long distance is crossed once per request and not once per query. The browser test against the live site found this.

## Privacy and security

- Someone who types a clinic code and a token number gets a new link that can only watch. Numbers are easy to guess, so a typed number must not be able to cancel a visit. The board already shows the same facts in the waiting room.
- No names, phone numbers or illnesses are stored. A patient's link has about 81 random bits and is their only key. It is masked in logs and never sent as a referrer.
- Desks sign in with a random secret in an HTTP-only cookie. The database has only its hash.
- The server posts to push addresses that visitors supply, so only known push services are allowed.
- Event bodies are parsed into clean copies. Sizes, dates and request rates are limited. The rate limits are counted in the database, so they hold across servers.
- Row level security is on for every table and there are no policies, so Supabase's public data API returns nothing. Only the server reads the tables.

## What was left out, and when it would come back

| Not used | Reason | Add it when |
| --- | --- | --- |
| Redis, Kafka | A cheap poll of PostgreSQL connects the servers | Polling shows up in the database load: `LISTEN/NOTIFY` on long-lived servers first, then Redis |
| WebSockets | Patients only listen | Patients need to talk back constantly |
| Machine learning | Resampling real lengths is explainable and needs no training | Months of data show a pattern it misses |

## Landing page

`apps/web/src/landing/scene.ts` is one scene and one camera path. Everything on screen is computed from scroll progress, 0 to 1, so scrolling up is the same film backwards. All shapes are made in code. The city is one instanced mesh with a shader that draws and lights the windows. Frames are drawn only when something changes. When frames take longer than 22 ms, the picture is drawn with fewer pixels. Motion is on for everyone until the button at the top switches it off, and then there are five still views and no light effects. The browser remembers the choice. The device's own reduced-motion setting is not followed here; the desk and patient pages do follow it when opened directly. Without WebGL there is a picture.

`apps/web/src/led/led.ts` is the clinic's display board as one small shader, used three times. It counts up while the 3D room really loads and stops at the number that hangs on the wall of that room. It covers the change between public pages, starting at the pressed button. It is the wall of lights at the end of the page. The desk and patient pages use none of it, because a tool must open at once. Any touch, key or scroll skips the opening, and a slow phone waits 3.2 seconds at most.

### Libraries on the landing page

| Library | Its one job | Cost, Brotli |
| --- | --- | --- |
| Lenis | Smooths the wheel, and tells how fast the page moves. The speed widens the 3D camera's view, leans it into the turn and drives the ribbon | about 6 KB |
| GSAP with ScrollTrigger and SplitText | Ties the Next button and the offline story to the scroll position, and raises the headings | 42 KB, after the page is shown |
| Vanta NET | The network between the phones. Its lines break when the story goes offline | 4 KB, on large screens with a mouse only |

The film itself needs none of them: one number, scroll progress, sets the camera. Sections are held in place with CSS `position: sticky` and not with GSAP's pin, so GSAP adds no wrappers around elements that React owns. Everything the stories show is worked out from the progress, so they also run backwards.

Vanta was last released in 2022 for an older three.js. `network.ts` hands it only the classes it uses from our copy, adds the one constant that has been removed since, and gives the 3D context back, which Vanta forgets. If it ever breaks, the page only loses a background.

With motion switched off, none of the three runs.
