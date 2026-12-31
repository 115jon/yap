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

/**
 * Keeps events of one channel or server in order while one of them reads a
 * second time. The others are not held up.
 */
export class DeliveryOrder {
  /** Per channel or server: settled once the last event in line is out. */
  private readonly last = new Map<string, Promise<void>>();

  /**
   * Runs `lookup`, then `deliver` in one step. An event steps in line for
   * `keys` when its lookup says it needs a second read, or when another one
   * is in line by the time its answers are there.
   */
  async run<T>(
    keys: string[],
    lookup: (second: () => void) => Promise<T>,
    deliver: (answers: T) => void,
  ): Promise<void> {
    let before: Promise<unknown> | undefined;
    let leave: (() => void) | undefined;
    const stepIn = () => {
      if (leave) return;
      before = Promise.all(keys.map((key) => this.last.get(key)));
      const { promise, resolve } = Promise.withResolvers<void>();
      for (const key of keys) this.last.set(key, promise);
      leave = () => {
        resolve();
        for (const key of keys)
          if (this.last.get(key) === promise) this.last.delete(key);
      };
    };
    try {
      const answers = await lookup(stepIn);
      if (keys.some((key) => this.last.has(key))) stepIn();
      if (before) {
        let limit: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          before,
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
