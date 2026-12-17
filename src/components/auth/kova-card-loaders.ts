/**
 * Loads the SDK's sign-in and sign-up cards from their own SDK entries. The
 * route loaders call these, so this module is in the boot chunk and keeps to
 * the loads; the cards themselves are in kova-cards.tsx.
 */
import type { SignIn } from "@kova/react/sign-in";
import type { SignUp } from "@kova/react/sign-up";
import { loadChunk } from "@/lib/load-chunk";

let signIn: typeof SignIn | undefined;
let signUp: typeof SignUp | undefined;

/** The cards that have loaded. */
export const loadedCards = () => ({ signIn, signUp });

export function loadSignInCard(): Promise<typeof SignIn> {
  return loadChunk(() => import("@kova/react/sign-in")).then(
    (entry) => (signIn = entry.SignIn),
  );
}

export function loadSignUpCard(): Promise<typeof SignUp> {
  return loadChunk(() => import("@kova/react/sign-up")).then(
    (entry) => (signUp = entry.SignUp),
  );
}

/** For a route loader: the page renders either way, and a card that failed says so. */
export function preloadCard<T>(load: () => Promise<T>): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  return load().then(
    () => {},
    () => {},
  );
}
