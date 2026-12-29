// The username a deleted account's row gets (deletedUsername).
const DELETED_USERNAME = /^deleted_user_[0-9a-f]{8}$/;
/**
 * The same as an SQL condition on a users row. D1 takes no GLOB pattern over
 * 50 bytes, so the eight digits are not spelled out.
 */
export const IS_DELETED_USER_SQL =
  "(username GLOB 'deleted_user_????????' AND substr(username, 14) NOT GLOB '*[^0-9a-f]*')";

/**
 * A users row as someone else gets it. The stored status is the one the
 * person last chose, not whether they are connected: that comes from the
 * gateway. So "offline" reads as "online", as for anyone who left, except on
 * a deleted account. The person's own row is never passed through here.
 */
export function asShownToOthers<
  T extends { username?: unknown; status?: unknown } | null,
>(user: T): T {
  if (
    user?.status !== "offline" ||
    DELETED_USERNAME.test(String(user.username))
  ) {
    return user;
  }
  return { ...user, status: "online" };
}
