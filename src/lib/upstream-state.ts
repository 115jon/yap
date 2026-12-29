// Keep the registry independent of safeFetch and Effect Schema. Every test
// resets this state, even in files that never create a guard or memo.
const resettables = new Set<{ reset(): void }>();

export function registerUpstreamState(item: { reset(): void }): void {
  resettables.add(item);
}

export function resetUpstreamState(): void {
  for (const item of resettables) item.reset();
}
