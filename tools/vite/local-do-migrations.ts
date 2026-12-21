/**
 * The Durable Object migrations `vite dev` adds to wrangler.toml's. The plugin
 * appends them to that list, it does not replace it. wrangler.toml moves the
 * three older Root* classes in from another script, which does not exist
 * locally, so they are created here. A class wrangler.toml creates itself must
 * not be listed again: the dev server refuses to start.
 */
export const LOCAL_DO_MIGRATIONS = [
  {
    tag: "v1-local",
    new_sqlite_classes: [
      "RootMeetingRoom",
      "RootVoiceRoom",
      "RootRateLimiterDO",
    ],
  },
];
