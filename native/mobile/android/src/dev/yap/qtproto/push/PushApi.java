package dev.yap.qtproto.push;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * The few API calls notifications make while the app is not in front, on
 * the caller's (background) thread, as the Expo app's RalphApi.kt does.
 * Bearer auth with the core's session; never logs the token or message text.
 * With the app in front, the core makes these calls instead (PushShim).
 */
final class PushApi {
    private PushApi() {}

    private static final String TAG = "yap-push";
    private static final int TIMEOUT_MS = 10_000;
    /** The shortest timeout a deadline-bound call starts with. */
    private static final int MIN_TIMEOUT_MS = 1_000;
    /** request() without a deadline: TIMEOUT_MS each way. */
    static final long NO_DEADLINE = Long.MIN_VALUE;
    private static final int AVATAR_TIMEOUT_MS = 5_000;
    private static final int AVATAR_PX = 192;
    private static final int AVATAR_MAX_BYTES = 4 * 1024 * 1024;

    /** POST /api/channels/:id/messages, as a reply. The status, or -1 offline. */
    static int reply(PushStore.Session session, String channelId, String messageId, String content) {
        try {
            JSONObject body = new JSONObject()
                    .put("content", content)
                    // The echo over the gateway finds the send by its nonce.
                    .put("nonce", UUID.randomUUID().toString());
            if (messageId != null && !messageId.isEmpty()) body.put("reply_to_id", messageId);
            return request(session, "POST",
                    "/api/channels/" + Uri.encode(channelId) + "/messages", body.toString());
        } catch (JSONException e) {
            return -1;
        }
    }

    /** PUT /api/channels/:id/read-state, done by `deadline` (elapsedRealtime). */
    static int markRead(PushStore.Session session, String channelId, long deadline) {
        return request(session, "PUT", "/api/channels/" + Uri.encode(channelId) + "/read-state", "{}",
                deadline);
    }

    /**
     * The conversation's unread notifications marked read, as the core's
     * Mark as read does while the app runs (toast_mark_read): the read state
     * alone leaves its mentions counted on every device. GET the unread
     * ones (the core's own page, 100), PATCH those of this channel. The
     * PATCH's status, 0 when there was nothing to mark, -1 on a failure
     * (or `deadline`, elapsedRealtime, passed first).
     */
    static int markNotificationsRead(PushStore.Session session, String channelId, long deadline) {
        String body = get(session, "/api/notifications?limit=100&unread=true", deadline);
        if (body == null) return -1;
        try {
            JSONObject json = new JSONObject(body);
            JSONObject data = json.optJSONObject("data");
            JSONArray list = (data != null ? data : json).optJSONArray("notifications");
            if (list == null) return -1;
            List<String> ids = new ArrayList<>();
            for (int i = 0; i < list.length(); i++) {
                JSONObject n = list.optJSONObject(i);
                if (n != null && channelId.equals(n.optString("channel_id")) && !n.optBoolean("is_read")) {
                    String id = n.optString("id");
                    if (!id.isEmpty()) ids.add(id);
                }
            }
            if (ids.isEmpty()) return 0;
            String patch = new JSONObject().put("ids", new JSONArray(ids)).toString();
            return request(session, "PATCH", "/api/notifications", patch, deadline);
        } catch (JSONException e) {
            Log.w(TAG, "notifications: unreadable answer");
            return -1;
        }
    }

    /**
     * POST /api/calls/:id/accept or /decline (`answer`): a ring answered
     * from its notification or the lock screen, where the gateway may not
     * be up yet (the Expo app's IncomingCalls.tellServer). The status, or
     * -1 offline.
     */
    static int answerCall(PushStore.Session session, String callId, String answer) {
        return request(session, "POST", "/api/calls/" + Uri.encode(callId) + "/" + answer, "{}");
    }

    /** What notificationText found. */
    static final class NotificationText {
        /** The server says the user may not see it (deleted, left, blocked). */
        final boolean gone;
        final String senderName;
        final String senderAvatar;
        final String conversation;
        final String serverName;
        final String preview;

        NotificationText(boolean gone, String senderName, String senderAvatar, String conversation,
                String serverName, String preview) {
            this.gone = gone;
            this.senderName = senderName;
            this.senderAvatar = senderAvatar;
            this.conversation = conversation;
            this.serverName = serverName;
            this.preview = preview;
        }
    }

