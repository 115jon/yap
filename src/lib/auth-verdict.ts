export type AuthVerdict = "ok" | "unverified" | "terminal";

export function authVerdict(
  status: number,
  source: "app" | "session" | "socket",
): AuthVerdict {
  if (
    (status === 401 && source === "session") ||
    (status === 4004 && source === "socket")
  ) {
    return "terminal";
  }
  return status >= 200 && status < 300 ? "ok" : "unverified";
}

export class UnverifiedSessionError extends Error {
  readonly status = 503;

  constructor() {
    super("The session could not be verified");
    this.name = "UnverifiedSessionError";
  }
}
