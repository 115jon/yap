# Deploying the web Worker

The web app is one Cloudflare Worker, `ralph-meet` (TanStack Start built with
`@cloudflare/vite-plugin`, plus the `MEETING_ROOM`, `VOICE_ROOM` and
`RATE_LIMITER` Durable Objects). [`.github/workflows/deploy-web.yml`](../.github/workflows/deploy-web.yml)
deploys it: a Worker Preview first, then production.

## What runs when

On every push to `main`, after the CI workflow succeeds, `deploy-web` checks out
that commit and runs:

1. `pnpm run build`. Every later step uses this one build.
2. `node scripts/write-preview-config.mjs`, which writes
   `dist/server/wrangler.preview.json` (see [Durable Object migrations](#durable-object-migrations-in-previews)).
3. `node scripts/migrate-preview-d1.mjs`, which applies pending migrations to
   the preview D1 database.
4. `wrangler preview --name main`, which updates the Preview named `main`.
5. `node scripts/smoke-web.mjs <preview URL>`. If it fails, the run stops here.
6. Production, only when the [kill switch](#kill-switch) is on and the commit is
   still the tip of `main`:
   1. Record the version production is serving (`wrangler deployments list`).
   2. `wrangler d1 migrations apply ralph-chat-db --remote`.
   3. `node scripts/store-carried-assets.mjs`, which stores this build's hashed
      files for later deploys (see [Earlier builds' assets](#earlier-builds-assets)).
   4. `wrangler deploy --env=""`, the same build as the Preview.
   5. `node scripts/smoke-web.mjs <production URL>`.
   6. If the deploy or that smoke test fails, `wrangler rollback` to the
      recorded version, smoke test again, and fail the run.

## Earlier builds' assets

A deploy serves only the static files of its own build, so a hashed file from
any other build answers 404. Right after a deploy the previous build's HTML can
still be served for a short while, and tabs that were open across a deploy
request lazy chunks of their own build; both would stall on 404s.

Each production deploy stores its hashed files in a bucket of their own, bound
as `CARRIED_ASSETS` (nothing user-writable shares it, so the Worker never
serves an upload as a script), and the Worker serves a stored file when a
request for `/assets/<name>` reaches it, which happens only when the current
build lacks that file (`src/server/carried-assets.ts`). A stored file gets the
same `Cache-Control: public, max-age=31536000, immutable` as a build file, and
`X-Content-Type-Options: nosniff`; anything else under `/assets/` that reaches
the Worker, or any request when the binding is missing, gets a plain 404.

The bucket is defined per stage in `infra/data.ts`, named by
`carriedAssetsBucketName` in `infra/stages.ts`: production and the shared
preview have fixed names (the same ones `wrangler.toml` binds), and every
other stage gets a bucket of its own named from the stage, so no stage but
`prod` can reach production's. Keys mirror the site's paths: `assets/<name>`
and the index `index.json`.

`scripts/store-carried-assets.mjs` (logic in `scripts/lib/carry-assets.mjs`)
runs just before the production deploy, with the generated production config
(`dist/server/wrangler.json`), and:

- reads the store's index (`index.json`); if it cannot be read
  for any reason other than not existing yet, it leaves the store alone;
- uploads the build's files the store does not have yet;
- prunes the store: a file stays while it was part of one of the last 5 builds
  or was last part of a build less than 7 days ago, whichever keeps more;
- stores only plain files directly under `assets/` whose names end in a
  content hash, never HTML, the server bundle or other files.

A build is counted once per commit, so a rerun or a retried deploy of the same
commit does not use up one of the 5. Uploads run 8 at once, and a failed upload
is tried twice more, then left out of the index and tried again next time. The
index is written every 25 uploads, so a run cut short by the step's time limit
leaves an index the next run continues from. The index is written before
anything is pruned: if that write fails nothing is deleted, and a failed delete
goes back into the index to be pruned next time. An index that cannot be
parsed is treated as an empty store, which orphans the files it listed: they
stay in the bucket, unpruned, until its `assets/` is cleared by hand. Any
failure only logs a warning, and the step has a time limit and may fail
without failing the deploy. Only production steps run the script,
and the store is the bucket the given config binds, so a Preview (which binds a
bucket of its own) never writes to or prunes production's store. A rollback
does not build and is not affected.

A rollback serves only the files the older version was uploaded with, so tabs
opened on a newer build lose their lazy chunks; the recovery script in the
document head (`src/lib/boot-watchdog.ts`) reloads on a failed chunk load to
pick up the rolled-back build, but never by itself during a voice call.
Runs that stop before production (the kill switch is off, or the commit is no
longer the tip of `main`) do not register their build.

### Creating the buckets

The stack does not manage production or the shared preview yet, so their two
buckets are created by hand, once, before the first deploy that binds them
(a deploy whose binding names a missing bucket fails). Use the names of
`PROD_CARRIED_ASSETS_BUCKET` and `PREVIEW_CARRIED_ASSETS_BUCKET` in
`infra/stages.ts`:

```sh
pnpm exec wrangler r2 bucket create <PROD_CARRIED_ASSETS_BUCKET>
pnpm exec wrangler r2 bucket create <PREVIEW_CARRIED_ASSETS_BUCKET>
```

Leave both private: no public access (no `r2.dev` URL) and no custom domain.
Only the Worker binding and the deploy step read or write them. Other stages
get their buckets from the stack.

### Moving off the Actions cache

Before this store, earlier builds' files were carried in the Actions cache. So
that the first deploys with the store still carry the builds before it, the
workflow restores the last cached store (read only; nothing saves it any more)
and the store step takes its files the store lacks (`--earlier .asset-carry`),
each with its own history. Their builds are not counted among the 5, so those
files stay while they were last part of a build less than 7 days ago.

Follow-up: once the store's `index.json` lists 5 builds, remove the "Restore
earlier builds' assets from the cache" step and `--earlier` from
`deploy-web.yml`, and the `earlierDir` option from
`scripts/lib/carry-assets.mjs`.

## Kill switch

Production steps run only when the repository variable `WEB_DEPLOY_ENABLED` is
`true`. With any other value, or unset, the workflow still builds, deploys and
smoke tests the Preview, then stops before production and says why in the
summary. Manual rollbacks (`rollback_version_id`) are not gated by the switch,
so turning deploys off never takes away the way back.

```sh
gh variable set WEB_DEPLOY_ENABLED --body true    # turn production deploys on
gh variable set WEB_DEPLOY_ENABLED --body false   # turn them off
```

## Rolling back

Find the version to return to:

```sh
pnpm exec wrangler deployments list
```

Then either run the workflow with `rollback_version_id`, or roll back locally:

```sh
pnpm exec wrangler rollback <version-id> --message "why"
```

A rollback changes the Worker code and its configuration only. D1 migrations
are not reverted, so every migration must keep working with the previous
version of the code. A rollback to a version from before a Durable Object
migration may be refused; check `wrangler rollback`'s output.

## Manual deploy (fallback)

`pnpm run deploy:main` still works from a local checkout logged in with
`wrangler login`: it builds yap-core-wasm (Rust, see README "Development";
before anything touches production), applies production migrations, builds
and runs `wrangler deploy --env=""`. It skips the Preview and the smoke tests, so run
`node scripts/smoke-web.mjs <production URL>` afterwards.

## Preview resources

`wrangler preview` uses only the `previews` block of `wrangler.toml`, never the
production bindings:

| Binding                                      | Preview resource                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| `DB`                                         | D1 `ralph-chat-db-preview`                                                         |
| `CACHE`                                      | KV namespace `ralph-meet-cache-preview`                                            |
| `BUCKET`                                     | R2 bucket `ralph-chat-attachments-preview`                                         |
| `CARRIED_ASSETS`                             | The Preview's own carried-assets bucket, never production's                        |
| `BACKGROUND_TASKS`                           | Not bound: a Preview cannot consume a queue, so the Worker runs those tasks inline |
| `MEETING_ROOM`, `VOICE_ROOM`, `RATE_LIMITER` | A new Durable Object namespace per Preview                                         |

`previews.vars` copies the production vars except two. `KOVA_AUTH_URL` and
`VITE_KOVA_AUTH_URL` are left out, so the Worker falls back to
`DEFAULT_KOVA_AUTH_URL` in `src/lib/site-defaults.ts`, the same value as
production. `wrangler preview` warns that both are missing; that is expected.
`REALTIME_ALLOWED_ORIGINS` leaves out the production origin. A Preview always
accepts WebSockets from its own origin.

The Preview URL is `https://main-ralph-meet.<account subdomain>.workers.dev`.
Previews are public by default.

### What does not work in a Preview

- **Secrets.** Previews do not inherit production secrets. Until they are set,
  realtime admission, calls, TURN and GIF search fail in Previews, while pages
  and plain API reads still work. To set one for all new Previews:
  `pnpm exec wrangler preview base-config secret put <NAME>`. For an existing
  Preview: `pnpm exec wrangler preview secret put <NAME> --name main`. The names
  are listed at the top of `wrangler.toml`.
- **Egress proxy.** TikTok lookups (`/api/tiktok-video`, link embeds) go
  through the house egress proxy, `https://egress.115jon.com`, when the Worker
  has `EGRESS_PROXY_SECRET`. Production has it; Previews do not, so a Preview
  fetches TikTok and tikwm directly, and age-gated posts do not get a playable
  video there. See [Egress proxy](#egress-proxy).
- **Background tasks.** A Queue consumer cannot target a Preview, so tasks sent
  to `BACKGROUND_TASKS` stay in the preview queue and never run.
- **Cron triggers.** They run on production only.
- **Sign-in.** It works only from origins allowed on the Kova app, and a
  Preview origin is not one of them.

### Preview D1 migrations

`wrangler.preview-migrations.toml` names the preview database for
`wrangler d1 migrations`. It must name the same database as
`[[previews.d1_databases]]` in `wrangler.toml`. The `migrations/` folder starts
at `004` and assumes the base tables exist, so on an empty database
`scripts/migrate-preview-d1.mjs` first loads `d1_schema.sql` and records every
migration file as applied. After that it only applies new migrations. Keep
`d1_schema.sql` in step with `migrations/`.

### Durable Object migrations in Previews

A Preview replays the top-level Durable Object migrations into an empty
namespace. Production's `v4-transfer-from-ralph-meet-do` step transferred the
classes in from the retired `ralph-meet-do` Worker, which no longer has them,
so the transfer fails for every new Preview (API error 10074).
`scripts/write-preview-config.mjs` writes a copy of the generated config in
which that step creates the same classes as new SQLite classes, under the same
tag. Production deploys use the unmodified `dist/server/wrangler.json`. A new
top-level migration needs no change to the script.

## Smoke test

```sh
node scripts/smoke-web.mjs <baseUrl> [--label <name>]
```

It checks that `/api/healthz` returns 200, that `/`, `/sign-in` and `/activate`
return the HTML app shell, that a hashed `/assets/*.js` from the page is served
as JavaScript, that `/api/users/me` without auth returns 401, that an unknown
invite returns a JSON 404 (a D1 query), and that `/api/gateway` without a
WebSocket upgrade returns a 4xx. Each check is retried (`SMOKE_ATTEMPTS`,
default 6, `SMOKE_RETRY_DELAY_MS`, default 5000) with a per-request timeout
(`SMOKE_TIMEOUT_MS`, default 15000). It exits 1 and prints a table when a
check fails.

## Required settings

| Kind     | Name                    | Purpose                                                                                                                                   |
| -------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Secret   | `CLOUDFLARE_API_TOKEN`  | Workers Scripts, D1, KV, R2 and Queues edit; Account Settings, User Details and Memberships read.                                         |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account.                                                                                                                   |
| Variable | `WEB_DEPLOY_ENABLED`    | Kill switch. `true` enables production steps.                                                                                             |
| Variable | `WEB_PRODUCTION_URL`    | Optional. Production base URL for the smoke test. Without it, the workflow uses `DEFAULT_PUBLIC_WEB_URL` from `src/lib/site-defaults.ts`. |

The token is passed only to the steps that call Cloudflare.

## Egress proxy

From Cloudflare's shared IP ranges tikwm answers `Free Api Limit` for every
caller and TikTok's player API sometimes answers 404, so an age-gated TikTok
resolves to no video. `src/lib/egress-proxy.ts` sends those requests through a
signed proxy on a US server instead.

| Name                  | Kind   | Notes                                               |
| --------------------- | ------ | --------------------------------------------------- |
| `EGRESS_PROXY_SECRET` | Secret | HMAC key. Set in production. Unset: proxy disabled. |
| `EGRESS_PROXY_URL`    | Var    | Optional. Defaults to `https://egress.115jon.com`.  |

- Each call is `POST /fetch` (or `/resolve` for short links) with a JSON body
  and `X-Egress-Timestamp` / `X-Egress-Signature` headers
  (`hex(HMAC_SHA256(secret, ts + "
" + body))`). The timestamp must be within
  60 seconds of the proxy's clock, and every body carries a fresh nonce.
- The proxy only reaches `tiktok.com` (and `www`, `m`, `vm`, `vt`) and
  `tikwm.com`. Instagram and X mirrors are disabled on it.
- tikwm always goes through the proxy when it is enabled. The player API, the
  post page and short-link resolution go direct first and use the proxy when
  the direct request is refused, empty or unreachable.
- Failures: 429 and 503 pause the proxy for `Retry-After`; 424 and non-JSON
  answers count as soft failures; 400, 401, 403 and 413 are logged once as
  `The egress proxy refused a request` and pause the proxy for ten minutes.
  Direct and proxy requests have separate circuits (`<provider>@egress`).
- To rotate the key, change it on the proxy and run
  `pnpm exec wrangler secret put EGRESS_PROXY_SECRET` together.

## Site admin

The site-admin console is its own Worker, `yap-admin`, in `apps/admin`, behind
a Kova-only gate. Its setup, secrets and deploy are in
[apps/admin/README.md](../apps/admin/README.md). The main Worker has no admin
page or admin API. It enforces what the console writes: the kill switches
and the site banner (`site_settings`, `GET /api/site-config`) and account
suspensions (`users.suspended_at`).

Migration `041_site_admin.sql` adds the audit log, the suspension columns,
site settings, cron run records and the daily activity rollup. Apply it with
the main deploy before deploying `yap-admin`. The main build stamps the
commit from `GITHUB_SHA` (or `git rev-parse HEAD` locally).
