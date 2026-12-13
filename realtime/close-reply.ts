// The close status a room answers a client's close frame with.
//
// A client that closes without a status (`WebSocket.close()` with no
// arguments) is reported to webSocketClose as 1005, and an abrupt end as
// 1006 or 1015. Those codes are reserved for reporting: `close()` throws if
// asked to send one, so echoing the received code leaves the close
// unanswered and the client waits out its own timeout.

/** Whether `code` may appear in a close frame a server sends. */
export function isSendableCloseCode(code: number): boolean {
  return (
    Number.isInteger(code) &&
    ((code >= 1000 && code <= 1003) ||
      (code >= 1007 && code <= 1014) ||
      (code >= 3000 && code <= 4999))
  );
}

/** The code to answer a received close with: its own, or 1000 when unsendable. */
export function closeReplyCode(received: number): number {
  return isSendableCloseCode(received) ? received : 1000;
}
