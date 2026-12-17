import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
} from "@/lib/auth-state";
import { clog, ScopedLogger } from "@/lib/console-logger";
import { TypedEventEmitter } from "@/lib/event-emitter";
import type { GatewayFrame, PayloadDecodeResult } from "@/lib/gateway-protocol";
import {
  CALL_SOCKET_POLICY,
  RealtimeSocket,
  type SocketTicket,
} from "@/lib/realtime-socket";
import {
  noteRealtimeOpened,
  realtimeFailedBeforeOpen,
} from "@/lib/realtime-path";
import type { ClientMessage, ServerMessage } from "@/lib/types";
import { markVoice } from "../latency-marks";

export interface BaseGatewayEvents {
  connected: void;
  disconnected: void;
  message: ServerMessage;
  /**
   * The room ended this socket for a newer session (a device takeover) or a
   * moderator's move (`reason` is VOICE_MOVED_CLOSE_REASON). Not retried.
   */
  kicked: { reason: string };
  /** The socket ticket was refused twice: the session is gone. Not retried until wake. */
  "auth-failed": void;
  /** The server refused this session (AdmissionRejected). Not retried. */
  "admission-rejected": void;
  /**
   * The account generation the socket was opened under ended while it was in
   * use: a sign-out, or a sign-out and a sign-in again (maybe in another tab,
   * even as the same user). The socket is stopped. Not retried.
   */
  "account-ended": void;
}

/**
 * A call socket (RoomGateway, VoiceGateway): the protocol on top of one
 * RealtimeSocket, which owns tickets, reconnects, heartbeats and wake.
 */
export abstract class BaseGateway<
  EventMap extends Record<string, any>,
  Message extends ServerMessage = ServerMessage,
  Ticket extends SocketTicket = SocketTicket,
> extends TypedEventEmitter<EventMap & BaseGatewayEvents> {
  private accountOwner: AbortSignal | undefined;
  protected readonly log: ScopedLogger;
  protected readonly socket: RealtimeSocket<Message, Ticket>;

  /**
   * @param decodeFrame The endpoint's payload decoder from
   *   @/lib/gateway-protocol (built once at module load).
   */
  constructor(
    public readonly label: string,
    decodeFrame: (frame: GatewayFrame) => PayloadDecodeResult<Message>,
  ) {
    super();
    this.log = clog(label);
    this.socket = new RealtimeSocket<Message, Ticket>({
      label,
      policy: CALL_SOCKET_POLICY,
      decode: decodeFrame,
      acquireTicket: (signal) => this.acquireTicket(signal),
      shouldRetry: () => this.canUseAccount(),
      hooks: {
        ticketReady: (ticket) => this.onTicket(ticket),
        ticketFailed: (error) => this.onTicketFailed(error),
        authFailed: () => this.emit("auth-failed", undefined as never),
        opened: (ticket) => {
          noteRealtimeOpened(ticket.url);
          this.log.info("WebSocket connected, waiting for Hello");
          markVoice(`${this.label}:ws-open`);
          this.emit("connected", undefined as never);
        },
        failedBeforeOpen: (ticket, { code }) =>
          realtimeFailedBeforeOpen(ticket.url, code),
        frame: (frame) => this.onFrame(frame),
        message: (msg) => {
          this.emit("message", msg as unknown as EventMap["message"]);
          this.handleMessage(msg);
        },
        closed: ({ next, reason }) => {
          if (next === "replaced") this.emit("kicked", { reason } as never);
          if (next === "admission-rejected") {
            this.emit("admission-rejected", undefined as never);
          }
          this.emit("disconnected", undefined as never);
        },
      },
    });
  }

  /** Requests a ticket and names the socket URL for one connection attempt. */
  /**
   * One attempt's ticket. `signal` aborts when the attempt times out or is
   * dropped: pass it to the request, so a stalled one stops (and stops
   * counting against the ticket rate limit) instead of finishing for nobody.
   */
  protected abstract acquireTicket(signal: AbortSignal): Promise<Ticket>;

  /** The current attempt has its ticket; the socket opens right after. */
  protected onTicket(_ticket: Ticket): void {}

  /** The ticket request failed; the lifecycle retries or stops after this. */
  protected abstract onTicketFailed(error: unknown): void;

  /**
   * Sees every well-formed frame before its payload is decoded, including
   * opcodes this gateway ignores (RoomGateway tracks replay cursors here).
   */
  protected onFrame(_frame: GatewayFrame): void {}

  /**
   * Subclasses interpret messages and call `socket.markReady()` once
   * identified. Hello has already started the heartbeat.
   */
  protected abstract handleMessage(msg: Message): void;

  /**
   * Sends now once identified, else queues until identified. Identify and
   * Resume pass `forceSendBeforeIdentify`.
   */
  public send(msg: ClientMessage, forceSendBeforeIdentify = false): boolean {
    if (!forceSendBeforeIdentify && !this.socket.isReady) {
      this.log.warn(`Not ready, queueing message op=${msg.op}`);
    }
    const sent = forceSendBeforeIdentify
      ? this.socket.sendJson(msg)
      : this.socket.sendWhenReady(msg);
    if (!sent) {
      this.log.error(`Cannot send message op=${msg.op}: socket is not OPEN`);
    }
    return sent;
  }

  public getDebugState() {
    return { label: this.label, ...this.socket.debugState() };
  }

  protected bindAccount() {
    const owner = accountSignal();
    if (owner !== this.accountOwner) {
      this.socket.stop();
      this.accountOwner = owner;
      owner.addEventListener(
        "abort",
        () => {
          if (this.accountOwner !== owner) return;
          const inUse = !this.socket.isStopped;
          this.socket.stop();
          if (inUse) this.emit("account-ended", undefined as never);
        },
        { once: true },
      );
    }
    return this.canUseAccount();
  }

  protected canUseAccount() {
    const state = readAuthState()?.state;
    return (
      !!this.accountOwner &&
      accountIsCurrent(this.accountOwner) &&
      state !== "signed-out" &&
      state !== "signing-out"
    );
  }

  /** Leave: close the socket, drop queued messages, no reconnect. */
  public disconnect() {
    this.socket.stop();
  }

  /** Drop the socket (or the attempt in flight) and connect again now. */
  public forceReconnect() {
    if (this.canUseAccount()) this.socket.reconnectNow();
  }

  /** The page is back: retry now if waiting, else probe the open socket. */
  public wake() {
    if (this.canUseAccount()) this.socket.wake();
  }
}
