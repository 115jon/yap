/** The link that "Copy message link" copies, and its way back. */

export interface MessageLinkTarget {
  /** null: a direct message. */
  serverId: string | null;
  channelId: string;
  messageId: string;
}

export function buildMessageLink(
  serverId: string | null,
  channelId: string,
  messageId: string,
): string {
  if (typeof window === "undefined") return "";
  const serverSegment = encodeURIComponent(serverId || "@me");
  return `${window.location.origin}/chat/${serverSegment}/${encodeURIComponent(channelId)}?message=${encodeURIComponent(messageId)}`;
}

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Null for any address that is not, letter for letter, one built above. */
export function parseMessageLink(href: string): MessageLinkTarget | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const [, , server, channelId = ""] = url.pathname.split("/");
  const serverId = !server || server === "%40me" ? null : server;
  const messageId = url.searchParams.get("message") ?? "";
  if (![serverId ?? channelId, channelId, messageId].every((id) => ID.test(id)))
    return null;
  return buildMessageLink(serverId, channelId, messageId) === href
    ? { serverId, channelId, messageId }
    : null;
}
