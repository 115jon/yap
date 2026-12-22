export interface StreamWatcherSql {
  exec<T extends Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Iterable<T>;
}

export interface StreamWatcherUpsert {
  streamerUserId: string;
  viewerUserId: string;
  streamerParticipantId: string;
  viewerParticipantId: string;
  createdAt: number;
}

/** How long a purged viewer's watches wait for it to come back. */
export const STREAM_WATCH_SET_ASIDE_MS = 30_000;

export class StreamWatcherStore {
  constructor(private readonly sql: StreamWatcherSql) {}

  snapshot(): Record<string, string[]> {
    const watchersByStreamer: Record<string, string[]> = {};
    for (const row of this.sql.exec(
      `SELECT streamer_user_id, viewer_user_id
       FROM stream_watchers
       ORDER BY created_at ASC, viewer_user_id ASC`,
    )) {
      const streamerUserId = row.streamer_user_id as string;
      const viewerUserId = row.viewer_user_id as string;
      if (!watchersByStreamer[streamerUserId]) {
        watchersByStreamer[streamerUserId] = [];
      }
      watchersByStreamer[streamerUserId].push(viewerUserId);
    }
    return watchersByStreamer;
  }

  upsert({
    streamerUserId,
    viewerUserId,
    streamerParticipantId,
    viewerParticipantId,
    createdAt,
  }: StreamWatcherUpsert) {
    const existing = [
      ...this.sql.exec(
        `SELECT streamer_participant_id, viewer_participant_id
         FROM stream_watchers
         WHERE streamer_user_id = ? AND viewer_user_id = ?`,
        streamerUserId,
        viewerUserId,
      ),
    ];
    const alreadyUpToDate =
      existing.length > 0 &&
      existing[0].streamer_participant_id === streamerParticipantId &&
      existing[0].viewer_participant_id === viewerParticipantId;
    if (alreadyUpToDate) return false;

    this.sql.exec(
      `INSERT INTO stream_watchers (
         streamer_user_id,
         viewer_user_id,
         streamer_participant_id,
         viewer_participant_id,
         created_at
       )
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(streamer_user_id, viewer_user_id) DO UPDATE SET
         streamer_participant_id = excluded.streamer_participant_id,
         viewer_participant_id = excluded.viewer_participant_id,
         created_at = excluded.created_at`,
      streamerUserId,
      viewerUserId,
      streamerParticipantId,
      viewerParticipantId,
      createdAt,
    );
    return true;
  }

  remove(streamerUserId: string, viewerUserId: string) {
    return this.deleteIfPresent(
      "SELECT 1 FROM stream_watchers WHERE streamer_user_id = ? AND viewer_user_id = ? LIMIT 1",
      "DELETE FROM stream_watchers WHERE streamer_user_id = ? AND viewer_user_id = ?",
      streamerUserId,
      viewerUserId,
    );
  }

  clearByViewer(viewerUserId: string) {
    return this.deleteIfPresent(
      "SELECT 1 FROM stream_watchers WHERE viewer_user_id = ? LIMIT 1",
      "DELETE FROM stream_watchers WHERE viewer_user_id = ?",
      viewerUserId,
    );
  }

  clearByStreamer(streamerUserId: string) {
    return this.deleteIfPresent(
      "SELECT 1 FROM stream_watchers WHERE streamer_user_id = ? LIMIT 1",
      "DELETE FROM stream_watchers WHERE streamer_user_id = ?",
      streamerUserId,
    );
  }

  // Set-aside watches: a viewer's watches while it may still come back. They
  // are not on the list (snapshot), so nobody counts or hears them.

  /** Takes a participant's watches off the list to wait for it. */
  setAside(viewerParticipantId: string, now: number) {
    this.sql.exec(
      `INSERT OR REPLACE INTO stream_watchers_aside (
         streamer_user_id, viewer_user_id, streamer_participant_id,
         viewer_participant_id, created_at, set_aside_at
       )
       SELECT streamer_user_id, viewer_user_id, streamer_participant_id,
              viewer_participant_id, created_at, ?
       FROM stream_watchers WHERE viewer_participant_id = ?`,
      now,
      viewerParticipantId,
    );
    return this.deleteIfPresent(
      "SELECT 1 FROM stream_watchers WHERE viewer_participant_id = ? LIMIT 1",
      "DELETE FROM stream_watchers WHERE viewer_participant_id = ?",
      viewerParticipantId,
    );
  }