    private static final NotificationText GONE = new NotificationText(true, null, null, null, null, null);
    /** The server's own 404 for a notification the user may not see. */
    private static final String NOT_FOUND_CODE = "NOTIFICATION_NOT_FOUND";

    /**
     * GET /api/notifications/:id/push, done by `deadline` (elapsedRealtime):
     * the text a push left out. GONE when the server says the user may not
     * see it; null on any other failure (offline, signed out, out of time,
     * an unreadable answer), which shows the fallback. Never logs the text.
     */
    static NotificationText notificationText(PushStore.Session session, String notificationId,
            long deadline) {
        Answer answer = fetch(session,
                "/api/notifications/" + Uri.encode(notificationId) + "/push", deadline);
        if (answer == null) return null;
        try {
            JSONObject json = new JSONObject(answer.body);
            if (answer.status == 404) {
                return NOT_FOUND_CODE.equals(json.optString("code")) ? GONE : null;
            }
            if (answer.status < 200 || answer.status > 299) return null;
            JSONObject data = json.optJSONObject("data");
            if (data != null) json = data;
            JSONObject sender = json.optJSONObject("sender");
            String preview = optString(json, "preview");
            if (sender == null || preview == null) return null;
            return new NotificationText(false, optString(sender, "name"), optString(sender, "avatar_url"),
                    optString(json, "conversation"), optString(json, "server_name"), preview);
        } catch (JSONException e) {
            Log.w(TAG, "notification text: unreadable answer");
            return null;
        }
    }

    /** What voiceJoinText found: a notification's words. */
    static final class VoiceJoinText {
        final String title;
        final String text;
        /** Null when the server names no face. */
        final String avatarUrl;

        VoiceJoinText(String title, String text, String avatarUrl) {
            this.title = title;
            this.text = text;
            this.avatarUrl = avatarUrl;
        }
    }

    /**
     * GET /api/push/voice-join, done by `deadline` (elapsedRealtime): the
     * words for a voice join push, which carries ids only. Only a 200 with
     * a title and text gives them; a 204 (the server says draw nothing:
     * the setting is off, the channel muted, the user is in it) or any
     * failure gives null. Never logs the text.
     */
    static VoiceJoinText voiceJoinText(PushStore.Session session, YapPush.VoiceJoin push, long deadline) {
        StringBuilder users = new StringBuilder();
        for (String id : push.userIds) {
            if (users.length() > 0) users.append(',');
            users.append(id);
        }
        Answer answer = fetch(session,
                "/api/push/voice-join?channel=" + Uri.encode(push.channelId)
                        + "&users=" + Uri.encode(users.toString())
                        + "&count=" + push.count,
                deadline);
        if (answer == null) return null;
        if (answer.status != 200) {
            if (answer.status != 204) Log.w(TAG, "voice join text: HTTP " + answer.status);
            return null;
        }
        try {
            JSONObject json = new JSONObject(answer.body);
            JSONObject data = json.optJSONObject("data");
            if (data != null) json = data;
            String title = optString(json, "title");
            String text = optString(json, "text");
            if (title == null || text == null) return null;
            return new VoiceJoinText(title, text, optString(json, "avatar_url"));
        } catch (JSONException e) {
            Log.w(TAG, "voice join text: unreadable answer");
            return null;
        }
    }

    /** A non-empty string at `key`; null when missing, null or empty. */
    private static String optString(JSONObject json, String key) {
        if (json.isNull(key)) return null;
        String value = json.optString(key, "");
        return value.isEmpty() ? null : value;
    }

    /** POST /api/push-tokens (a rotated token, the app not running). */
    static int register(PushStore.Session session, String token) {
        try {
            String body = new JSONObject()
                    .put("token", token)
                    .put("platform", "android")
                    .put("app_variant", "qt")
                    .put("push_format", "native")
                    .toString();
            return request(session, "POST", "/api/push-tokens", body);
        } catch (JSONException e) {
            return -1;
        }
    }

    private static int request(PushStore.Session session, String method, String path, String body) {
        return request(session, method, path, body, NO_DEADLINE);
    }

