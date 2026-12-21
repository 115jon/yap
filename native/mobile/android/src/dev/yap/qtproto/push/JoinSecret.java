package dev.yap.qtproto.push;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

/**
 * The per-install secret a voice join notification's Join action carries
 * (VoiceJoinNotifier, PushShim.handleIntent). The activity is exported, so
 * any app can start it with the open action and "yap.join"; only the
 * notification's own immutable PendingIntent holds the secret, and only a
 * match starts a call. Plain Java (no Android), so VoiceJoinPushTest runs it.
 */
final class JoinSecret {
    private JoinSecret() {}

    private static final int BYTES = 32;
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    /** A new random secret (64 hex digits). */
    static String create() {
        byte[] bytes = new byte[BYTES];
        new SecureRandom().nextBytes(bytes);
        char[] out = new char[BYTES * 2];
        for (int i = 0; i < BYTES; i++) {
            out[i * 2] = HEX[(bytes[i] >> 4) & 0xf];
            out[i * 2 + 1] = HEX[bytes[i] & 0xf];
        }
        return new String(out);
    }

    /** Whether `given` is `expected`, compared in constant time; none or empty never matches. */
    static boolean matches(String expected, String given) {
        if (expected == null || expected.isEmpty() || given == null || given.isEmpty()) return false;
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8), given.getBytes(StandardCharsets.UTF_8));
    }
}
