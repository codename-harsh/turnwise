CREATE TABLE clinics (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  recovery_hash text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One line of patients per doctor.
CREATE TABLE queues (
  id              text PRIMARY KEY,
  clinic_id       text NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  doctor          text NOT NULL,
  average_minutes integer NOT NULL CHECK (average_minutes BETWEEN 1 AND 120),
  created_at      timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz
);
CREATE INDEX queues_by_clinic ON queues (clinic_id, created_at);

CREATE TABLE devices (
  id         text PRIMARY KEY,
  clinic_id  text NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name       text NOT NULL,
  lane       text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  removed_at timestamptz,
  UNIQUE (clinic_id, lane)
);

CREATE TABLE pair_codes (
  code_hash  text PRIMARY KEY,
  clinic_id  text NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX pair_codes_by_clinic ON pair_codes (clinic_id);

-- One queue on one day. last_seq numbers its events without gaps.
CREATE TABLE sessions (
  id           text PRIMARY KEY,
  queue_id     text NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  day          date NOT NULL,
  last_seq     integer NOT NULL DEFAULT 0,
  desk_seen_at timestamptz
);
CREATE INDEX sessions_by_queue ON sessions (queue_id, day DESC);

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
CREATE INDEX tokens_by_session ON tokens (session_id);

CREATE TABLE alerts (
  token_id       text PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE,
  session_id     text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  subscription   jsonb NOT NULL,
  travel_minutes integer NOT NULL,
  lang           text NOT NULL,
  sent           text[] NOT NULL DEFAULT '{}',
  -- While a server is sending this alert, others leave it alone.
  leased_until   timestamptz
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

CREATE TABLE rate_limits (
  key        text PRIMARY KEY,
  hits       integer NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE settings (key text PRIMARY KEY, value jsonb NOT NULL);

-- Hosted PostgreSQL such as Supabase offers every table over a public web API. Row level
-- security without any policy closes that door. The server owns the tables and is not affected.
ALTER TABLE clinics ENABLE ROW LEVEL SECURITY;
ALTER TABLE queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE pair_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE predictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
