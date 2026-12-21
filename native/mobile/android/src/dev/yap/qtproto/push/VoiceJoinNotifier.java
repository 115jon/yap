package dev.yap.qtproto.push;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.graphics.drawable.IconCompat;

import dev.yap.qtproto.voice.VoiceService;
import dev.yap.qtproto.voice.VoiceShim;

/**
 * "Ada joined General" (a `voice_join` push): one quiet notification per
 * voice channel, updated in place while more people join, gone after five
 * minutes, when the channel is opened in the app, when Join is tapped and
 * whenever the app comes to the front (PushShim.onResume); none is drawn
 * with the app in front. Tapping it opens the channel's server; Join also
 * joins the call, but only with this install's secret (JoinSecret,
 * PushShim.handleIntent, then the core). The words come from the API
 * (PushApi.voiceJoinText): the push has ids only, and the server decides
 * whether anything is drawn at all (the setting, mutes, being in the call).
 * FCM delivers one push at a time on one thread, so a voice join never
 * holds it for more than WORK_BUDGET_MS, and an old one is dropped unread.
 */
final class VoiceJoinNotifier {
    private VoiceJoinNotifier() {}

    private static final String TAG = "yap-push";

    /** Silent, and its own switch in the system settings. */
    static final String CHANNEL = "voice_joins";
    private static final String TAG_PREFIX = "voice-join:";
    /** One id for all: the tag (the channel id) tells them apart. */
    private static final int NOTIFICATION_ID = 0x5962;
    private static final long TIMEOUT_MS = 5 * 60 * 1000L;
    /** Set on the Join action's open intent (PushShim.handleIntent reads it). */
    static final String EXTRA_JOIN = "yap.join";
    /** The Join action's proof it is ours (JoinSecret). */
    static final String EXTRA_JOIN_SECRET = "yap.join_secret";
    /** The most a push may take (the text, then the avatar): FCM waits for it. */
    private static final long WORK_BUDGET_MS = 3_000;
    /** Without this much of the budget left the avatar is skipped. */
    private static final long AVATAR_MIN_LEFT_MS = 1_000;

    static void ensureChannel(Context context) {
        NotificationManagerCompat.from(context).createNotificationChannel(
                new NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
                        .setName("Voice channels")
                        .setDescription("When someone joins a voice channel")
                        // Silent by the channel's own definition: a channel's
                        // settings are frozen once it exists on a device.
                        .setSound(null, null)
                        .setVibrationEnabled(false)
                        .build());
    }

    /** Draws (or updates) the channel's notification, or nothing. */
    @SuppressLint("MissingPermission")
    static void show(Context context, YapPush.VoiceJoin push) {
        // Late (the phone was off, or FCM held it): not news anymore.
        if (push.stale(System.currentTimeMillis())) return;
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        if (!manager.areNotificationsEnabled()) return;
        // In front, the app shows who joined.
        if (MessageNotifier.inForeground()) return;
        PushStore.Session session = PushStore.session(context);
        if (session == null) return;
        long deadline = SystemClock.elapsedRealtime() + WORK_BUDGET_MS;
        PushApi.VoiceJoinText words = MessageNotifier.bounded(
                () -> PushApi.voiceJoinText(session, push, deadline), deadline);
        // 204 or a failure: the server said nothing is drawn, or we cannot tell.
        if (words == null) return;

        Bitmap avatar = null;
        if (words.avatarUrl != null && deadline - SystemClock.elapsedRealtime() >= AVATAR_MIN_LEFT_MS) {
            final String url = words.avatarUrl;
            Bitmap bitmap = MessageNotifier.bounded(() -> PushApi.avatar(session, url), deadline);
            if (bitmap != null) avatar = MessageNotifier.circle(bitmap);
        }

        // The fetches took time: the app may be in front now, or signed out
        // (forgetAll, on the Qt thread).
        if (MessageNotifier.inForeground()) return;
        if (PushStore.session(context) == null) return;
        ensureChannel(context);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(MessageNotifier.drawable(context, "yap_notify_small"))
                .setColor(MessageNotifier.accent(context))
                .setContentTitle(words.title)
                .setContentText(words.text)
                .setCategory(NotificationCompat.CATEGORY_SOCIAL)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .setShowWhen(true)
                .setWhen(push.at)
                .setTimeoutAfter(TIMEOUT_MS)
                .setContentIntent(open(context, push, false));
        if (avatar != null) builder.setLargeIcon(avatar);
        // Joining while in a call would drop it: tapping opens the app only.
        if (!VoiceShim.inCall() && !VoiceService.running()) {
            builder.addAction(new NotificationCompat.Action.Builder(
                    IconCompat.createWithResource(context, MessageNotifier.drawable(context, "yap_notify_small")),
                    "Join", open(context, push, true)).build());
        }
        Notification notification = builder.build();
        try {
            manager.notify(TAG_PREFIX + push.channelId, NOTIFICATION_ID, notification);
        } catch (RuntimeException e) {
            Log.w(TAG, "could not post a voice join", e);
        }
    }

    /** The channel was opened (or the account signed out): its notification goes. */
    static void cancel(Context context, String channelId) {
        NotificationManagerCompat.from(context).cancel(TAG_PREFIX + channelId, NOTIFICATION_ID);
    }

    static void forgetAll(Context context) {
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        for (StatusBarNotification active : manager.getActiveNotifications()) {
            String tag = active.getTag();
            if (active.getId() == NOTIFICATION_ID && tag != null && tag.startsWith(TAG_PREFIX)) {
                manager.cancel(tag, NOTIFICATION_ID);
            }
        }
    }

    /**
     * Opens the app at the channel (PushShim.handleIntent reads it), with
     * `join` also joining its call. The two differ only in extras, which
     * PendingIntent ignores, so each has its own data (never a message
     * notification's, which has none) as well as its own request code: a
     * request code collision cannot turn one into another.
     */
    private static PendingIntent open(Context context, YapPush.VoiceJoin push, boolean join) {
        Intent intent = new Intent(MessageNotifier.ACTION_OPEN)
                .setClassName(context, MessageNotifier.ACTIVITY)
                .putExtra(MessageNotifier.EXTRA_CHANNEL, push.channelId)
                .putExtra(MessageNotifier.EXTRA_SERVER, push.serverId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.setData(Uri.fromParts("yap-voice-join", push.channelId + (join ? "/join" : "/open"), null));
        if (join) {
            intent.putExtra(EXTRA_JOIN, 1).putExtra(EXTRA_JOIN_SECRET, PushStore.joinSecret(context));
        }
        int request = (TAG_PREFIX + push.channelId).hashCode() * 2 + (join ? 1 : 0);
        return PendingIntent.getActivity(context, request, intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