    /**
     * The connect and read timeouts for a call that must end by `deadline`
     * (elapsedRealtime): each half of what is left, at most TIMEOUT_MS;
     * 0 when the deadline has passed (no call).
     */
    private static int timeout(long deadline) {
        if (deadline == NO_DEADLINE) return TIMEOUT_MS;
        long left = deadline - SystemClock.elapsedRealtime();
        if (left < 2 * MIN_TIMEOUT_MS) return 0;
        return (int) Math.min(TIMEOUT_MS, left / 2);
    }

    private static int request(PushStore.Session session, String method, String path, String body,
            long deadline) {
        int timeout = timeout(deadline);
        if (timeout == 0) {
            Log.w(TAG, method + " skipped: out of time");
            return -1;
        }
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(session.apiBase + path).openConnection();
            connection.setRequestMethod(method);
            connection.setConnectTimeout(timeout);
            connection.setReadTimeout(timeout);
            connection.setDoOutput(true);
            connection.setRequestProperty("Authorization", "Bearer " + session.token);
            connection.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body.getBytes(StandardCharsets.UTF_8));
            }
            return connection.getResponseCode();
        } catch (Exception e) {
            Log.w(TAG, method + " failed: " + e.getClass().getSimpleName());
            return -1;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /** A GET's body on a 2xx, else null. */
    private static String get(PushStore.Session session, String path, long deadline) {
        Answer answer = fetch(session, path, deadline);
        if (answer == null) return null;
        if (answer.status < 200 || answer.status > 299) {
            Log.w(TAG, "GET: HTTP " + answer.status);
            return null;
        }
        return answer.body;
    }

    /** A GET's status and body (an error's too). */
    private static final class Answer {
        final int status;
        final String body;

        Answer(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    /** The largest answer read: a JSON object of a few fields. */
    private static final int MAX_ANSWER_BYTES = 1024 * 1024;

    /** A GET by `deadline`; null offline, out of time or past MAX_ANSWER_BYTES. */
    private static Answer fetch(PushStore.Session session, String path, long deadline) {
        int timeout = timeout(deadline);
        if (timeout == 0) {
            Log.w(TAG, "GET skipped: out of time");
            return null;
        }
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(session.apiBase + path).openConnection();
            connection.setConnectTimeout(timeout);
            connection.setReadTimeout(timeout);
            connection.setRequestProperty("Authorization", "Bearer " + session.token);
            int status = connection.getResponseCode();
            InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (stream == null) return new Answer(status, "");
            try (InputStream in = stream) {
                ByteArrayOutputStream all = new ByteArrayOutputStream();
                byte[] buffer = new byte[16 * 1024];
                int n;
                while ((n = in.read(buffer)) > 0) {
                    all.write(buffer, 0, n);
                    if (all.size() > MAX_ANSWER_BYTES) return null;
                }
                return new Answer(status, all.toString(StandardCharsets.UTF_8.name()));
            }
        } catch (Exception e) {
            Log.w(TAG, "GET failed: " + e.getClass().getSimpleName());
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /** An avatar, downsampled to about notification size; null on any failure. */
    static Bitmap avatar(PushStore.Session session, String url) {
        String absolute = session != null ? session.absolute(url) : url;
        if (!absolute.startsWith("https://")) return null;
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(absolute).openConnection();
            connection.setConnectTimeout(AVATAR_TIMEOUT_MS);
            connection.setReadTimeout(AVATAR_TIMEOUT_MS);
            if (session != null && session.owns(absolute)) {
                connection.setRequestProperty("Authorization", "Bearer " + session.token);
            }
            int status = connection.getResponseCode();
            if (status < 200 || status > 299) {
                Log.w(TAG, "avatar: HTTP " + status);
                return null;
            }
            byte[] bytes;
            try (InputStream in = connection.getInputStream()) {
                ByteArrayOutputStream all = new ByteArrayOutputStream();
                byte[] buffer = new byte[16 * 1024];
                int n;
                while ((n = in.read(buffer)) > 0) {
                    all.write(buffer, 0, n);
                    if (all.size() > AVATAR_MAX_BYTES) return null;
                }
                bytes = all.toByteArray();
            }
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            int sample = 1;
            while (bounds.outWidth / (sample * 2) >= AVATAR_PX
                    && bounds.outHeight / (sample * 2) >= AVATAR_PX) {
                sample *= 2;
            }
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = sample;
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        } catch (Exception e) {
            Log.w(TAG, "avatar: " + e.getClass().getSimpleName());
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
