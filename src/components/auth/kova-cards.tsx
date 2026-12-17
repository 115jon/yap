/**
 * The SDK's sign-in and sign-up cards, from their own SDK entries so they stay
 * out of the app's first load. The provider, hooks and base styles stay at
 * the root (`@kova/react`); the entries share its context. Import the cards
 * from here only: a value import of SignIn, SignUp or UserSecurity from the
 * SDK root puts them back in the boot chunk (boot-auth-imports.test.ts).
 *
 * A page's route loader starts its card's chunk beside the route's own
 * (kova-card-loaders.ts), and a card already in when the page mounts renders
 * at once (recoverable-lazy's `loaded`). Otherwise the card's space stands empty until it lands: the card
 * draws no surface of its own (auth-card-appearance.ts), so nothing flashes
 * and nothing moves.
 */
import { Suspense, type ComponentProps } from "react";
import type { SignIn } from "@kova/react/sign-in";
import type { SignUp } from "@kova/react/sign-up";
import {
  loadedCards,
  loadSignInCard,
  loadSignUpCard,
} from "@/components/auth/kova-card-loaders";
import { lazy } from "@/lib/recoverable-lazy";

type SignInProps = ComponentProps<typeof SignIn>;
type SignUpProps = ComponentProps<typeof SignUp>;

const LazySignIn = lazy(
  () => loadSignInCard().then((Card) => ({ default: Card })),
  () => loadedCards().signIn,
);
const LazySignUp = lazy(
  () => loadSignUpCard().then((Card) => ({ default: Card })),
  () => loadedCards().signUp,
);

// The cards' measured heights, phone width then wider (the column stops at
// 440px): held while a card loads.
const SIGN_IN_SPACE = "min-h-[643px] min-[488px]:min-h-[640px]";
const SIGN_UP_SPACE = "min-h-[669px] min-[488px]:min-h-[685px]";

export function SignInCard(props: SignInProps) {
  return (
    <Suspense fallback={<div aria-busy className={SIGN_IN_SPACE} />}>
      <LazySignIn {...props} />
    </Suspense>
  );
}

export function SignUpCard(props: SignUpProps) {
  return (
    <Suspense fallback={<div aria-busy className={SIGN_UP_SPACE} />}>
      <LazySignUp {...props} />
    </Suspense>
  );
}
