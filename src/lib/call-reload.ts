/**
 * Keeps the deploy recovery reload (lib/boot-watchdog) from dropping a voice
 * call.
 *
 * When a deploy removed a chunk the page needs, the recovery script reloads
 * the page. During a call that would cut the call, so while one is up the
 * script hands the failure to `window.__yapCallHold` instead, and this module
 * asks: "Reload now" (the call drops) or "Reload after the call". Either way
 * the page reloads as soon as the last call has ended, since the page is still
 * missing what failed.
 *
 * Plain DOM, like the script: the React tree may be what failed to load. The
 * notice is an alert dialog, named by its text, and takes focus on "Reload
 * after the call", the choice that keeps the call. While the user is typing
 * (focus in a text field or an editable element) it does not take focus: it is
 * an alert, announced, and the text being typed keeps focus. After a choice
 * focus goes back to where it was; once "Reload after the call" is chosen the
 * notice is only a status line.
 */
import { hideBootAlert } from "@/lib/boot-watchdog";

/** What this needs of a voice session (packages/voice VoiceSession). */
export interface CallPhaseSource {
  readonly phase: string;
  subscribe(listener: (phase: string) => void): () => void;
}

export const CALL_RELOAD_NOTICE_ID = "yap-update-notice";

/**
 * A call is up from the first connect until its leave has been sent, so a
 * reload never cuts the leave short. A standby session is not a call.
 */
function isCallPhase(phase: string): boolean {
  return (
    phase === "connecting" ||
    phase === "joined" ||
    phase === "reconnecting" ||
    phase === "leaving"
  );
}

const tracked = new WeakSet<CallPhaseSource>();
const live = new Set<CallPhaseSource>();
let heldReload: (() => void) | null = null;

/**
 * Follows `session` for the rest of its life (sessions outlive the component
 * that made them while a leave is sent). Calling it again for the same
 * session does nothing.
 */
export function holdReloadDuringCall(session: CallPhaseSource): void {
  if (tracked.has(session)) return;
  tracked.add(session);
  // `??=` keeps the first copy: only a dev hot reload of this module makes a
  // second one, whose functions the window then never sees.
  window.__yapCallHold ??= hold;
  window.__yapReloadRequest ??= requestReload;
  const sync = (phase: string) => {
    if (isCallPhase(phase)) {
      live.add(session);
      // The recovery overlay never covers a call (auto-join can bring one up
      // under it); a reload still waiting asks first when it is due. An
      // overlay that had given up still means the page is missing what
      // failed, so the failure goes back to the script, which hands it to
      // this call: the call asks, and the page reloads once it ends.
      if (hideBootAlert()) window.__yapRecover?.();
      return;
    }
    live.delete(session);
    if (live.size === 0 && heldReload) {
      const reload = heldReload;
      heldReload = null;
      reload();
    }
  };
  sync(session.phase);
  session.subscribe(sync);
}

/**
 * The user asked to reload (lib/recoverable-lazy's button, through
 * `window.__yapReloadRequest`): in a call, ask first, as for any failure;
 * otherwise reload now.
 */
export function requestReload(): void {
  if (live.size === 0) {
    window.location.reload();
    return;
  }
  heldReload ??= () => window.location.reload();
  showNotice();
}

function hold(reload: () => void): boolean {
  if (live.size === 0) return false;
  if (!heldReload) showNotice();
  heldReload = reload;
  return true;
}

/** Where focus was when the notice came up; it goes back there after a choice. */
let returnFocus: HTMLElement | null = null;

/** Fields that take typed text: every input but these, and textareas. */
const TEXT_FIELD =
  "textarea, input" +
  [
    "checkbox",
    "radio",
    "button",
    "submit",
    "reset",
    "file",
    "range",
    "color",
    "image",
    "hidden",
  ]
    .map((type) => `:not([type=${type}])`)
    .join("");

function isTyping(element: Element | null): boolean {
  return (
    element instanceof HTMLElement &&
    (element.isContentEditable ||
      element.matches(TEXT_FIELD) ||
      element.closest('[contenteditable]:not([contenteditable="false"])') !==
        null)
  );
}

function restoreFocus(): void {
  const element = returnFocus;
  returnFocus = null;
  if (element?.isConnected) element.focus();
}

const BUTTON_STYLE =
  "font:inherit;padding:6px 12px;border-radius:8px;border:1px solid var(--color-line-strong,#555);background:none;color:inherit;cursor:pointer";

function showNotice(): void {
  const previous = document.getElementById(CALL_RELOAD_NOTICE_ID);
  const active = document.activeElement;
  // A notice shown again keeps the place focus had before the first one.
  const hadFocus = previous?.contains(active) ?? false;
  if (!hadFocus) {
    returnFocus =
      active instanceof HTMLElement && active !== document.body ? active : null;
  }
  previous?.remove();
  const typing = isTyping(returnFocus);
  const box = document.createElement("div");
  box.id = CALL_RELOAD_NOTICE_ID;
  box.setAttribute("role", typing ? "alert" : "alertdialog");
  box.setAttribute("aria-labelledby", `${CALL_RELOAD_NOTICE_ID}-text`);
  box.setAttribute(
    "style",
    "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;" +
      "width:max-content;max-width:calc(100vw - 32px);box-sizing:border-box;padding:12px 14px;border-radius:12px;" +
      "background:var(--color-ply-2,#1c1c1c);color:var(--color-ink-1,#eee);" +
      "border:1px solid var(--color-line,#333);box-shadow:0 8px 24px rgb(0 0 0/.35);" +
      "font:14px/1.4 system-ui,sans-serif",
  );
  const text = document.createElement("p");
  text.id = `${CALL_RELOAD_NOTICE_ID}-text`;
  text.style.margin = "0";
  text.textContent =
    "Yap was just updated. Reload to finish loading it; reloading now drops your call.";
  const row = document.createElement("div");
  row.setAttribute("style", "display:flex;gap:8px;margin-top:10px");
  const now = document.createElement("button");
  now.type = "button";
  now.textContent = "Reload now";
  now.setAttribute("style", BUTTON_STYLE);
  now.onclick = () => {
    restoreFocus();
    const reload = heldReload;
    heldReload = null;
    reload?.();
  };
  const later = document.createElement("button");
  later.type = "button";
  later.textContent = "Reload after the call";
  later.setAttribute("style", BUTTON_STYLE);
  later.onclick = () => {
    text.textContent = "Yap will reload when your call ends.";
    box.setAttribute("role", "status");
    row.remove();
    restoreFocus();
  };
  row.appendChild(now);
  row.appendChild(later);
  box.appendChild(text);
  box.appendChild(row);
  document.body.appendChild(box);
  // Focus that was in the old notice moves to the new one, even while typing.
  if (!typing || hadFocus) later.focus();
}
