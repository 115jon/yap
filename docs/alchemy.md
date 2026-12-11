# Alchemy

Yap's Cloudflare resources move from a hand-maintained `wrangler.toml` to
[Alchemy v2](https://v2.alchemy.run) (`alchemy` and `@alchemy.run/cloudflare`
`2.0.0-beta.85`, the same pin as t3code's relay). The stack is
`alchemy.run.ts`; its modules are in `infra/`. State lives in the Cloudflare
account (`Cloudflare.state()`, the `alchemy-state-store` Worker).

The plan is §4 of `docs/infra-latency-plan.md`. Each phase lands as its own PR:

| Phase | Scope                                                                                                                | Production touched              |
| ----- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| 0     | Spike: throwaway stages, Durable Object adoption proof                                                               | no                              |
| 1     | Adopt D1, KV, R2 and queues (`adopt(true)`, `RemovalPolicy.retain()`), preview first                                 | data resources only, no changes |
| 2     | Worker, vars, secrets, crons, queue consumer, observability, custom domain, DNS; `pr-<n>` stages; `mobile-dev` stage | preview stage only              |
| 3     | Production cutover, CI switch, delete `wrangler.toml` and `wrangler.preview-migrations.toml`                         | yes                             |

## Stages

`infra/stages.ts` names them:

- `prod`: the live Worker `ralph-meet`, `yap.115jon.com`, and the production
  data, all adopted.
- `preview`: adopts the preview data (`ralph-chat-db-preview`,
  `ralph-meet-cache-preview`, `ralph-chat-attachments-preview`). Its Worker
  is what deploy-web smoke tests before production, in place of the Worker
  Preview named `main`.
- `pr-<number>`: one per pull request, destroyed when the PR closes. It has its own
  Worker (and so its own Durable Object namespaces), its own queue with a
  consumer (Worker Previews could not consume queues), and a D1 database
  cloned from the preview database.
- `mobile-dev`: Worker code run locally against production data, through `.ref`.
- Any other name is a scratch stage with throwaway resources.

## Phase 0 findings

### Durable Object migration history (the critical risk)

Production `ralph-meet` hosts six SQLite namespaces: `MeetingRoom`,
`VoiceRoom` and `RateLimiterDO` (v1–v3), and `RootMeetingRoom`,
`RootVoiceRoom` and `RootRateLimiterDO`, which v4 transferred in from the
retired `ralph-meet-do`. The Worker Preview `main` adds a second set.

`infra/spike/do-history/` reproduces that history. `wrangler.aux.toml`
deploys `yap-spike-do` with the three classes and data. `wrangler.main.toml`
deploys `yap-spike` with production's exact v1–v4 migrations, transferring
the classes from `yap-spike-do`. Then `yap-spike-do` is deleted, as
`ralph-meet-do` was. `alchemy.run.ts` adopts `yap-spike` with the production
binding names and classes.

Results (2026-12-11):

1. Adoption deploy: Alchemy logged `durable object reconciliation` with
   `deletedClasses`, `renamedClasses`, `transferredClasses` and
   `newSqliteClasses` all empty. All six namespace ids were identical before
   and after, and the data written before the transfer still read back.
2. A second deploy with a code change: same empty reconciliation, now driven
   by Alchemy's `alchemy:dos:` script tag.
3. Alchemy moves the Worker from the legacy `migrations` list to
   Cloudflare's declarative `exports` map, which declares every namespace the
   script owns, bound or not. After that, a `wrangler deploy` with the old
   v1–v4 config is **rejected** by Cloudflare (`provisioned_class_missing_from_config`)
   and changes nothing. So is `wrangler rollback` to a pre-Alchemy version.
   Both fail safe: namespaces and data were unchanged.
4. `wrangler rollback` to a version Alchemy deployed works.

Why it holds: on the first deploy over a Worker without Alchemy tags,
`WorkerProvider` matches each Durable Object binding to the live binding of
the same **name** and reuses its class (`Workers/WorkerProvider.ts`, "first
deploy must match the existing class name"). A class is deleted only if an
earlier Alchemy deploy recorded it, or a live binding of that name disappears.
The `exports` map keeps every namespace Cloudflare reports for the script.

Consequences:

- Keep the binding names `MEETING_ROOM`, `VOICE_ROOM` and `RATE_LIMITER` and
  their `Root*` classes. Never rename a binding in the same deploy as the
  cutover.
- `custom-server-entry.ts` must keep exporting all six classes: the
  `exports` map declares them, and Cloudflare requires a declared class to
  exist.
- After the cutover, rollbacks can only target Alchemy-deployed versions.
  deploy-web's rollback step must pick from those.
- Nothing may run `wrangler deploy` against `ralph-meet` after the cutover.
  It would fail, not corrupt anything.

### Secrets

Cloudflare keeps a secret binding that a script upload leaves out. Alchemy
deletes only the secrets that an earlier Alchemy deploy uploaded
(`WorkerProvider.ts`, "secrets set outside Alchemy … are left alone"). The 13
secrets set with `wrangler secret put` therefore survive adoption.
`infra/worker.ts` binds a secret only when its value is in the deploy
environment, so each one moves to CI when its value is available. Once a
deploy has uploaded a secret, every later deploy must set it, or Alchemy
removes it.

### Build and runtime

- `Website.Vite` turns off the official `@cloudflare/vite-plugin` already in
  `vite.config.ts` and builds with Alchemy's own plugin. Plain `vite dev`
  keeps using the official plugin and `wrangler.toml` until phase 3.
- Alchemy adds `new_module_registry` by default. The stack sets
  `legacy_module_registry` to keep the module registry production runs on.
- The yap-core wasm must be built first (`node scripts/build-core-wasm.mjs`);
  `vite build` alone does not build it.
- `migrations/` starts at `004` and assumes the tables in `d1_schema.sql`, so
  a new D1 database cannot run them from empty. Throwaway stages clone the
  preview database (`clone` on `D1.Database`), which carries its tables, data
  and migration history. `clone` applies only when the database is created.
- Both production and preview D1 have all 49 migrations recorded in
  `d1_migrations`, which is what Alchemy's one-way conversion validates.
- Alchemy's Vite bundler drops any asset that is also imported by URL from
  the Worker upload. The yap-core wasm is imported both ways (`?url` for the
  client, as a module on the server), so every SSR route failed with
  `No such module ".../yap_core_wasm_bg-*.wasm"`. The pnpm patch
  `patches/alchemy@2.0.0-beta.85.patch` keeps `.wasm` files in the server
  bundle; it also carries t3code's fix for a failed `Artifacts.cached`
  effect hanging later callers (alchemy-run/alchemy#2981). With it, the
  `spike-web` stage passed all 8 checks in `scripts/smoke-web.mjs`.

### Custom domain and DNS

`domain` on the Worker creates the Workers custom domain and its proxied DNS
record in one step (about 95 s on the first deploy). `infra/stages.ts`
gives production `yap.115jon.com`. Other stages have no domain unless
`YAP_STAGE_DOMAIN` names a one-level `*.115jon.com` host, which is how
`yap-spike-web.115jon.com` was tested (served `/api/healthz` 200 at once).
The legacy `.site` domain stays attached by hand and is never declared.

### Data resources to adopt (phase 1)

| Resource | Production                                              | Preview                                  |
| -------- | ------------------------------------------------------- | ---------------------------------------- |
| D1       | `ralph-chat-db` (`0b10b6c3-…`)                          | `ralph-chat-db-preview` (`6377d48f-…`)   |
| KV       | title `CACHE` (`0ee41653…`)                             | `ralph-meet-cache-preview` (`f88422d0…`) |
| R2       | `ralph-chat-attachments`                                | `ralph-chat-attachments-preview`         |
| Queues   | `ralph-meet-background-tasks`, `-dlq` (retention 1 day) | none                                     |

Both buckets have only Cloudflare's default rule (abort multipart uploads
after 7 days) and no CORS. The consumer is `batch_size 1`, `max_wait_time_ms
1000`, `max_retries 5`, `retry_delay 30`, DLQ
`ralph-meet-background-tasks-dlq`.

Changing `primaryLocationHint` or `jurisdiction` on a named D1 database
replaces it, and the replacement deletes the old database first. The adopted
declarations must not set either.

## Postgres slot

`infra/postgres.ts` is the module for the Advin VPS, not yet wired in. It copies
t3code's house relay: a Cloudflare Tunnel origin (`yap-pg.115jon.com`, like
`t3-pg.115jon.com`), Hyperdrive with caching off and a tuned
`originConnectionLimit`, no PgBouncer, `prepare: false` in the client, and
Drizzle migrations in `migrations/postgres/<timestamp>_<name>/`. Add a
`databaseHealth` step to the 10-minute cron when it goes live.

## Patterns to share with Kova

Kova (ralph-auth) is moving to the same Alchemy version. These pieces carry
over unchanged:

- `infra/stages.ts`: stage kinds (`prod`, `preview`, `pr-<n>`, dev, scratch)
  and `isThrowawayStage`.
- Adopting a wrangler Worker that has Durable Objects: keep binding names and
  classes, then check the `durable object reconciliation` log line on the
  first deploy. `infra/spike/do-history/` is a template for proving it on a copy.
- Secrets: bind only when present (`presentSecrets` in `infra/worker.ts`)
  so adoption keeps the wrangler-set values.
- `legacy_module_registry` when matching an existing wrangler runtime.
- `infra/postgres.ts` for Hyperdrive over a Tunnel.
- Yap will bind Kova's `ralph-auth-server` as a cross-script service
  reference, so Kova's stack must deploy before Yap's when both change.

## Local credentials

Alchemy's `default` profile (`~/.alchemy/profiles/default/cloudflare.json`)
uses a user API token scoped to this account and the `115jon.com` zone. The
scopes are: Workers Scripts, KV, D1, R2, Queues, Hyperdrive, Tunnel and
Observability write; Account Settings read; Workers Tail read; DNS write,
Workers Routes write, Zone read, Zone Settings read and SSL write on the
zone; User Details and Memberships read. The earlier token in that profile
had stopped authenticating. Alchemy reported that as "Rate limited".
