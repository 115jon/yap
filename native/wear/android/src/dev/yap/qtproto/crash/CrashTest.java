// No crash test trigger in the watch app (the phone's is android/crash-test
// in native/mobile, built only with YAP_CRASH_TEST=1): the empty class
// android-common's CrashReports.test() calls.
package dev.yap.qtproto.crash;

final class CrashTest {
    private CrashTest() {}

    static void handle(android.content.Intent intent) {}
}
