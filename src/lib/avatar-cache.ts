/**
 * Cache policy of `GET /api/avatars/{...}`.
 *
 * An upload is stored under its own id (`{userId}/{uploadId}.{ext}`,
 * routes/api/avatar-upload.ts), and a new picture is a new URL, so those
 * bytes never change and a browser or the edge may keep them for a year.
 * The older single-segment form (`{userId}.{ext}`) reused its key when the
 * picture changed, so it is revalidated by ETag every time.
 */
export const VERSIONED_AVATAR_CACHE_CONTROL =
  "public, max-age=31536000, immutable";
export const UNVERSIONED_AVATAR_CACHE_CONTROL =
  "public, max-age=0, must-revalidate";

/** Whether the avatar path (after `/api/avatars/`) names one upload. */
export function isVersionedAvatarPath(path: string): boolean {
  return /^[^/]+\/[^/]+$/.test(path);
}

export function avatarCacheControl(path: string): string {
  return isVersionedAvatarPath(path)
    ? VERSIONED_AVATAR_CACHE_CONTROL
    : UNVERSIONED_AVATAR_CACHE_CONTROL;
}
