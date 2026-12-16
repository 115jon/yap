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

export function clearStandbyRegistryForTests(): void {
  warm.clear();
}
