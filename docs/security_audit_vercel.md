# Vercel Deployment Security Audit

**Scope**: Static review and automated integration tests covering `api/index.ts`, `vercel.json`, `src/server/server.ts`, `src/server/store.ts`, `src/server/discord.ts`, and `src/server/spectrumClient.ts`.

## Controls Verified

| Area | Status | Implementation |
| :--- | :--- | :--- |
| Public API authentication | Pass (fail-closed) | On Vercel (`VERCEL=1`), every `/api/*` endpoint except `/api/auth/*` and `/api/cron/notify` requires an HMAC-SHA256 signed `HttpOnly; SameSite=Strict; Secure` cookie. Missing or short (`<16` char) `APP_ACCESS_SECRET` returns HTTP `503`. |
| Cron endpoint authentication | Pass (fail-closed) | `GET /api/cron/notify` requires `Authorization: Bearer <CRON_SECRET>` compared with SHA-256 + `crypto.timingSafeEqual`. Missing or short `CRON_SECRET` returns HTTP `503`. |
| Secrets encrypted at rest | Pass (Redis mode) | When `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured, `moodleSession` and `discordWebhookUrl` are encrypted with AES-256-GCM before being written to Redis using `SPECTRUM_ENCRYPTION_KEY` (or `APP_ACCESS_SECRET`). |
| Secret non-leakage | Pass | `GET /api/session` never returns the `MoodleSession` token. `GET /api/webhook` masks the token to its last 4 characters. Responses set `Cache-Control: no-store`. |
| SSRF protection | Pass | Upstream requests allow only `https://spectrum.um.edu.my` allowlisted paths (`/my/`, `/course/`, `/lib/ajax/service.php`, `/mod/attendance/`). Webhook requests allow only `https://discord.com/api/webhooks/<id>/<token>` (or `discordapp.com`) with `redirect: "manual"`. |
| CSRF & clickjacking protection | Pass | `SameSite=Strict` cookie plus `Host`/`Origin` hostname matching (with optional `APP_ORIGIN`). `vercel.json` sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Strict-Transport-Security`. |
| Request body limits | Pass | JSON bodies are capped at 64 KB (`HTTP 413` above limit). |
| Attendance integrity | Pass | Scheduled and manual webhook checks are strictly read-only alerts and never auto-submit attendance. |

## Remaining Operational Risks (Must Know Before Deploying)

1. **Vercel Schedules cadence & jitter**: `vercel.json` replaces legacy `crons` with a private Vercel Schedule (`attendance-refresh`) targeting `api/schedules/attendance-refresh` (`experimentalTriggers: [{ "type": "schedule/v1beta" }]`), with cron `0 7-17 * * *` in `Asia/Kuala_Lumpur` (hourly from 7:00 AM to 5:00 PM MYT; silent from 6:00 PM through 7:00 AM next day). On Vercel Hobby, schedules run with a 15-minute jitter window and are not retried on failure. The legacy `/api/cron/notify` route remains protected by `CRON_SECRET` for manual/external calls if needed.
2. **`MoodleSession` grants full account access**: Anyone who steals both `APP_ACCESS_SECRET` and your Upstash credentials (or accesses your unlocked dashboard) can use your stored `MoodleSession` cookie. Use a randomly generated 32+ character `APP_ACCESS_SECRET` and rotate it if ever exposed.
3. **No rate limiting on `/api/auth/login`**: Brute-forcing a short password is a risk on a public URL. Mitigation: use a high-entropy random secret (`openssl rand -hex 24`) instead of a memorable password, or enable Vercel Attack Challenge Mode / Password Protection if available on your plan.
4. **Local filesystem is ephemeral on Vercel**: Never deploy to Vercel without setting `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`—otherwise saved cookies, courses, and webhook URLs will disappear between cold starts or fail on read-only serverless disk.
5. **Campus IP restrictions & cookie expiry**: Vercel serverless requests originate from cloud IPs, not UM `eduroam`. If SPeCTRUM restricts attendance checks to campus IP ranges or expires `MoodleSession` frequently, scheduled checks will report `SESSION_EXPIRED` or blocked responses until updated.
6. **Discord webhook token sensitivity**: Anyone with the raw Discord webhook URL can post messages to that channel. Use a private personal Discord server channel and delete/regenerate the webhook in Discord if leaked.
7. **Live HTML selectors unverified**: `src/server/parser.ts` still uses provisional Moodle 4.x selectors until verified against a live `spectrum.um.edu.my` HTML capture.
8. **Runtime dependency audit (`npm.cmd audit --omit=dev`)**: 9 advisories (1 moderate, 8 high) under `cheerio`'s transitive dependencies (`css-what`, `domutils`, `parse5`, `htmlparser2`) — all involving ReDoS/DoS/stack-overflow on crafted deeply nested HTML or selectors. Practical exposure is low because CSS selectors are hardcoded and input HTML is fetched solely from `https://spectrum.um.edu.my`. Do not run `npm audit fix --force` (it suggests downgrading to `cheerio@0.22.0`); upgrade when `cheerio` ships patched transitive versions.