  /**
   * Puts a returning viewer's set-aside watches back on the list: those still
   * waiting, of shares that are still up. A watch the same user has on the
   * list meanwhile (another device) stays as it is. Returns whether the list
   * changed.
   */
  restore(
    viewerParticipantId: string,
    viewerUserId: string,
    now: number,
    isSharing: (streamerParticipantId: string) => boolean,
  ) {
    this.pruneSetAside(now);
    const waiting = [
      ...this.sql.exec(
        `SELECT streamer_user_id, streamer_participant_id, created_at
         FROM stream_watchers_aside
         WHERE viewer_participant_id = ? AND viewer_user_id = ?`,
        viewerParticipantId,
        viewerUserId,
      ),
    ];
    let changed = false;
    for (const row of waiting) {
      const streamerParticipantId = row.streamer_participant_id as string;
      if (!isSharing(streamerParticipantId)) continue;
      const inserted = [
        ...this.sql.exec(
          `INSERT INTO stream_watchers (
             streamer_user_id, viewer_user_id, streamer_participant_id,
             viewer_participant_id, created_at
           )
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(streamer_user_id, viewer_user_id) DO NOTHING
           RETURNING streamer_user_id`,
          row.streamer_user_id,
          viewerUserId,
          streamerParticipantId,
          viewerParticipantId,
          row.created_at,
        ),
      ];
      changed ||= inserted.length > 0;
    }
    this.sql.exec(
      "DELETE FROM stream_watchers_aside WHERE viewer_participant_id = ? AND viewer_user_id = ?",
      viewerParticipantId,
      viewerUserId,
    );
    return changed;
  }

  /** The viewer stopped watching, from whichever device. */
  forgetSetAside(streamerUserId: string, viewerUserId: string) {
    this.sql.exec(
      "DELETE FROM stream_watchers_aside WHERE streamer_user_id = ? AND viewer_user_id = ?",
      streamerUserId,
      viewerUserId,
    );
  }

  /** The share is over. */
  forgetSetAsideByStreamer(streamerUserId: string) {
    this.sql.exec(
      "DELETE FROM stream_watchers_aside WHERE streamer_user_id = ?",
      streamerUserId,
    );
  }

  /** The participant is gone for good, as a viewer and as a sharer. */
  forgetSetAsideByParticipant(participantId: string) {
    this.sql.exec(
      "DELETE FROM stream_watchers_aside WHERE viewer_participant_id = ? OR streamer_participant_id = ?",
      participantId,
      participantId,
    );
  }

  /** As above, asked for by a user: only their own participant's entries. */
  forgetSetAsideViewer(viewerParticipantId: string, viewerUserId: string) {
    this.sql.exec(
      "DELETE FROM stream_watchers_aside WHERE viewer_participant_id = ? AND viewer_user_id = ?",
      viewerParticipantId,
      viewerUserId,
    );
  }

  pruneSetAside(now: number) {
    this.sql.exec(
      "DELETE FROM stream_watchers_aside WHERE set_aside_at <= ?",
      now - STREAM_WATCH_SET_ASIDE_MS,
    );
  }

  /** When the oldest set-aside watch expires, or null without one. */
  nextSetAsideExpiry(): number | null {
    const row = [
      ...this.sql.exec(
        "SELECT MIN(set_aside_at) AS set_aside_at FROM stream_watchers_aside",
      ),
    ][0];
    return typeof row?.set_aside_at === "number"
      ? row.set_aside_at + STREAM_WATCH_SET_ASIDE_MS
      : null;
  }

  private deleteIfPresent(
    selectQuery: string,
    deleteQuery: string,
    ...params: string[]
  ) {
    const hadExisting = [...this.sql.exec(selectQuery, ...params)].length > 0;
    if (hadExisting) {
      this.sql.exec(deleteQuery, ...params);
    }
    return hadExisting;
  }
}
