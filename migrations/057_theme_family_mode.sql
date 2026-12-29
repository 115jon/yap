-- The synced theme as two choices, a family ('default', 'miku', 'spiderman')
-- and a mode ('light', 'dark', 'system'), next to users.theme_preference,
-- which released clients keep using. Both are NULL until a client sends them,
-- and again when one saves a theme_preference alone: then that one counts.
ALTER TABLE users ADD COLUMN theme_family TEXT;
ALTER TABLE users ADD COLUMN theme_mode TEXT;
