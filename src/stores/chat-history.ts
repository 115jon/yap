import type { Message } from "@/lib/types";

/** Captured on Ready, not the last position saved for a later visit. */
export interface HistoryRefresh {
  readonly around?: string;
  /** Only a reload started at the attached end may have a second attempt. */
  retry?: () => Promise<void>;
  release(): void;
  current(): boolean;
  keepWindow(manual?: boolean): void;
  replace(
    page: {
      messages: Message[];
      hasMoreBefore: boolean;
      hasMoreAfter: boolean;
    },
    anchor: string | undefined,
    commit: () => void,
  ): void;
}
// A pending Jump to present restarts its own load on Ready.
type Reader = () => HistoryRefresh | Promise<void> | undefined;
const readers = new Map<string, Reader>();
export function registerHistoryReader(channelId: string, read: Reader) {
  readers.set(channelId, read);
  return () => {
    if (readers.get(channelId) === read) readers.delete(channelId);
  };
}
export function historyToRefresh(channelId: string) {
  return readers.get(channelId)?.();
}
