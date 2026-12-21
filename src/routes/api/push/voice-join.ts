import { createFileRoute } from "@tanstack/react-router";

import { voiceJoinPushRoutes } from "@/server/routes/voice-join-push";

// Only referenced inside `server`, so the client build drops the import.
export const Route = createFileRoute("/api/push/voice-join")({
  server: {
    handlers: voiceJoinPushRoutes(),
  },
});
