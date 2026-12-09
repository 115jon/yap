package dev.yap.wear;

import android.app.RemoteInput;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.ViewConfiguration;

import androidx.annotation.NonNull;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.LifecycleOwner;
import androidx.lifecycle.LifecycleRegistry;
import androidx.wear.ambient.AmbientLifecycleObserver;
import androidx.wear.ambient.AmbientLifecycleObserverKt;
import androidx.wear.input.RemoteInputIntentHelper;

import org.qtproject.qt.android.bindings.QtActivity;

import java.lang.ref.WeakReference;
import java.util.Collections;

/**
 * Qt's activity for a watch: the rotary crown, system back, the ambient
 * state and its minute tick, and the reply input, forwarded to and from QML
 * over JNI (cpp/main.cpp registers the natives, then calls attach()).
 *
 * Nothing here blocks on Qt: every native call is answered at once (C++
 * queues the work to its own thread), and what C++ asks of Android
 * (finishApp, requestReply) is posted to this thread, not run in the call.
 *
 * Qt's input path drops the crown (QtInputDelegate.sendGenericMotionEvent only
 * takes SOURCE_CLASS_POINTER sources and reads AXIS_HSCROLL/VSCROLL; the
 * crown is SOURCE_ROTARY_ENCODER and AXIS_SCROLL), so it is taken here before
 * Qt sees it.
 *
 * QtActivity is a plain Activity, not a LifecycleOwner, which the ambient
 * observer needs: this class is one, driven from the activity's callbacks.
 */
public class WearActivity extends QtActivity implements LifecycleOwner {
    private static final int REQUEST_REPLY = 1;
    private static final String REPLY_KEY = "reply";

    private final LifecycleRegistry lifecycle = new LifecycleRegistry(this);
    private AmbientLifecycleObserver ambient;
    private static volatile boolean ready;
    private static volatile boolean ambientNow;
    private static volatile WeakReference<WearActivity> current = new WeakReference<>(null);

    /** Crown rotation in dp, positive toward the end of a list. */
    private static native void nativeCrown(float dp);
    /** System back: the app answers by calling finishApp() if it did not use it. */
    private static native void nativeBack();
    private static native void nativeAmbient(boolean on);
    /** Once a minute while ambient. */
    private static native void nativeTick();
    private static native void nativeReply(String text);

    /** From C++ once its natives are registered: push the state held so far. */
    public static void attach() {
        ready = true;
        nativeAmbient(ambientNow);
    }

    /** From C++: the app did not use back, so the activity ends. */
    public static void finishApp() {
        final WearActivity activity = current.get();
        if (activity == null) return;
        new Handler(Looper.getMainLooper()).post(activity::finish);
    }

    /** From C++: the system's reply input (voice, keyboard) over the activity. */
    public static void requestReply(final String label) {
        final WearActivity activity = current.get();
        if (activity == null) return;
        new Handler(Looper.getMainLooper()).post(() -> activity.startReply(label));
    }

    private static void setAmbient(boolean on) {
        ambientNow = on;
        if (ready) nativeAmbient(on);
    }

    private void startReply(String label) {
        RemoteInput input = new RemoteInput.Builder(REPLY_KEY).setLabel(label).build();
        Intent intent = RemoteInputIntentHelper.createActionRemoteInputIntent();
        RemoteInputIntentHelper.putRemoteInputsExtra(intent, Collections.singletonList(input));
        RemoteInputIntentHelper.putTitleExtra(intent, label);
        try {
            startActivityForResult(intent, REQUEST_REPLY);
        } catch (RuntimeException ignored) {
            // No reply input on this watch: the Reply key does nothing.
        }
    }

    @NonNull
    @Override
    public Lifecycle getLifecycle() {
        return lifecycle;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        current = new WeakReference<>(this);
        ambient = AmbientLifecycleObserverKt.AmbientLifecycleObserver(this,
                new AmbientLifecycleObserver.AmbientLifecycleCallback() {
                    @Override
                    public void onEnterAmbient(@NonNull AmbientLifecycleObserver.AmbientDetails details) {
                        setAmbient(true);
                    }

                    @Override
                    public void onExitAmbient() {
                        setAmbient(false);
                    }

                    @Override
                    public void onUpdateAmbient() {
                        if (ready) nativeTick();
                    }
                });
        lifecycle.addObserver(ambient);
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_CREATE);
    }

    @Override
    protected void onStart() {
        super.onStart();
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_START);
    }

    @Override
    protected void onResume() {
        super.onResume();
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_RESUME);
    }

    @Override
    protected void onPause() {
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_PAUSE);
        super.onPause();
    }

    @Override
    protected void onStop() {
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_STOP);
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_DESTROY);
        if (current.get() == this) current = new WeakReference<>(null);
        super.onDestroy();
    }

    /*
     * Back reaches QML from two places, both taken before Qt sees them:
     * - The back key. Qt's activity consumes KEYCODE_BACK itself and closes
     *   the app, so a conversation could never close with it.
     * - A rightward swipe from the left edge. The theme turns the system's
     *   swipe-to-dismiss off, since it ends the activity outright, so this
     *   stands in for it and goes through the same back path.
     */
    private float edgeDownX = -1f, edgeDownY;
    private boolean edgeSwiping;

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled())
                onBackPressed();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        final float width = getWindow().getDecorView().getWidth();
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                edgeSwiping = false;
                edgeDownX = event.getX() < width * 0.12f ? event.getX() : -1f;
                edgeDownY = event.getY();
                break;
            case MotionEvent.ACTION_MOVE:
                if (edgeDownX >= 0f && !edgeSwiping) {
                    final float dx = event.getX() - edgeDownX;
                    final float dy = Math.abs(event.getY() - edgeDownY);
                    if (dx > width * 0.25f && dx > dy * 2f) {
                        // Ours from here: Qt gets a cancel, not a tap.
                        edgeSwiping = true;
                        MotionEvent cancel = MotionEvent.obtain(event);
                        cancel.setAction(MotionEvent.ACTION_CANCEL);
                        super.dispatchTouchEvent(cancel);
                        cancel.recycle();
                        onBackPressed();
                    }
                }
                break;
            default:
                break;
        }
        if (edgeSwiping) {
            final int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL)
                edgeSwiping = false;
            return true;
        }
        return super.dispatchTouchEvent(event);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Asynchronous: QML decides (a conversation closes, a sign-in
        // cancels), and C++ answers with finishApp() when it did not.
        if (ready) nativeBack();
        else finish();
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_REPLY || resultCode != RESULT_OK || data == null) return;
        Bundle results = RemoteInput.getResultsFromIntent(data);
        CharSequence text = results == null ? null : results.getCharSequence(REPLY_KEY);
        if (text != null && ready) nativeReply(text.toString());
    }

    private boolean rotary(MotionEvent event) {
        if (event.getAction() != MotionEvent.ACTION_SCROLL
                || !event.isFromSource(InputDevice.SOURCE_ROTARY_ENCODER)) {
            return false;
        }
        if (ready) {
            // Clockwise is a negative AXIS_SCROLL; the list moves toward its end.
            float px = -event.getAxisValue(MotionEvent.AXIS_SCROLL)
                    * ViewConfiguration.get(this).getScaledVerticalScrollFactor();
            nativeCrown(px / getResources().getDisplayMetrics().density);
        }
        return true;
    }

    // Before Qt's own dispatch, which would not take the crown anyway.
    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent event) {
        return rotary(event) || super.dispatchGenericMotionEvent(event);
    }

    @Override
    public boolean onGenericMotionEvent(MotionEvent event) {
        return rotary(event) || super.onGenericMotionEvent(event);
    }
}
