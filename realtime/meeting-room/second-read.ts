/**
 * Answers for `ids` from `read`, which leaves out the ones it could not tell.
 * Those, and only those, are read once more, at once; `second` hears of it
 * before. An id that is still missing afterwards has no answer: neither a yes
 * nor a no.
 */
export async function readTwice<V>(
  ids: readonly string[],
  read: (ids: string[]) => Promise<ReadonlyMap<string, V>>,
  second?: () => void,
): Promise<Map<string, V>> {
  const answers = new Map(await read([...ids]));
  const open = ids.filter((id) => !answers.has(id));
  if (open.length === 0) return answers;
  second?.();
  for (const [id, answer] of await read(open)) answers.set(id, answer);
  return answers;
}

/** How long an event waits for the ones before it. Then it goes out anyway. */
export const MAX_HOLD_MS = 5000;

/** An event in line: when it started, and settled once it is out. */
interface Place {
  start: number;
  out: Promise<void>;
}

/**
 * Keeps events with a common key (a channel, a server, a person) in order
 * while one of them reads a second time. The others are not held up.
 */
export class DeliveryOrder {
  private readonly lines = new Map<string, Set<Place>>();
  private starts = 0;

  /**
   * Runs `lookup`, then `deliver` in one step. An event steps in line for
   * `keys` when its lookup says it needs a second read, or when one that
   * started earlier is in line by the time its answers are there. It waits
   * for those only, never for one that started later.
   */
  async run<T>(
    keys: string[],
    lookup: (second: () => void) => Promise<T>,
    deliver: (answers: T) => void,
  ): Promise<void> {
    const start = ++this.starts;
    let leave: (() => void) | undefined;
    const stepIn = () => {
      if (leave) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      const place = { start, out: promise };
      for (const key of keys)
        this.lines.set(key, (this.lines.get(key) ?? new Set()).add(place));
      leave = () => {
        resolve();
        for (const key of keys) {
          const line = this.lines.get(key);
          line?.delete(place);
          if (line?.size === 0) this.lines.delete(key);
        }
      };
    };
    try {
      const answers = await lookup(stepIn);
      const before = keys
        .flatMap((key) => [...(this.lines.get(key) ?? [])])
        .filter((place) => place.start < start);
      if (before.length > 0) {
        stepIn();
        let limit: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.all(before.map((place) => place.out)),
          new Promise((resolve) => {
            limit = setTimeout(resolve, MAX_HOLD_MS);
          }),
        ]);
        clearTimeout(limit);
      }
      deliver(answers);
    } finally {
      leave?.();
    }
  }
}
