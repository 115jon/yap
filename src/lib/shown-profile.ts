import type { D1PreparedStatement } from "@cloudflare/workers-types";

import type { getDB } from "@/lib/api-helpers";
import { withPronounsColumn } from "@/lib/ensure-user-profile-schema";
import {
  applyProfileThemeDefaults,
  normalizeDisplayNameStyle,
} from "@/lib/profile-customization";

interface ProfileRow {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  avatar_display: string | null;
  banner_url: string | null;
  banner_content_type: string | null;
  nameplate_url: string | null;
  nameplate_content_type: string | null;
  profile_accent_color: string | null;
  profile_background_color: string | null;
  profile_banner_color: string | null;
  display_name_style: string | null;
  theme_preference: string | null;
  theme_sync_enabled: number;
  theme_family: string | null;
  theme_mode: string | null;
  media_content_filter: string;
  share_activity: number | null;
  voice_join_notify: number | null;
  dm_permission: string | null;
  updated_at: string | null;
  bio: string | null;
  pronouns: string | null;
}

type Db = ReturnType<typeof getDB>;

const profileStatement = (db: Db, userId: string) =>
  db
    .prepare(
      `SELECT id, username, display_name, avatar_url, avatar_display, banner_url, banner_content_type, nameplate_url, nameplate_content_type, profile_accent_color, profile_background_color, profile_banner_color, display_name_style, theme_preference, theme_sync_enabled, theme_family, theme_mode, media_content_filter, share_activity, voice_join_notify, dm_permission, updated_at, bio, pronouns FROM users WHERE id = ?`,
    )
    .bind(userId);

export const readProfile = (db: Db, userId: string) =>
  withPronounsColumn(db, () =>
    profileStatement(db, userId).first<ProfileRow>(),
  );

/**
 * Runs `write` and returns the profile before and after it. All or nothing:
 * a caller that is run again after a failure finds the change still to make.
 */
export async function writeProfile(
  db: Db,
  userId: string,
  write: D1PreparedStatement,
) {
  const [before, , after] = await withPronounsColumn(db, () =>
    db.batch<ProfileRow>([
      profileStatement(db, userId),
      write,
      profileStatement(db, userId),
    ]),
  );
  return {
    before: before?.results[0] ?? null,
    after: after?.results[0] ?? null,
  };
}

/** The fields of a users row that the user's servers hear about. */
export function shownProfile(row: ProfileRow | null) {
  return {
    username: row?.username,
    display_name: row?.display_name ?? null,
    avatar_url: row?.avatar_url ?? null,
    avatar_display: row?.avatar_display ?? null,
    banner_url: row?.banner_url ?? null,
    banner_content_type: row?.banner_content_type ?? null,
    nameplate_url: row?.nameplate_url ?? null,
    nameplate_content_type: row?.nameplate_content_type ?? null,
    ...applyProfileThemeDefaults({
      profile_accent_color: row?.profile_accent_color,
      profile_background_color: row?.profile_background_color,
      profile_banner_color: row?.profile_banner_color,
    }),
    display_name_style: normalizeDisplayNameStyle(
      row?.display_name_style ?? null,
    ),
    bio: row?.bio ?? null,
    pronouns: row?.pronouns ?? null,
  };
}

/** Whether a save changed something the user's servers can see. */
export const shownProfileChanged = (
  before: ProfileRow | null,
  after: ProfileRow | null,
) =>
  JSON.stringify(shownProfile(before)) !== JSON.stringify(shownProfile(after));
