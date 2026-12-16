// Set once the link embed chunk has resolved: a row mounted after that (a
// recycled one scrolling in) renders its embed at once instead of flashing a
// skeleton.
let loaded = false;

export const isLinkEmbedLoaded = () => loaded;
export const markLinkEmbedLoaded = () => {
  loaded = true;
};
export const resetLinkEmbedLoadedForTests = () => {
  loaded = false;
};
