import { createFileRoute } from "@tanstack/react-router";

import {
  apiError,
  apiSuccess,
  genId,
  getBucket,
  getDB,
  requireAuth,
} from "@/lib/api-helpers";
import { cacheDel, CacheKey } from "@/lib/cache";
import { logger } from "@/lib/logger";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { checkRateLimitDO, RATE_LIMITS } from "@/lib/rate-limit";
import { requireChannelAccess } from "@/lib/require-channel-access";
import {
  getUserChannelPermissions,
  getUserPermissions,
} from "@/lib/require-permission";
import { tooLargeMessage, uploadLimitFor } from "@/lib/upload-limits";
import { FREE_ENTITLEMENT } from "@/lib/entitlements";
import { getEntitlement } from "@/services/entitlement.service";
import { getSoundboardUploadUrl } from "@/lib/voice/soundboard-media";
import { featurePaused } from "@/services/site-flags.service";
import {
  metadataResponseFields,
  stripMetadataFromFile,
} from "@/lib/upload-metadata/strip-upload";

const SOUNDBOARD_AUDIO_TYPES_BY_EXTENSION: Record<string, string> = {
  aac: "audio/aac",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  opus: "audio/opus",
  wav: "audio/wav",
  weba: "audio/webm",
};

function getFileExtension(filename: string) {
  return filename.split(".").pop()?.toLowerCase() ?? "";
}

function inferSoundboardContentType(file: File) {
  if (file.type.startsWith("audio/")) return file.type;
  return (
    SOUNDBOARD_AUDIO_TYPES_BY_EXTENSION[getFileExtension(file.name)] ?? null
  );
}

// POST /api/channels/:id/messages/upload — upload file attachment
export const POST = async ({ request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;
  const { id: channelId } = params;

  // Rate limit: file upload limits (global DO limit)
  const rl = await checkRateLimitDO(
    userId,
    "file-upload",
    RATE_LIMITS.FILE_UPLOAD,
  );
  if (rl) return rl;

  // Verify channel access
  const accessResult = await requireChannelAccess(userId, channelId);
  if (accessResult instanceof Response) return accessResult;

  // Enforce ATTACH_FILES permission for server channels
  const { serverId } = accessResult as { serverId: string | null };
  if (serverId) {
    const channelPermissions = await getUserChannelPermissions(
      serverId,
      channelId,
      userId,
    );
    if (
      channelPermissions === null ||
      !hasPermission(channelPermissions, PERMISSIONS.ATTACH_FILES)
    ) {
      return apiError("You do not have permission to upload files", 403);
    }
  }

  const formData = await request.formData();
  const file = formData.get("file") as File | null;
  const messageId = formData.get("message_id") as string | null;
  const purpose = formData.get("purpose") as string | null;
  const isSoundboardUpload = purpose === "soundboard";

  if (!file) {
    return apiError("No file provided", 400);
  }

  if (isSoundboardUpload) {
    const paused = await featurePaused("soundboardUploads", request);
    if (paused) return paused;
  }

  if (isSoundboardUpload && !serverId) {
    return apiError("Soundboard uploads require a server channel", 400);
  }

  // The plan decides the limit (bigUploads), read here, never from the
  // client, and only for a file over the free limit (most are not). If it
  // cannot be read, the free limit applies.
  const uploadKind = isSoundboardUpload ? "soundboard" : "attachment";
  let uploadLimit = uploadLimitFor(FREE_ENTITLEMENT, uploadKind);
  if (file.size > uploadLimit) {
    const entitlement = await getEntitlement(getDB(), userId).catch(
      () => FREE_ENTITLEMENT,
    );
    uploadLimit = uploadLimitFor(entitlement, uploadKind);
  }
  if (file.size > uploadLimit) {
    return apiError(tooLargeMessage("File", uploadLimit), 413);
  }

  // Accept any MIME type — security is enforced at the serving layer
  const contentType = isSoundboardUpload
    ? inferSoundboardContentType(file)
    : file.type || "application/octet-stream";

  if (!contentType) {
    return apiError("Only audio files can be uploaded to the soundboard", 400);
  }

  const normalizedMessageId = messageId?.trim() || null;
  if (isSoundboardUpload && normalizedMessageId) {
    return apiError(
      "Soundboard uploads cannot be associated with messages",
      400,
    );
  }

  const db = getDB();
  if (normalizedMessageId) {
    const message = await db
      .prepare(
        `SELECT id, author_id FROM messages WHERE id = ? AND channel_id = ? LIMIT 1`,
      )
      .bind(normalizedMessageId, channelId)
      .first<{ id: string; author_id: string }>();
    if (!message) {
      return apiError("Message not found in this channel", 400);
    }
    if (message.author_id !== userId) {
      // Moderating someone's message is a server-wide permission.
      const serverPermissions = serverId
        ? await getUserPermissions(serverId, userId)
        : null;
      if (
        serverPermissions === null ||
        !hasPermission(serverPermissions, PERMISSIONS.MANAGE_MESSAGES)
      ) {
        return apiError(
          "You do not have permission to attach files to this message",
          403,
        );
      }
    }
  }

  const bucket = getBucket();
  const attachmentId = genId();
  const now = new Date().toISOString();

  const key = `attachments/${channelId}/${attachmentId}/${file.name}`;

  // Location, camera and other metadata come out before R2 sees the file.
  // A file with nothing to strip goes up as the File itself, not a second
  // in-memory copy of it.
  const { body, scan: metadata } = await stripMetadataFromFile(file, {
    route: isSoundboardUpload ? "soundboard" : "attachment",
    userId,
    channelId,
    attachmentId,
  });
  await bucket.put(key, body, {
    httpMetadata: { contentType },
  });

  // Insert into the attachments table
  try {
    await db
      .prepare(
        `INSERT INTO attachments (id, message_id, channel_id, soundboard_server_id, filename, file_key, content_type, size_bytes, user_id, created_at, sound_name, sound_emoji, sound_volume)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        attachmentId,
        isSoundboardUpload ? null : normalizedMessageId,
        isSoundboardUpload ? null : channelId,
        isSoundboardUpload ? serverId : null,
        file.name,
        key,
        contentType,
        file.size,
        userId,
        now,
        formData.get("sound_name") as string | null,
        formData.get("sound_emoji") as string | null,
        formData.has("sound_volume")
          ? Number(formData.get("sound_volume"))
          : 1.0,
      )
      .run();
  } catch (error) {
    logger.error("attachment_insert_failed", {
      attachmentId,
      channelId,
      error: error instanceof Error ? error.message : String(error),
    });
    try {
      await bucket.delete(key);
    } catch (cleanupError) {
      logger.error("attachment_upload_cleanup_failed", {
        attachmentId,
        channelId,
        error:
          cleanupError instanceof Error
            ? cleanupError.message
            : String(cleanupError),
      });
    }
    return apiError("Failed to save uploaded file", 500);
  }

  logger.info("file_uploaded", {
    userId,
    channelId,
    attachmentId,
    filename: file.name,
    contentType,
    sizeBytes: file.size,
  });

  if (isSoundboardUpload && serverId) {
    await cacheDel(CacheKey.serverSoundboard(serverId));
  }

  return apiSuccess(
    {
      id: attachmentId,
      file_url: isSoundboardUpload
        ? getSoundboardUploadUrl(attachmentId)
        : `/api/${key}`,
      file_name: file.name,
      file_size: file.size,
      content_type: contentType,
      ...metadataResponseFields(metadata),
    },
    201,
  );
};

export const Route = createFileRoute("/api/channels/$id/messages/upload")({
  server: {
    handlers: {
      POST,
    },
  },
});
