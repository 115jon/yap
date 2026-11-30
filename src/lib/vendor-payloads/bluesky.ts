// ── Bluesky payloads ─────────────────────────────────────────────────────────
// The only place the shape of Bluesky's public AppView API is checked:
// `app.bsky.feed.getPosts` (a post, its author, counts and embed view) and
// `com.atproto.identity.resolveHandle`. Fields are tolerant (see
// @/lib/lenient-schema): a missing or retyped field decodes to `undefined`.

import { looseStruct } from "@/lib/schema";
import {
  lenient,
  lenientArray,
  lenientBoolean,
  lenientCount,
  lenientNumber,
  lenientText,
} from "@/lib/lenient-schema";
import { Schema } from "effect";

/** `GET /xrpc/com.atproto.identity.resolveHandle?handle=`. */
export const BlueskyResolveHandleResponse = looseStruct({
  did: lenientText,
});
export type BlueskyResolveHandleResponse =
  typeof BlueskyResolveHandleResponse.Type;

const AspectRatio = looseStruct({
  width: lenientNumber,
  height: lenientNumber,
});

const ImageView = looseStruct({
  thumb: lenientText,
  fullsize: lenientText,
  alt: lenientText,
  aspectRatio: lenient(AspectRatio),
});

/**
 * An embed view (`app.bsky.embed.*#view`). One flat shape for the cases we
 * read: images, a video (playlist + thumbnail), an external link card, and
 * `recordWithMedia`, whose `media` is another embed view (decoded again by
 * the caller).
 */
export const BlueskyEmbedView = looseStruct({
  $type: lenientText,
  images: lenientArray(ImageView),
  playlist: lenientText,
  thumbnail: lenientText,
  aspectRatio: lenient(AspectRatio),
  external: lenient(
    looseStruct({
      uri: lenientText,
      title: lenientText,
      description: lenientText,
      thumb: lenientText,
    }),
  ),
  media: lenient(Schema.Unknown),
});
export type BlueskyEmbedView = typeof BlueskyEmbedView.Type;

/**
 * A moderation label (`com.atproto.label.defs#label`) on a post or an
 * account. `neg` withdraws an earlier label of the same value.
 */
const Label = looseStruct({
  val: lenientText,
  neg: lenientBoolean,
});

export const BlueskyPostView = looseStruct({
  uri: lenientText,
  author: lenient(
    looseStruct({
      did: lenientText,
      handle: lenientText,
      displayName: lenientText,
      avatar: lenientText,
      labels: lenientArray(Label),
    }),
  ),
  labels: lenientArray(Label),
  record: lenient(
    looseStruct({
      text: lenientText,
      createdAt: lenientText,
    }),
  ),
  embed: lenient(Schema.Unknown),
  likeCount: lenientCount,
  replyCount: lenientCount,
  repostCount: lenientCount,
  quoteCount: lenientCount,
  indexedAt: lenientText,
});
export type BlueskyPostView = typeof BlueskyPostView.Type;

/**
 * `GET /xrpc/app.bsky.feed.getPosts`. A post that is gone (deleted, or a
 * record that never existed) is simply absent from `posts`.
 */
export const BlueskyGetPostsResponse = looseStruct({
  posts: lenientArray(BlueskyPostView),
});
export type BlueskyGetPostsResponse = typeof BlueskyGetPostsResponse.Type;

/** The self-label an author sets to hide their account from logged-out viewers. */
const NO_UNAUTHENTICATED = "!no-unauthenticated";
const SENSITIVE_MEDIA_LABELS = new Set([
  "porn",
  "sexual",
  "nudity",
  "graphic-media",
]);

type Labels = ReadonlyArray<{ val?: string; neg?: boolean }> | undefined;

/** The label values in force: a `neg` label withdraws its value. */
function activeLabels(...lists: Labels[]): Set<string> {
  const active = new Set<string>();
  const withdrawn = new Set<string>();
  for (const label of lists.flatMap((list) => list ?? [])) {
    if (!label.val) continue;
    (label.neg ? withdrawn : active).add(label.val.toLowerCase());
  }
  for (const value of withdrawn) active.delete(value);
  return active;
}

/**
 * The author asked not to be shown to logged-out viewers
 * (`!no-unauthenticated`). A public, unauthenticated fetch must not render
 * the post from the API.
 */
export function blueskyHidesFromLoggedOut(post: BlueskyPostView): boolean {
  return activeLabels(post.labels, post.author?.labels).has(NO_UNAUTHENTICATED);
}

/**
 * Whether a card may show the post's images, and the author's avatar. A
 * porn, sexual, nudity or graphic-media label on the post hides its images;
 * the same label on the account hides both, as Bluesky's own clients blur
 * them.
 */
export function blueskyMediaVisibility(post: BlueskyPostView): {
  postMedia: boolean;
  avatar: boolean;
} {
  const sensitive = (labels: Set<string>) =>
    [...labels].some((value) => SENSITIVE_MEDIA_LABELS.has(value));
  const account = sensitive(activeLabels(post.author?.labels));
  return {
    postMedia: !account && !sensitive(activeLabels(post.labels)),
    avatar: !account,
  };
}
