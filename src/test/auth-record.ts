import { AUTH_STORAGE_KEY, resetAuthStateForTests } from "@/lib/auth-state";

let rev = 0;

/** Signs the browser in as `token`, as an accepted sign-in records it. */
export function signInForTests(token: string, userId = "user-1") {
  rev++;
  localStorage.setItem(
    AUTH_STORAGE_KEY,
    JSON.stringify({
      rev,
      nonce: `test-${rev}`,
      epoch: rev,
      state: "signed-in",
      token,
      userId,
    }),
  );
}

/** Drops the record, and what this tab remembers of it. */
export function signOutForTests() {
  rev = 0;
  localStorage.removeItem(AUTH_STORAGE_KEY);
  resetAuthStateForTests();
}
