-- A user's DM channels (the DM list, the read states, the channels a
-- notification may come from) are read by user id and only need the channel
-- id back. idx_dm_recipients_user_id holds the user id alone, so every such
-- read went back to the table for the channel id; this one answers from the
-- index.
CREATE INDEX IF NOT EXISTS idx_dm_recipients_user_channel ON dm_recipients(user_id, channel_id);
