# SPeCTRUM Attendance

Personal React + Node.js dashboard for checking open Universiti Malaya SPeCTRUM (`spectrum.um.edu.my`) attendance sessions, sending alert-only Discord webhook notifications, and submitting attendance manually.

## Prerequisites

- Node.js 20+ LTS (`node -v`).
- On Windows PowerShell where `npm.ps1` execution policy is restricted, use `npm.cmd` instead of `npm`.

## Quick Start (Local)

```powershell
npm.cmd install
npm.cmd run build
npm.cmd start
```

Open `http://127.0.0.1:3001`.

## Development Mode

```powershell
npm.cmd run dev:server   # http://127.0.0.1:3001
npm.cmd run dev:client   # http://127.0.0.1:5173 (proxies /api to :3001)
```

## Deploying to Vercel

Deploy with these required **Environment Variables** in Vercel Project Settings:

| Variable | Purpose |
| :--- | :--- |
| `APP_ACCESS_SECRET` | Random 32+ char secret to unlock the dashboard and sign `HttpOnly; SameSite=Strict; Secure` session cookies (also derives the AES-256-GCM key for Redis secrets). Fails closed with `503` if missing on Vercel. |
| `CRON_SECRET` | Random 32+ char bearer token required by `GET /api/cron/notify`. Fails closed with `503` if missing. |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis REST URL for persistent storage on serverless functions. |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST token. |
| `APP_ORIGIN` *(optional)* | Your canonical `https://<project>.vercel.app` URL (used for Discord alert links and Origin matching). |
| `SPECTRUM_ENCRYPTION_KEY` *(optional)* | Separate key for AES-256-GCM encryption in Redis (defaults to `APP_ACCESS_SECRET`). |

**Cron note**: `vercel.json` configures a daily cron (`0 8 * * *`) compatible with Vercel Hobby. For alerts every 5–15 minutes during class hours, upgrade to Vercel Pro or call `GET https://<your-domain>/api/cron/notify` with `Authorization: Bearer <CRON_SECRET>` from an external scheduler.

See [Vercel Deployment Security Audit](./docs/security_audit_vercel.md) for verified controls and remaining risks.

## Discord Alerts

In the dashboard's **Discord alerts** panel, paste a webhook URL (`https://discord.com/api/webhooks/<id>/<token>`), click **Save webhook**, and click **Test**. Alerts notify you when an attendance session opens (including whether a password is required) or when `MoodleSession` expires. Alerts never submit attendance automatically.

## Local Storage & Security

- Locally, data is stored in `./data/` (gitignored). Never commit `./data/` or `*.session.json`.
- Set `SPECTRUM_DATA_DIR` to move local JSON files outside the repo.
- Selectors in `src/server/parser.ts` are provisional Moodle 4.x `mod_attendance` selectors until verified against a live SPeCTRUM capture.

## Checks

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```
