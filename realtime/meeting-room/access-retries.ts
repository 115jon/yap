/** Asked again this long after someone's access was first unknown. */
export const ACCESS_RETRY_AFTER_MS = [10_000, 60_000, 300_000] as const;

interface Entry {
  since: number;
  /** Retries already made. */
  looks: number;
}

/**
 * The people in a call whose access to its channel could not be told, and
 * when to ask about them again. The room stores it and asks from its alarm.
 */
export class AccessRetries {
  private readonly entries = new Map<string, Entry>();

  get size(): number {
    return this.entries.size;
  }

  /** When the next retries are due. */
  deadlines(): number[] {
    return [...this.entries.values()].map(dueAt);
  }

  due(now: number): string[] {
    return [...this.entries]
      .filter(([, entry]) => dueAt(entry) <= now)
      .map(([userId]) => userId);
  }

  /**
   * No answer for this person. False once that was the last retry. Unless it
   * was a retry it is about a new change or join, and the retries start over.
   */
  unknown(userId: string, now: number, retry: boolean): boolean {
    const entry = this.entries.get(userId);
    if (!entry || !retry) {
      this.entries.set(userId, { since: now, looks: 0 });
      return true;
    }
    entry.looks += 1;
    if (entry.looks < ACCESS_RETRY_AFTER_MS.length) return true;
    this.entries.delete(userId);
    return false;
  }

  /** Answered, or no longer in the call. */
  settle(userId: string): void {
    this.entries.delete(userId);
  }

  /** Forgets everyone but `userIds`. False if there was nobody to forget. */
  keep(userIds: ReadonlySet<string>): boolean {
    const before = this.entries.size;
    for (const userId of this.entries.keys()) {
      if (!userIds.has(userId)) this.entries.delete(userId);
    }
    return this.entries.size < before;
  }

  toJSON(): Record<string, Entry> {
    return Object.fromEntries(this.entries);
  }

  restore(stored: unknown): void {
    if (typeof stored !== "object" || stored === null) return;
    for (const [userId, value] of Object.entries(stored)) {
      const { since, looks } = (value ?? {}) as Partial<Entry>;
      if (
        typeof since === "number" &&
        typeof looks === "number" &&
        looks in ACCESS_RETRY_AFTER_MS
      ) {
        this.entries.set(userId, { since, looks });
      }
    }
  }
}

function dueAt({ since, looks }: Entry): number {
  return since + ACCESS_RETRY_AFTER_MS[looks];
}
