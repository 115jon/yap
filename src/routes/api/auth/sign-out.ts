import { createFileRoute } from "@tanstack/react-router";

import { signOutRoutes } from "@/server/routes/sign-out";

// Only referenced inside `server`, so the client build drops the import.
export const Route = createFileRoute("/api/auth/sign-out")({
  server: {
    handlers: signOutRoutes(),
  },
});
