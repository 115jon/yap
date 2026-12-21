-- Custom roles used to be created at @everyone's position, so their holders
-- outranked nobody. Renumbers every server: default roles 0, the others from 1.
--
-- A strict order is kept. A tie is split only by tier:
--   0 no moderation powers
--   1 moderation powers: any bit in 984190, every permission an ordinary member
--     lacks short of ADMINISTRATOR (manage server, roles, categories, channels,
--     messages; kick, ban, mute, deafen, move; view the audit log)
--   2 ADMINISTRATOR (bit 1)
--   3 ADMINISTRATOR and held by the server's owner
-- Roles of one tier stay tied: nothing says which should outrank the other.
--
-- Safe to run again: a second run finds the numbers it wrote.

UPDATE roles SET position = 0 WHERE is_default = 1 AND position IS NOT 0;

-- UPDATE ... FROM reads the whole ranking before it writes the first row.
WITH tiered AS (
  SELECT
    r.id,
    r.server_id,
    COALESCE(r.position, 0) AS position,
    CASE
      WHEN r.permissions & 1 AND EXISTS (
        SELECT 1
        FROM servers s
        JOIN member_roles mr ON mr.server_id = s.id AND mr.user_id = s.owner_id
        WHERE s.id = r.server_id AND mr.role_id = r.id
      ) THEN 3
      WHEN r.permissions & 1 THEN 2
      WHEN r.permissions & 984190 THEN 1
      ELSE 0
    END AS tier
  FROM roles r
  WHERE r.is_default IS NOT 1
),
ranked AS (
  SELECT
    id,
    DENSE_RANK() OVER (PARTITION BY server_id ORDER BY position, tier) AS position
  FROM tiered
)
UPDATE roles SET position = ranked.position
FROM ranked
WHERE roles.id = ranked.id AND roles.position IS NOT ranked.position;
