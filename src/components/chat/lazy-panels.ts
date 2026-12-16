import { lazy } from "@/lib/recoverable-lazy";

import { afterLoadIdle } from "@/lib/idle";
import { loadChunk } from "@/lib/load-chunk";

// Panels and dialogs the chat shell only draws after a click. Each is its own
// chunk, so the shell does not carry them (the GIF picker, message search and
// channel settings are about 100 KB raw between them). `warmLazyPanels` pulls
// them in at idle after load, so the first click does not wait on the network.
const loadChannelSettingsModal = () =>
  loadChunk(() => import("./ChannelSettingsModal"));
const loadGifPickerModal = () => loadChunk(() => import("./GifPickerModal"));
// Search also needs yap-core-wasm (its terms, highlights and excerpts), so
// the panel's chunk and the module load together.
const loadSearchPanel = () =>
  Promise.all([
    loadChunk(() => import("./SearchPanel")),
    loadChunk(() => import("@/lib/yap-core-wasm/load")).then((m) =>
      m.loadYapCore(),
    ),
  ]).then(([panel]) => panel);

export const LazyChannelSettingsModal = lazy(loadChannelSettingsModal);
export const LazyGifPickerModal = lazy(loadGifPickerModal);
export const LazySearchPanel = lazy(loadSearchPanel);

export function warmLazyPanels(): () => void {
  return afterLoadIdle(() => {
    for (const load of [
      loadGifPickerModal,
      loadSearchPanel,
      loadChannelSettingsModal,
    ]) {
      void load().catch(() => {});
    }
  }, 5000);
}
