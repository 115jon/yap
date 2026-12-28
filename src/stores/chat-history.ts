import type { Message } from "@/lib/types";

/** Captured on Ready, not the last position saved for a later visit. */
export interface HistoryRefresh {
  around: string;
  current(): boolean;
  keepWindow(): void;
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
type Reader = () => HistoryRefresh | undefined;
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
