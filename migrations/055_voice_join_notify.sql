-- "Voice channel joins": a user's switch for being told when someone joins a
-- voice channel they are not in (the in-app card and the phone push; see
-- src/lib/voice-join-push.ts). On by default; set from the profile update.
ALTER TABLE users ADD COLUMN voice_join_notify INTEGER NOT NULL DEFAULT 1;
