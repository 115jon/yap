import { createFileRoute } from "@tanstack/react-router";

import { apiError, apiSuccess, getDB, requireAuth } from "@/lib/api-helpers";
import { effectiveTier } from "@/lib/entitlements";
import { ServiceError } from "@/lib/service-error";
import { asShownToOthers } from "@/lib/shown-status";
import { isPendingDeletion } from "@/services/account-deletion.service";
import { hasBlocked } from "@/services/connection.service";
import {
  getMe,
  getUserProfileMutuals,
  type UserProfile,
} from "@/services/user.service";

/**
 * What someone else sees of a user, beside the tier, badges and connections.
 * Everything not named here is the user's own: their settings, `updated_at`
 * (it moves when they change one), and any column added later.
 */
const SHOWN_TO_OTHERS = [
  "id",
  "username",
  "display_name",
  "avatar_url",
  "avatar_display",
  "banner_url",
  "banner_content_type",
  "nameplate_url",
  "nameplate_content_type",
  "profile_accent_color",
  "profile_background_color",
  "profile_banner_color",
  "display_name_style",
  "created_at",
  "bio",
  "pronouns",
  "status",
  "custom_status",
] as const satisfies ReadonlyArray<keyof UserProfile>;

const GET = async ({ request, params }: any) => {
  const authResult = await requireAuth(request);
  if (authResult instanceof Response) return authResult;
  const { userId: currentUserId } = authResult;
  const { id: targetUserId } = params;

  const db = getDB();

  try {
    const [user, profile, blocked, pending] = await Promise.all([
      getMe(db, targetUserId),
      getUserProfileMutuals(db, targetUserId, currentUserId),
      hasBlocked(db, targetUserId, currentUserId),
      isPendingDeletion(db, targetUserId),
    ]);
    // Someone else's profile carries only their tier; the plan's dates and
    // source are for the user themselves. Connections are the shown ones
    // only (getMe), and none for someone the user has blocked.
    const shown =
      targetUserId === currentUserId
        ? user
        : {
            ...asShownToOthers(
              Object.fromEntries(
                SHOWN_TO_OTHERS.map((field) => [field, user[field]]),
              ),
            ),
            entitlement: { tier: effectiveTier(user.entitlement) },
            connections: blocked || pending ? [] : (user.connections ?? []),
            // An account waiting for deletion shows as "Deleted user" (its
            // row is blanked) and nothing else.
            badges: pending ? [] : user.badges,
          };
    return apiSuccess({ user: shown, ...profile });
  } catch (e) {
    if (e instanceof ServiceError) {
      return apiError(e.message, e.status, e.code);
    }
    console.error("Failed to fetch user profile:", e);
    return apiError("Failed to fetch profile", 500);
  }
};

export const Route = createFileRoute("/api/users/$id/profile")({
  server: {
    handlers: {
      GET,
    },
  },
});
