import { createFileRoute } from "@tanstack/react-router";

import { bootstrapRoutes } from "@/server/routes/bootstrap";

// Only referenced inside `server`, so the client build drops the import.
export const Route = createFileRoute("/api/bootstrap")({
  server: {
    handlers: bootstrapRoutes(),
  },
});
