import { createFileRoute } from "@tanstack/react-router";

import {
  apiError,
  apiSuccess,
  broadcastToUserServers,
  broadcastToUser,
  getDB,
  requireAuth,
} from "@/lib/api-helpers";
import { clog } from "@/lib/console-logger";
import { withPronounsColumn } from "@/lib/ensure-user-profile-schema";
import { FREE_ENTITLEMENT, hasPerk } from "@/lib/entitlements";
import { parseMediaContentFilter } from "@/lib/media-content-filter";
import {
  applyProfileThemeDefaults,
  normalizeDisplayNameStyle,
  normalizeHexColor,
  serializeDisplayNameStyle,
  usesYapDisplayNameStyle,
} from "@/lib/profile-customization";
import { looseStruct, safeParse } from "@/lib/schema";
import { readJsonBody } from "@/lib/validate-body";
import { Schema } from "effect";
import {
  isAppTheme,
  THEME_FAMILIES,
  THEME_MODES,
  themeFamilyAgrees,
} from "@/lib/theme-preferences";
import {
  normalizeAvatarDisplay,
  serializeAvatarDisplay,
} from "@/lib/avatar-display";
import { getEntitlement } from "@/services/entitlement.service";
import { findUserAvatarUploadByUrl } from "@/services/user-avatar.service";
import { ProfileIdentityPatchSchema } from "@/lib/validations";
import { dmPermissionOf, isDmPermission } from "@/lib/dm-permission";

const log = clog("update-profile");

// Envelope only. Each field is validated by hand below with a message of its
// own, so the schema guarantees just that the body is an object.
const profilePatchSchema = looseStruct({
  displayName: Schema.optional(Schema.Unknown),
  username: Schema.optional(Schema.Unknown),
  themePreference: Schema.optional(Schema.Unknown),
  themeSyncEnabled: Schema.optional(Schema.Unknown),
  themeFamily: Schema.optional(Schema.Unknown),
  themeMode: Schema.optional(Schema.Unknown),
  mediaContentFilter: Schema.optional(Schema.Unknown),
  shareActivity: Schema.optional(Schema.Unknown),
  voiceJoinNotify: Schema.optional(Schema.Unknown),
  dmPermission: Schema.optional(Schema.Unknown),
  avatarDisplay: Schema.optional(Schema.Unknown),
  avatarUrl: Schema.optional(Schema.Unknown),
  removeAvatar: Schema.optional(Schema.Unknown),
  profileAccentColor: Schema.optional(Schema.Unknown),
  profileBackgroundColor: Schema.optional(Schema.Unknown),
  profileBannerColor: Schema.optional(Schema.Unknown),
  displayNameStyle: Schema.optional(Schema.Unknown),
  bio: Schema.optional(Schema.Unknown),
  pronouns: Schema.optional(Schema.Unknown),
});

function readProfile(db: ReturnType<typeof getDB>, userId: string) {
  return withPronounsColumn(db, () =>
    db
      .prepare(
        `SELECT id, username, display_name, avatar_url, avatar_display, banner_url, banner_content_type, nameplate_url, nameplate_content_type, profile_accent_color, profile_background_color, profile_banner_color, display_name_style, theme_preference, theme_sync_enabled, theme_family, theme_mode, media_content_filter, share_activity, voice_join_notify, dm_permission, updated_at, bio, pronouns FROM users WHERE id = ?`,
      )
      .bind(userId)
      .first<{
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
      }>(),
  );
}

