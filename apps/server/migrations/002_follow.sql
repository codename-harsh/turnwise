-- A clinic gets a short code that patients can type, or scan from a poster.
ALTER TABLE clinics ADD COLUMN join_code text UNIQUE;
UPDATE clinics SET join_code = translate(substr(md5(id), 1, 5), '0123456789abcdef', 'ABCDEFGHJKMNPQRS');
ALTER TABLE clinics ALTER COLUMN join_code SET NOT NULL;

-- Someone who typed a token number. This link can watch the token but not change it.
CREATE TABLE followers (
  id       text PRIMARY KEY,
  token_id text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE
);
CREATE INDEX followers_by_token ON followers (token_id);
ALTER TABLE followers ENABLE ROW LEVEL SECURITY;

-- Alerts now belong to a link, so a patient and a relative can both have them for one token.
ALTER TABLE alerts ADD COLUMN link text;
UPDATE alerts SET link = token_id;
ALTER TABLE alerts DROP CONSTRAINT alerts_pkey;
ALTER TABLE alerts ADD PRIMARY KEY (link);
CREATE INDEX alerts_by_token ON alerts (token_id);
-- live: keep one quiet notification up to date. shown: the text that is on the phone now.
ALTER TABLE alerts ADD COLUMN live boolean NOT NULL DEFAULT false;
ALTER TABLE alerts ADD COLUMN shown text;
