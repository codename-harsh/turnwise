-- The owner desk manages doctors, desks and the clinic. A desk that joined with a code only runs the queue.
-- Desks from before this change keep all rights.
ALTER TABLE devices ADD COLUMN role text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'desk'));
ALTER TABLE devices ALTER COLUMN role DROP DEFAULT;
