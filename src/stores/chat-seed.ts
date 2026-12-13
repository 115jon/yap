import {
  chatReducer,
  type ChatAction,
  type ChatState,
} from "@/lib/chat-reducer";
import { clog } from "@/lib/console-logger";

const seedLog = clog("ChatSeed");

/** How many seeds are open now; a probe for tests (no network inside one). */
let openSeeds = 0;
export function isChatSeedOpen(): boolean {
  return openSeeds > 0;
}

export interface ChatSeed {
  /** Reads the store, or the seed's private copy while one is open. */
  get: () => ChatState;
  /** Updates the store, or records into the seed while one is open. */
  dispatch: (action: ChatAction) => void;
  /**
   * Runs `load`, whose updates reach the store as one BOOTSTRAP_SEED when it
   * settles (React renders the result once, not once per part). `load` must
   * settle within the current task: it may not wait on the network or a
   * timer, because the store is not updated until it is done. A seed still
   * open after the task is flushed early and the rest goes straight through.
   */
  seedInOneUpdate: <T>(load: () => Promise<T>) => Promise<T>;
}

/**
 * While a seed is open, updates are applied to a private copy of the state
 * (so the loaders still read what the earlier ones wrote) and recorded;
 * closing it hands them to the store as one update.
 */
export function createChatSeed(
  getStore: () => ChatState,
  dispatchStore: (action: ChatAction) => void,
): ChatSeed {
  let seed: { state: ChatState; actions: ChatAction[] } | null = null;

  const get = () => seed?.state ?? getStore();

  const dispatch = (action: ChatAction) => {
    if (!seed) {
      dispatchStore(action);
      return;
    }
    seed.state = chatReducer(seed.state, action);
    seed.actions.push(action);
  };

  const seedInOneUpdate = async <T>(load: () => Promise<T>): Promise<T> => {
    if (seed) return load();
    const open = { state: getStore(), actions: [] as ChatAction[] };
    seed = open;
    openSeeds++;
    const close = () => {
      if (seed !== open) return;
      seed = null;
      openSeeds--;
    };
    // Hands over what was recorded, once: the actions leave `open`, so the
    // valve and the normal close can never dispatch the same ones twice.
    const flush = () => {
      const recorded = open.actions.splice(0);
      if (recorded.length > 0) {
        dispatchStore({ type: "BOOTSTRAP_SEED", actions: recorded });
      }
    };
    const valve = setTimeout(() => {
      if (seed !== open) return;
      seedLog.warn("a seed outlived its task; flushing it and passing through");
      close();
      flush();
    }, 0);
    try {
      return await load();
    } finally {
      clearTimeout(valve);
      close();
      flush();
    }
  };

  return { get, dispatch, seedInOneUpdate };
}