/** The fields of a users row that the user's servers hear about. */
function shownProfile(row: Awaited<ReturnType<typeof readProfile>>) {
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

export const PATCH = async ({ request: req }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;

  const read = await readJsonBody(req);
  if (read instanceof Response) return read;
  const envelope = safeParse(profilePatchSchema, read.value);
  if (!envelope.success) return apiError("Invalid JSON", 400);
  const body = envelope.data;

  const {
    displayName,
    username,
    themePreference,
    themeSyncEnabled,
    themeFamily,
    themeMode,
    mediaContentFilter,
    shareActivity,
    voiceJoinNotify,
    dmPermission,
    avatarDisplay,
    avatarUrl,
    removeAvatar,
    profileAccentColor,
    profileBackgroundColor,
    profileBannerColor,
    displayNameStyle,
    bio,
    pronouns,
  } = body;

  const identity = safeParse(ProfileIdentityPatchSchema, {
    displayName,
    username,
  });
  if (!identity.success) {
    return apiError(
      identity.issues[0]?.message ?? "Invalid profile identity",
      400,
    );
  }
  const normalizedDisplayName = identity.data.displayName;
  const normalizedUsername = identity.data.username;

  if (shareActivity !== undefined && typeof shareActivity !== "boolean") {
    return apiError("Invalid activity sharing flag", 400);
  }

  if (voiceJoinNotify !== undefined && typeof voiceJoinNotify !== "boolean") {
    return apiError("Invalid voice join notification flag", 400);
  }

  if (dmPermission !== undefined && !isDmPermission(dmPermission)) {
    return apiError("Invalid DM permission", 400);
  }

  if (removeAvatar !== undefined && typeof removeAvatar !== "boolean") {
    return apiError("Invalid avatar removal flag", 400);
  }

  if (
    avatarUrl !== undefined &&
    avatarUrl !== null &&
    (typeof avatarUrl !== "string" || !avatarUrl.trim())
  ) {
    return apiError("Invalid avatar URL", 400);
  }

  // Sync off keeps no theme on the account, whatever else was sent.
  const themeSyncOff = themeSyncEnabled !== undefined && !themeSyncEnabled;
  if (
    !themeSyncOff &&
    themePreference !== undefined &&
    themePreference !== null &&
    !(typeof themePreference === "string" && isAppTheme(themePreference))
  ) {
    return apiError("Invalid theme preference", 400);
  }

  // A family and a mode come together, beside the preference that names the
  // same look for clients that only know the old ids.
  const family = THEME_FAMILIES.find((known) => known === themeFamily) ?? null;
  const mode = THEME_MODES.find((known) => known === themeMode) ?? null;
  if (
    !themeSyncOff &&
    ((themeFamily ?? null) !== null || (themeMode ?? null) !== null) &&
    !(
      family &&
      mode &&
      typeof themePreference === "string" &&
      isAppTheme(themePreference) &&
      themeFamilyAgrees(themePreference, family, mode)
    )
  ) {
    return apiError("Invalid theme family or mode", 400);
  }

  const normalizedMediaContentFilter =
    mediaContentFilter === undefined
      ? undefined
      : parseMediaContentFilter(mediaContentFilter);
  const normalizedAvatarDisplay =
    avatarDisplay === undefined
      ? undefined
      : normalizeAvatarDisplay(avatarDisplay);
  const normalizedProfileAccentColor =
    profileAccentColor === undefined
      ? undefined
      : profileAccentColor === null
        ? null
        : normalizeHexColor(profileAccentColor);
  const normalizedProfileBackgroundColor =
    profileBackgroundColor === undefined
      ? undefined
      : profileBackgroundColor === null
        ? null
        : normalizeHexColor(profileBackgroundColor);
  const normalizedProfileBannerColor =
    profileBannerColor === undefined
      ? undefined
      : profileBannerColor === null
        ? null
        : normalizeHexColor(profileBannerColor);
  const resolvedSubmittedProfileTheme = applyProfileThemeDefaults({
    profile_accent_color: normalizedProfileAccentColor ?? null,
    profile_background_color: normalizedProfileBackgroundColor ?? null,
    profile_banner_color: normalizedProfileBannerColor ?? null,
  });
  const normalizedDisplayNameStyle =
    displayNameStyle === undefined
      ? undefined
      : displayNameStyle === null
        ? null
        : normalizeDisplayNameStyle(displayNameStyle);

  if (avatarDisplay !== undefined && !normalizedAvatarDisplay) {
    return apiError("Invalid avatar display metadata", 400);
  }

  if (
    profileAccentColor !== undefined &&
    profileAccentColor !== null &&
    !normalizedProfileAccentColor
  ) {
    return apiError("Invalid profile accent color", 400);
  }

  if (
    profileBackgroundColor !== undefined &&
    profileBackgroundColor !== null &&
    !normalizedProfileBackgroundColor
  ) {
    return apiError("Invalid profile background color", 400);
  }

  if (
    profileBannerColor !== undefined &&
    profileBannerColor !== null &&
    !normalizedProfileBannerColor
  ) {
    return apiError("Invalid profile banner color", 400);
  }

  if (
    displayNameStyle !== undefined &&
    displayNameStyle !== null &&
    !normalizedDisplayNameStyle
  ) {
    return apiError("Invalid display name style", 400);
  }

  if (bio !== undefined && bio !== null && typeof bio !== "string") {
    return apiError("Invalid bio", 400);
  }

  if (
    pronouns !== undefined &&
    pronouns !== null &&
    typeof pronouns !== "string"
  ) {
    return apiError("Invalid pronouns", 400);
  }

  const normalizedBio =
    bio === undefined
      ? undefined
      : bio === null
        ? null
        : bio.trim().slice(0, 190) || null;
  const normalizedPronouns =
    pronouns === undefined
      ? undefined
      : pronouns === null
        ? null
        : pronouns.trim().slice(0, 40) || null;

  try {
    const db = getDB();

    // Yap effects, Yap fonts and Wave need allNameStyles, read here from the
    // plan, never from the client. Re-sending the style already saved is
    // fine (the editor sends it on every save), so a lapsed plan can still
    // edit the rest of the profile; it just cannot pick a new Yap style.
    if (usesYapDisplayNameStyle(normalizedDisplayNameStyle)) {
      const entitlement = await getEntitlement(db, userId).catch(
        () => FREE_ENTITLEMENT,
      );
      if (!hasPerk(entitlement, "allNameStyles")) {
        const stored = await db
          .prepare("SELECT display_name_style FROM users WHERE id = ?")
          .bind(userId)
          .first<{ display_name_style: string | null }>();
        const storedStyle = normalizeDisplayNameStyle(
          stored?.display_name_style ?? null,
        );
        if (
          serializeDisplayNameStyle(storedStyle) !==
          serializeDisplayNameStyle(normalizedDisplayNameStyle ?? null)
        ) {
          return apiError("Yap name styles come with Yap Loud", 403);
        }
      }
    }

    if (!removeAvatar && avatarUrl !== undefined && avatarUrl !== null) {
      const ownedUpload = await findUserAvatarUploadByUrl(
        db,
        userId,
        avatarUrl,
      );
      if (!ownedUpload) {
        return apiError("Avatar upload not found", 404);
      }
    }

    // Update D1 (source of truth for profile data)
    const updates: string[] = [];
    const binds: unknown[] = [];

    if (normalizedDisplayName !== undefined) {
      updates.push("display_name = ?");
      binds.push(normalizedDisplayName || null);
    }

    if (normalizedUsername !== undefined) {
      const existingUsername = await db
        .prepare(
          // Also held while its account can still be restored.
          `SELECT id FROM users WHERE lower(username) = ?1 AND id != ?2
           UNION ALL
           SELECT user_id AS id FROM account_deletions
           WHERE reserved_username = ?1 AND user_id != ?2
           LIMIT 1`,
        )
        .bind(normalizedUsername.toLowerCase(), userId)
        .first<{ id: string }>();
      if (existingUsername) {
        return apiError("That username is already taken", 409);
      }

      updates.push("username = ?");
      binds.push(normalizedUsername);
    }

    if (themeSyncOff) {
      updates.push(
        "theme_preference = NULL",
        "theme_family = NULL",
        "theme_mode = NULL",
      );
    } else if (themePreference !== undefined) {
      // A preference alone (a released client) clears the other two.
      updates.push(
        "theme_preference = ?",
        "theme_family = ?",
        "theme_mode = ?",
      );
      binds.push(themePreference, family, mode);
    }

    if (themeSyncEnabled !== undefined) {
      updates.push("theme_sync_enabled = ?");
      binds.push(themeSyncEnabled ? 1 : 0);
    }

    if (normalizedMediaContentFilter !== undefined) {
      updates.push("media_content_filter = ?");
      binds.push(normalizedMediaContentFilter);
    }

    if (shareActivity !== undefined) {
      updates.push("share_activity = ?");
      binds.push(shareActivity ? 1 : 0);
    }

    if (voiceJoinNotify !== undefined) {
      updates.push("voice_join_notify = ?");
      binds.push(voiceJoinNotify ? 1 : 0);
    }

    if (dmPermission !== undefined) {
      updates.push("dm_permission = ?");
      binds.push(dmPermission);
    }

    if (normalizedProfileAccentColor !== undefined) {
      updates.push("profile_accent_color = ?");
      binds.push(resolvedSubmittedProfileTheme.profile_accent_color);
    }

    if (normalizedProfileBackgroundColor !== undefined) {
      updates.push("profile_background_color = ?");
      binds.push(resolvedSubmittedProfileTheme.profile_background_color);
    }

    if (normalizedProfileBannerColor !== undefined) {
      updates.push("profile_banner_color = ?");
      binds.push(resolvedSubmittedProfileTheme.profile_banner_color);
    }

    if (normalizedDisplayNameStyle !== undefined) {
      updates.push("display_name_style = ?");
      binds.push(serializeDisplayNameStyle(normalizedDisplayNameStyle));
    }

    if (normalizedBio !== undefined) {
      updates.push("bio = ?");
      binds.push(normalizedBio);
    }

    if (normalizedPronouns !== undefined) {
      updates.push("pronouns = ?");
      binds.push(normalizedPronouns);
    }

    if (removeAvatar) {
      updates.push("avatar_url = NULL");
      if (normalizedAvatarDisplay !== undefined) {
        updates.push("avatar_display = ?");
        binds.push(serializeAvatarDisplay(normalizedAvatarDisplay));
      } else {
        updates.push("avatar_display = NULL");
      }
    } else if (normalizedAvatarDisplay !== undefined) {
      updates.push("avatar_display = ?");
      binds.push(serializeAvatarDisplay(normalizedAvatarDisplay));
    }

    if (!removeAvatar && avatarUrl !== undefined) {
      updates.push("avatar_url = ?");
      binds.push(avatarUrl);
    }

    const previousUser = await readProfile(db, userId);
    if (updates.length > 0) {
      updates.push("updated_at = ?");
      binds.push(new Date().toISOString());
      const isAvatarSelection =
        !removeAvatar && avatarUrl !== undefined && avatarUrl !== null;
      const updateBinds = [...binds, userId];
      const whereClause = isAvatarSelection
        ? ` WHERE id = ? AND EXISTS (
             SELECT 1 FROM user_avatar_uploads
             WHERE user_id = ? AND avatar_url = ? AND pending_delete = 0
           )`
        : " WHERE id = ?";
      if (isAvatarSelection) {
        updateBinds.push(userId, avatarUrl);
      }

      const updateResult = await withPronounsColumn(db, () =>
        db
          .prepare(`UPDATE users SET ${updates.join(", ")}${whereClause}`)
          .bind(...updateBinds)
          .run(),
      );
      if (isAvatarSelection && updateResult.meta.changes === 0) {
        return apiError("Avatar upload is no longer available", 409);
      }
    }

    // Read back the updated profile
    const updatedUser = await readProfile(db, userId);
    const shown = shownProfile(updatedUser);
    // The user's servers hear a change they can see. After any other save
    // only the user's own sessions hear it.
    const changed =
      JSON.stringify(shown) !== JSON.stringify(shownProfile(previousUser));
    await (changed ? broadcastToUserServers : broadcastToUser)(
      userId,
      "USER_PROFILE_UPDATE",
      {
        user_id: userId,
        ...shown,
        updated_at: updatedUser?.updated_at ?? null,
      },
    );

    if (normalizedMediaContentFilter !== undefined) {
      await broadcastToUser(userId, "USER_PROFILE_UPDATE", {
        user_id: userId,
        media_content_filter:
          updatedUser?.media_content_filter ?? normalizedMediaContentFilter,
        updated_at: updatedUser?.updated_at ?? null,
      });
    }

    // Private: the user's own sessions hear the whole theme in one event, so
    // none of them sees a new preference beside an old family.
    if (themePreference !== undefined || themeSyncEnabled !== undefined) {
      await broadcastToUser(userId, "USER_PROFILE_UPDATE", {
        user_id: userId,
        theme_preference: updatedUser?.theme_preference ?? null,
        theme_sync_enabled: updatedUser?.theme_sync_enabled === 1,
        theme_family: updatedUser?.theme_family ?? null,
        theme_mode: updatedUser?.theme_mode ?? null,
        updated_at: updatedUser?.updated_at ?? null,
      });
    }

    // Private: only the user's own sessions and the gateway (which stops or
    // resumes showing their game activity) hear it.
    if (shareActivity !== undefined) {
      await broadcastToUser(userId, "USER_PROFILE_UPDATE", {
        user_id: userId,
        share_activity: updatedUser
          ? updatedUser.share_activity !== 0
          : shareActivity,
        updated_at: updatedUser?.updated_at ?? null,
      });
    }

    // Private as well: only the user's own sessions hear the voice join switch.
    if (voiceJoinNotify !== undefined) {
      await broadcastToUser(userId, "USER_PROFILE_UPDATE", {
        user_id: userId,
        voice_join_notify: updatedUser
          ? updatedUser.voice_join_notify !== 0
          : voiceJoinNotify,
        updated_at: updatedUser?.updated_at ?? null,
      });
    }

    // Private as well: only the user's own sessions hear who may DM them.
    if (dmPermission !== undefined) {
      await broadcastToUser(userId, "USER_PROFILE_UPDATE", {
        user_id: userId,
        dm_permission: dmPermissionOf(
          updatedUser?.dm_permission ?? dmPermission,
        ),
        updated_at: updatedUser?.updated_at ?? null,
      });
    }

    return apiSuccess({
      user: {
        username: updatedUser?.username,
        display_name: updatedUser?.display_name,
        avatar_url: updatedUser?.avatar_url,
        avatar_display: updatedUser?.avatar_display,
        banner_url: updatedUser?.banner_url,
        banner_content_type: updatedUser?.banner_content_type,
        nameplate_url: updatedUser?.nameplate_url,
        nameplate_content_type: updatedUser?.nameplate_content_type,
        profile_accent_color: shown.profile_accent_color,
        profile_background_color: shown.profile_background_color,
        profile_banner_color: shown.profile_banner_color,
        display_name_style: shown.display_name_style,
        theme_preference: updatedUser?.theme_preference,
        theme_sync_enabled: updatedUser?.theme_sync_enabled === 1,
        theme_family: updatedUser?.theme_family ?? null,
        theme_mode: updatedUser?.theme_mode ?? null,
        media_content_filter: updatedUser?.media_content_filter,
        share_activity: updatedUser ? updatedUser.share_activity !== 0 : true,
        voice_join_notify: updatedUser
          ? updatedUser.voice_join_notify !== 0
          : true,
        dm_permission: dmPermissionOf(updatedUser?.dm_permission),
        bio: updatedUser?.bio,
        pronouns: updatedUser?.pronouns,
        updated_at: updatedUser?.updated_at,
      },
    });
  } catch (err: unknown) {
    log.error("Error:", err);
    if (
      normalizedUsername !== undefined &&
      err instanceof Error &&
      /unique constraint/i.test(err.message)
    ) {
      return apiError("That username is already taken", 409);
    }
    return apiError("Failed to update profile", 500);
  }
};

export const Route = createFileRoute("/api/update-profile")({
  server: {
    handlers: {
      PATCH,
    },
  },
});
