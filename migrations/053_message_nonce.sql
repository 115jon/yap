-- The client's send nonce (src/services/message.service.ts, createMessage):
-- a send that is retried with the same nonce finds the message it already
-- stored instead of storing a second one. The nonce is unique per author and
-- channel, so reusing one in another channel is a new message. Null for
-- messages sent without one, which never collide. Capped at 100 characters by
-- the send route.
ALTER TABLE messages ADD COLUMN nonce TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_author_channel_nonce
    ON messages(author_id, channel_id, nonce) WHERE nonce IS NOT NULL;
