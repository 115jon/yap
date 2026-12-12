-- A user's DM channels (the DM list, the read states, the channels a
-- notification may come from) are read by user id and only need the channel
-- id back. The old user-id-only index made every such read go back to the
-- table for the channel id; this one answers from the index, and covers every
-- lookup by user id alone, so the old one is dropped.
CREATE INDEX IF NOT EXISTS idx_dm_recipients_user_channel ON dm_recipients(user_id, channel_id);
DROP INDEX IF EXISTS idx_dm_recipients_user_id;
