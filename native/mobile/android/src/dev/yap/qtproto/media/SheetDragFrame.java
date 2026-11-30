package dev.yap.qtproto.media;

import android.content.Context;
import android.view.MotionEvent;
import android.view.VelocityTracker;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

/**
 * Between Qt's foreign window (QtWindow, which adds it as its native view)
 * and the player: the player's view takes every touch before Qt's own
 * onTouchEvent could, so a drag on the video can only be told apart here.
 * A vertical drag becomes the player sheet's ({@link Listener}); everything
 * else (taps, a double tap, the keys, a sideways swipe, a pinch) stays the
 * player's.
 *
 * - Slop is 12 dp from the press, a little over a tap's 8 dp, so a sloppy
 *   tap or double tap is still the player's.
 * - The axis is settled once: past the slop, a drag at least 1.5 times as
 *   tall as it is wide is the sheet's; one 12 dp wide first is the
 *   player's until the finger lifts.
 * - Media3's scrub bar asks its parents to keep off on the press
 *   (requestDisallowInterceptTouchEvent), and is heeded. A web page's
 *   request is not (`heeds`): its gestures are told apart by axis alone.
 * - A second finger before the drag is a pinch: the player's. During a drag
 *   it is ignored; the first finger's lift ends the drag.
 * - A page that scrolls (`scrolls`) keeps every upward drag, and downward
 *   ones too once it was scrolled, until it reports its top again.
 * - Positions are the screen's raw pixels: the view moves under the finger.
 *
 * Main thread only.
 */
final class SheetDragFrame extends FrameLayout {
    interface Listener {
        /** The finger is at `at`, pressed at `press`; `slop` moves nothing. */
        void began(float at, float press, float slop);
        void moved(float at);
        /** Let go at `velocity` px/s (down is positive), or taken away. */
        void ended(float velocity, boolean cancelled);
    }

    private static final float SLOP_DP = 12f;
    private static final float STEEP = 1.5f;

    private final View player;
    private final boolean heeds;
    private final boolean scrolls;
    private final float slop;
    private Listener listener;

    // Neither: the touch is the player's, or over.
    private boolean undecided;
    private boolean dragging;
    private int pointer;
    private float pressX;
    private float pressY;
    private VelocityTracker tracker;
    // A scrolling page is (as far as is known) at its top.
    private boolean atTop = true;
    private boolean pullingDown;

    SheetDragFrame(Context context, View player, boolean heeds, boolean scrolls, Listener listener) {
        super(context);
        this.player = player;
        this.heeds = heeds;
        this.scrolls = scrolls;
        this.listener = listener;
        slop = SLOP_DP * context.getResources().getDisplayMetrics().density;
        addView(player, new LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    /** The player is going: nothing more is reported. */
    void release() {
        listener = null;
        drop();
        removeView(player);
    }

    /** The page has no more to scroll this way (WebView.onOverScrolled). */
    void overScrolled() {
        if (pullingDown) atTop = true;
    }

    // Exactly the window's size, whatever Qt measured it with.
    @Override
    protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
        if (player.getParent() != this) return;
        player.measure(
            MeasureSpec.makeMeasureSpec(right - left, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(bottom - top, MeasureSpec.EXACTLY));
        player.layout(0, 0, right - left, bottom - top);
    }

    @Override
    public void requestDisallowInterceptTouchEvent(boolean disallow) {
        if (heeds) super.requestDisallowInterceptTouchEvent(disallow);
    }

    @Override
    public boolean onInterceptTouchEvent(MotionEvent event) {
        return track(event);
    }

    // The player took nothing of this touch, or lost it to a drag.
    @Override
    public boolean onTouchEvent(MotionEvent event) {
        // The press has been through onInterceptTouchEvent already.
        if (event.getActionMasked() != MotionEvent.ACTION_DOWN) track(event);
        return true;
    }

    @Override
    protected void onDetachedFromWindow() {
        end(0, true);
        drop();
        super.onDetachedFromWindow();
    }

    /** Follows one event; true while the drag is the sheet's. */
    private boolean track(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                end(0, true);
                drop();
                undecided = true;
                pullingDown = false;
                pointer = event.getPointerId(0);
                pressX = event.getRawX();
                pressY = event.getRawY();
                tracker = VelocityTracker.obtain();
                sample(event);
                return false;
            case MotionEvent.ACTION_MOVE: {
                if (!undecided && !dragging) return false;
                int index = event.findPointerIndex(pointer);
                if (index < 0) return dragging;
                sample(event);
                float x = event.getRawX() + event.getX(index) - event.getX(0);
                float y = event.getRawY() + event.getY(index) - event.getY(0);
                if (dragging) {
                    if (listener != null) listener.moved(y);
                } else {
                    decide(x, y);
                }
                return dragging;
            }
            case MotionEvent.ACTION_POINTER_DOWN:
                // A pinch. A drag under way goes on with its own finger.
                if (undecided) drop();
                return dragging;
            case MotionEvent.ACTION_POINTER_UP:
                if (dragging && event.getPointerId(event.getActionIndex()) == pointer) {
                    end(speed(event), false);
                    drop();
                }
                return dragging;
            case MotionEvent.ACTION_UP:
                end(dragging ? speed(event) : 0, false);
                drop();
                return false;
            case MotionEvent.ACTION_CANCEL:
                // Android took the touch (the back gesture, another window).
                end(0, true);
                drop();
                return false;
            default:
                return dragging;
        }
    }

    private void decide(float x, float y) {
        float dx = Math.abs(x - pressX);
        float dy = Math.abs(y - pressY);
        if (dy > slop && dy >= dx * STEEP) {
            boolean down = y > pressY;
            if (scrolls && (!down || !atTop)) {
                // The page's, to scroll.
                pullingDown = down;
                if (!down) atTop = false;
                drop();
                return;
            }
            undecided = false;
            dragging = true;
            if (listener != null) listener.began(y, pressY, slop);
        } else if (dx > slop) {
            drop();
        }
    }

    // The tracker reads raw positions, not ones that move with the view.
    private void sample(MotionEvent event) {
        if (tracker == null) return;
        MotionEvent raw = MotionEvent.obtain(event);
        raw.offsetLocation(event.getRawX() - event.getX(), event.getRawY() - event.getY());
        tracker.addMovement(raw);
        raw.recycle();
    }

    private float speed(MotionEvent event) {
        if (tracker == null) return 0;
        sample(event);
        tracker.computeCurrentVelocity(1000);
        return tracker.getYVelocity(pointer);
    }

    private void end(float velocity, boolean cancelled) {
        if (!dragging) return;
        dragging = false;
        if (listener != null) listener.ended(velocity, cancelled);
    }

    private void drop() {
        undecided = false;
        dragging = false;
        if (tracker != null) tracker.recycle();
        tracker = null;
    }
}
