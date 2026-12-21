// Which voice channels have a warm standby session (or a claimed one). Light
// on purpose: the sidebar asks before it fetches join tickets of its own,
// without pulling the voice code in.
const warm = new Set<string>();

const keyOf = (channelId: string, serverId: string) =>
  `${serverId}:${channelId}`;

export function setStandbyWarm(
  channelId: string,
  serverId: string,
  isWarm: boolean,
): void {
  if (isWarm) warm.add(keyOf(channelId, serverId));
  else warm.delete(keyOf(channelId, serverId));
}

export function isStandbyWarm(channelId: string, serverId: string): boolean {
  return warm.has(keyOf(channelId, serverId));
}

/** What a completed click on a voice row asks of a warm standby. */
export interface EarlyPromoteRequest {
  channelId: string;
  serverId: string;
  userId: string;
  selfMute: boolean;
  selfDeaf: boolean;
}

type EarlyPromoter = (request: EarlyPromoteRequest) => boolean;
type EarlyPromoteCanceller = (except?: {
  channelId: string;
  serverId: string;
}) => void;

let promoter: EarlyPromoter | null = null;
let canceller: EarlyPromoteCanceller | null = null;

/** The voice code registers itself when it loads (a warm session implies it did). */
export function registerEarlyPromote(
  promote: EarlyPromoter,
  cancel: EarlyPromoteCanceller,
): void {
  promoter = promote;
  canceller = cancel;
}

/**
 * A completed activation of a voice row (click, tap, Enter, Space) whose
 * channel has a warm standby: promote it now, before the route and the view
 * have rendered. False when there is nothing warm to promote: the join then
 * takes today's path.
 */
export function promoteWarmStandbyOnActivation(
  request: EarlyPromoteRequest,
): boolean {
  if (!promoter || !isStandbyWarm(request.channelId, request.serverId)) {
    return false;
  }
  return promoter(request);
}

/** Another row was activated: an early promotion nobody adopted yet ends. */
export function cancelUnadoptedEarlyPromote(except?: {
  channelId: string;
  serverId: string;
}): void {
  canceller?.(except);
}

let serverDropper: ((serverId: string) => void) | null = null;

/** Registered by the voice code, like the early promoter. */
export function registerServerStandbyDrop(
  drop: (serverId: string) => void,
): void {
  serverDropper = drop;
}

/** This account lost a server: its standbys go. Other servers' stay. */
export function dropStandbysOnServer(serverId: string): void {
  serverDropper?.(serverId);
}

export function clearStandbyRegistryForTests(): void {
  warm.clear();
}
