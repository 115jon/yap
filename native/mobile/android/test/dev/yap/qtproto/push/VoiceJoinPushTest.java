package dev.yap.qtproto.push;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The voice join push's parser, on any JVM (no JUnit, no Android):
 * native-mobile.yml compiles it with YapPush and runs main(), which exits 1
 * on a failure.
 *
 *   javac -d out android/src/dev/yap/qtproto/push/YapPush.java \
 *       android/test/dev/yap/qtproto/push/VoiceJoinPushTest.java
 *   java -cp out dev.yap.qtproto.push.VoiceJoinPushTest
 */
public final class VoiceJoinPushTest {
    private static final List<String> failures = new ArrayList<>();
    private static int passed;

    public static void main(String[] args) {
        shouldReadAVoiceJoin();
        shouldCapTheNamedJoinersAtThree();
        shouldTolerateSpacesAndRepeats();
        shouldReadTheTimeAsEpochOrIso();
        shouldDefaultTheCountToTheNamedJoiners();
        shouldRejectOtherKindsAndFormats();
        shouldRejectMissingIds();
        shouldRejectABadCount();
        shouldLeaveOtherPushesAlone();
        shouldDropAnOldJoin();
        shouldMakeAnUnguessableSecret();
        shouldJoinOnlyWithTheSecret();
        for (String failure : failures) System.err.println("FAIL " + failure);
        System.out.println(passed + " passed, " + failures.size() + " failed");
        if (!failures.isEmpty()) System.exit(1);
    }

    private static void check(String name, boolean ok, String detail) {
        if (ok) passed++;
        else failures.add(name + ": " + detail);
    }

    private static Map<String, String> push(String... pairs) {
        Map<String, String> data = new HashMap<>();
        data.put("ralph", "2");
        data.put("kind", "voice_join");
        data.put("channelId", "c1");
        data.put("serverId", "s1");
        data.put("userIds", "a,b");
        data.put("count", "2");
        data.put("at", "1765000000000");
        for (int i = 0; i < pairs.length; i += 2) {
            if (pairs[i + 1] == null) data.remove(pairs[i]);
            else data.put(pairs[i], pairs[i + 1]);
        }
        return data;
    }

    static void shouldReadAVoiceJoin() {
        YapPush.VoiceJoin v = YapPush.voiceJoin(push());
        check("read", v != null, "null");
        if (v == null) return;
        check("read channel", "c1".equals(v.channelId), v.channelId);
        check("read server", "s1".equals(v.serverId), v.serverId);
        check("read users", Arrays.asList("a", "b").equals(v.userIds), String.valueOf(v.userIds));
        check("read count", v.count == 2, "count " + v.count);
        check("read at", v.at == 1765000000000L, "at " + v.at);
    }

    static void shouldCapTheNamedJoinersAtThree() {
        YapPush.VoiceJoin v = YapPush.voiceJoin(push("userIds", "a,b,c,d,e", "count", "5"));
        check("cap", v != null && v.userIds.size() == 3, String.valueOf(v == null ? null : v.userIds));
        check("cap keeps order", v != null && Arrays.asList("a", "b", "c").equals(v.userIds),
                String.valueOf(v == null ? null : v.userIds));
        check("cap keeps the count", v != null && v.count == 5, "count " + (v == null ? -1 : v.count));
    }

    static void shouldTolerateSpacesAndRepeats() {
        YapPush.VoiceJoin v = YapPush.voiceJoin(push("userIds", " a, ,b,,a ", "count", "2"));
        check("spaces", v != null && Arrays.asList("a", "b").equals(v.userIds),
                String.valueOf(v == null ? null : v.userIds));
    }

    static void shouldReadTheTimeAsEpochOrIso() {
        YapPush.VoiceJoin iso = YapPush.voiceJoin(push("at", "2025-12-06T05:46:40Z"));
        check("iso at", iso != null && iso.at == 1765000000000L, "at " + (iso == null ? -1 : iso.at));
        long before = System.currentTimeMillis();
        YapPush.VoiceJoin none = YapPush.voiceJoin(push("at", "soon"));
        check("bad at is now", none != null && none.at >= before, "at " + (none == null ? -1 : none.at));
        YapPush.VoiceJoin missing = YapPush.voiceJoin(push("at", null));
        check("missing at is now", missing != null && missing.at >= before, "at " + (missing == null ? -1 : missing.at));
    }

