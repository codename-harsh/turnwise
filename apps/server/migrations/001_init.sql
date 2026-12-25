CREATE TABLE clinics (
  id              text PRIMARY KEY,
  name            text NOT NULL,
  doctor          text NOT NULL,
  average_minutes integer NOT NULL CHECK (average_minutes BETWEEN 1 AND 120),
  recovery_hash   text NOT NULL UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id         text PRIMARY KEY,
  clinic_id  text NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name       text NOT NULL,
  lane       text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  seen_at    timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  UNIQUE (clinic_id, lane)
);

CREATE TABLE pair_codes (
  code_hash  text PRIMARY KEY,
  clinic_id  text NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

-- One queue per clinic per day. last_seq numbers the events of this session without gaps.
CREATE TABLE sessions (
  id        text PRIMARY KEY,
  clinic_id text NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  day       date NOT NULL,
  last_seq  integer NOT NULL DEFAULT 0
);
CREATE INDEX sessions_by_clinic ON sessions (clinic_id, day DESC);

-- Append-only. The queue is always rebuilt from here.
CREATE TABLE events (
  session_id  text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq         integer NOT NULL,
  id          text NOT NULL,
  device      text NOT NULL,
  hlc         text NOT NULL,
  at          bigint NOT NULL,
  body        jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, seq),
  UNIQUE (session_id, id)
);

-- Finds the session behind a patient's link.
CREATE TABLE tokens (
  id         text PRIMARY KEY,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE alerts (
  token_id       text PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE,
  session_id     text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  subscription   jsonb NOT NULL,
  travel_minutes integer NOT NULL,
  lang           text NOT NULL,
  sent           text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX alerts_by_session ON alerts (session_id);

-- What we promised, kept so it can be compared with what happened.
CREATE TABLE predictions (
  token_id   text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  made_at    bigint NOT NULL,
  ahead      integer NOT NULL,
  early      bigint NOT NULL,
  likely     bigint NOT NULL,
  late       bigint NOT NULL,
  PRIMARY KEY (token_id, kind)
);
CREATE INDEX predictions_by_session ON predictions (session_id);

CREATE TABLE settings (key text PRIMARY KEY, value jsonb NOT NULL);
