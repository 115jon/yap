package dev.yap.qtproto.media;

import android.media.MediaDataSource;
import android.os.SystemClock;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * A remote video for the frame grabber, read over HTTP here rather than by
 * Android's media service: the service's own HTTP has no deadline we can
 * set, and a slow or stalled host held the grab, and its slot in the poster
 * pool, for as long as it liked. Every read here ends by one deadline,
 * fails on {@link #close} from any thread, and a grab reads at most
 * {@link #BUDGET}.
 *
 * Ranges (blocks of {@link #BLOCK}, the last few kept in memory); a server
 * that answers without them is read from the start, up to {@link #WHOLE}
 * (it is held in memory, and several grabs may run at once).
 */
final class PosterSource extends MediaDataSource {
    private static final int BLOCK = 256 * 1024;
    private static final int KEPT = 12;
    private static final long BUDGET = 24L * 1024 * 1024;
    private static final int WHOLE = 4 * 1024 * 1024;
    private static final int IO_MS = 5_000;

    private final String url;
    private final long deadline;
    private final LinkedHashMap<Long, byte[]> blocks = new LinkedHashMap<>(16, 0.75f, true);
    private long size = -1;
    private long spent;
    // The server has no ranges: the file's start, as far as it was read.
    private byte[] whole;
    private volatile boolean closed;
    private volatile HttpURLConnection open;

    PosterSource(String url, long timeoutMs) {
        this.url = url;
        this.deadline = SystemClock.elapsedRealtime() + timeoutMs;
    }

    @Override
    public synchronized int readAt(long position, byte[] buffer, int offset, int length) throws IOException {
        left();
        if (length == 0) return 0;
        if (position < 0 || (size >= 0 && position >= size)) return -1;
        long start = position / BLOCK * BLOCK;
        byte[] from = whole != null ? whole : blocks.get(start);
        if (from == null) from = fetch(start);
        // The fetch may have found a server without ranges.
        long at = position - (whole != null ? 0 : start);
        if (at >= from.length) return -1;
        int n = Math.min(length, from.length - (int) at);
        System.arraycopy(from, (int) at, buffer, offset, n);
        return n;
    }

    @Override
    public synchronized long getSize() throws IOException {
        left();
        if (size < 0 && whole == null && blocks.isEmpty()) fetch(0);
        return size;
    }

    /** From any thread: a read under way fails, and any after it. */
    @Override
    public void close() {
        closed = true;
        HttpURLConnection held = open;
        if (held == null) return;
        try {
            held.disconnect();
        } catch (RuntimeException ignored) {
            // Going either way.
        }
    }

    /** A socket's timeout by the deadline; throws past it or once closed. */
    private int left() throws IOException {
        long ms = deadline - SystemClock.elapsedRealtime();
        if (closed || ms <= 0) throw new IOException("poster deadline");
        return (int) Math.min(ms, IO_MS);
    }

    private byte[] fetch(long start) throws IOException {
        if (spent >= BUDGET) throw new IOException("poster budget");
        HttpURLConnection http = (HttpURLConnection) new URL(url).openConnection();
        open = http;
        try {
            http.setConnectTimeout(left());
            http.setReadTimeout(left());
            http.setUseCaches(false);
            http.setRequestProperty("User-Agent", "YapMobile");
            http.setRequestProperty("Accept-Encoding", "identity");
            http.setRequestProperty("Range", "bytes=" + start + "-" + (start + BLOCK - 1));
            int status = http.getResponseCode();
            if (status == HttpURLConnection.HTTP_PARTIAL) {
                size = total(http.getHeaderField("Content-Range"));
                byte[] block = read(http, BLOCK);
                blocks.put(start, block);
                if (blocks.size() > KEPT) {
                    Map.Entry<Long, byte[]> oldest = blocks.entrySet().iterator().next();
                    blocks.remove(oldest.getKey());
                }
                return block;
            }
            // Past the end of a file whose size it did not say.
            if (status == 416) return new byte[0];
            if (status != HttpURLConnection.HTTP_OK) throw new IOException("poster status " + status);
            long length = http.getContentLengthLong();
            whole = read(http, (int) (length > 0 ? Math.min(WHOLE, length) : WHOLE));
            size = length > 0 ? length : whole.length;
            return whole;
        } catch (RuntimeException e) {
            // A disconnect under a read (close()).
            throw new IOException("poster read", e);
        } finally {
            open = null;
            http.disconnect();
        }
    }

    private byte[] read(HttpURLConnection http, int most) throws IOException {
        byte[] data = new byte[Math.min(most, BLOCK)];
        int n = 0;
        try (InputStream in = http.getInputStream()) {
            while (n < most) {
                http.setReadTimeout(left());
                if (n == data.length) data = Arrays.copyOf(data, (int) Math.min(most, data.length * 2L));
                int got = in.read(data, n, data.length - n);
                if (got < 0) break;
                n += got;
                spent += got;
            }
            // Whatever is left of a longer answer is not read out.
            http.disconnect();
        }
        return n == data.length ? data : Arrays.copyOf(data, n);
    }

    /** "bytes 0-9/1234": 1234; -1 where it does not say. */
    private static long total(String range) {
        int slash = range == null ? -1 : range.lastIndexOf('/');
        if (slash < 0) return -1;
        try {
            return Long.parseLong(range.substring(slash + 1).trim());
        } catch (NumberFormatException e) {
            return -1;
        }
    }
}