    static void shouldDefaultTheCountToTheNamedJoiners() {
        YapPush.VoiceJoin v = YapPush.voiceJoin(push("count", null));
        check("default count", v != null && v.count == 2, "count " + (v == null ? -1 : v.count));
        YapPush.VoiceJoin empty = YapPush.voiceJoin(push("count", ""));
        check("empty count", empty != null && empty.count == 2, "count " + (empty == null ? -1 : empty.count));
    }

    static void shouldRejectOtherKindsAndFormats() {
        check("kind", YapPush.voiceJoin(push("kind", "message")) == null, "a message read as a join");
        check("no kind", YapPush.voiceJoin(push("kind", null)) == null, "no kind accepted");
        check("format", YapPush.voiceJoin(push("ralph", "1")) == null, "another format accepted");
        check("not ours", YapPush.voiceJoin(push("ralph", null)) == null, "not ours accepted");
    }

    static void shouldRejectMissingIds() {
        check("no channel", YapPush.voiceJoin(push("channelId", null)) == null, "accepted");
        check("empty channel", YapPush.voiceJoin(push("channelId", "")) == null, "accepted");
        check("no server", YapPush.voiceJoin(push("serverId", null)) == null, "accepted");
        check("no users", YapPush.voiceJoin(push("userIds", null)) == null, "accepted");
        check("empty users", YapPush.voiceJoin(push("userIds", "")) == null, "accepted");
        check("only commas", YapPush.voiceJoin(push("userIds", " , ,")) == null, "accepted");
    }

    static void shouldRejectABadCount() {
        check("word count", YapPush.voiceJoin(push("count", "many")) == null, "accepted");
        check("zero count", YapPush.voiceJoin(push("count", "0")) == null, "accepted");
        check("negative count", YapPush.voiceJoin(push("count", "-3")) == null, "accepted");
        check("huge count", YapPush.voiceJoin(push("count", "99999999999")) == null, "accepted");
    }

    static void shouldLeaveOtherPushesAlone() {
        Map<String, String> message = push("kind", "message", "messageId", "m1", "senderId", "u1");
        check("message still a message", YapPush.message(message) != null, "message lost");
        check("join is not a message", YapPush.message(push()) == null, "join read as message");
        check("join is not a read", YapPush.readChannel(push()) == null, "join read as read");
    }

    static void shouldDropAnOldJoin() {
        YapPush.VoiceJoin v = YapPush.voiceJoin(push());
        if (v == null) {
            check("old join read", false, "null");
            return;
        }
        long at = v.at;
        check("fresh", !v.stale(at), "stale at once");
        check("a minute old", !v.stale(at + 60_000), "stale after a minute");
        check("exactly five minutes", !v.stale(at + YapPush.VoiceJoin.MAX_AGE_MS), "stale at the limit");
        check("six minutes old", v.stale(at + 6 * 60_000), "fresh after six minutes");
        check("from the future", !v.stale(at - 60_000), "stale before it happened");
    }

    static void shouldMakeAnUnguessableSecret() {
        String a = JoinSecret.create();
        String b = JoinSecret.create();
        check("secret length", a.length() == 64, "length " + a.length());
        check("secret is hex", a.matches("[0-9a-f]+"), a);
        check("secrets differ", !a.equals(b), "two equal secrets");
    }

    static void shouldJoinOnlyWithTheSecret() {
        String secret = JoinSecret.create();
        check("the secret matches", JoinSecret.matches(secret, secret), "own secret refused");
        check("a copy matches", JoinSecret.matches(secret, new String(secret.toCharArray())), "copy refused");
        check("no secret given", !JoinSecret.matches(secret, null), "forged join accepted");
        check("empty secret given", !JoinSecret.matches(secret, ""), "empty accepted");
        check("another secret", !JoinSecret.matches(secret, JoinSecret.create()), "wrong secret accepted");
        check("a prefix", !JoinSecret.matches(secret, secret.substring(0, 63)), "prefix accepted");
        check("a longer one", !JoinSecret.matches(secret, secret + "0"), "longer accepted");
        check("one digit off", !JoinSecret.matches(secret, flip(secret)), "near miss accepted");
        check("none stored, none given", !JoinSecret.matches(null, null), "null matched null");
        check("none stored", !JoinSecret.matches(null, secret), "accepted without a stored secret");
        check("empty stored, empty given", !JoinSecret.matches("", ""), "empty matched empty");
    }

    private static String flip(String hex) {
        char last = hex.charAt(hex.length() - 1);
        return hex.substring(0, hex.length() - 1) + (last == '0' ? '1' : '0');
    }
}
