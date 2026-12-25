-- Run once on Supabase, after apps/server/migrations/001_init.sql. Replace PROJECT with the project's id.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- The secret is made here and read here. It never leaves the database except in the request itself.
INSERT INTO settings (key, value)
VALUES ('tick', to_jsonb(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')))
ON CONFLICT DO NOTHING;

-- Alerts depend on time passing. Once a minute, and only while somebody is waiting for one, wake the API.
SELECT cron.schedule('turnwise-alerts', '* * * * *', $job$
  SELECT net.http_post(
    url := 'https://PROJECT.supabase.co/functions/v1/api/tick',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-tick-secret', (SELECT value #>> '{}' FROM public.settings WHERE key = 'tick')),
    body := '{}'::jsonb, timeout_milliseconds := 30000)
  WHERE EXISTS (
    SELECT 1 FROM public.alerts a JOIN public.sessions s ON s.id = a.session_id
    WHERE s.day >= current_date - 1 AND NOT ('turn' = ANY(a.sent)))
$job$);

SELECT cron.schedule('turnwise-clean', '17 20 * * *', $job$
  DELETE FROM public.rate_limits WHERE expires_at < now();
  DELETE FROM public.pair_codes WHERE expires_at < now();
  DELETE FROM public.alerts a USING public.sessions s WHERE s.id = a.session_id AND s.day < current_date - 2;
  DELETE FROM cron.job_run_details WHERE end_time < now() - interval '3 days';
$job$);
