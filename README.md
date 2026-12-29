# SPeCTRUM Attendance

Personal React + Node.js dashboard for Universiti Malaya SPeCTRUM (`spectrum.um.edu.my`) covering:

- **Attendance & Auto-Attendance:** Check open sessions, mark attendance manually (including lecturer password sessions), or enable opt-in **Auto-attendance** to mark **Present** on open passwordless sessions automatically.
- **Moodle Mobile Token Auto-Refresh:** Automatically upgrades a connected `MoodleSession` to a Moodle Mobile token (when permitted) so expired cookies self-heal before sending expiry alerts.
- **Weekly Timetable:** Extracts recurring schedules straight from SPeCTRUM Attendance modules (plus manual slot editing and a **Mon–Fri** default view with a **Show Sat–Sun** toggle).
- **Course Updates:** Crawls course pages, linked section pages, folders, and English/Malay announcement forums/sections for new lecture files and notices (with baseline-first scanning and **Rescan all**).
- **OCC-Filtered Homework:** Syncs upcoming assignments and quizzes while filtering out other-OCC items using your detected Moodle Groups, tracked courses, and timetable.
- **Sign-In Options:** Built-in **Steel.dev** remote browser modal (works on desktop and mobile with Microsoft 365 + MFA) or the companion Chrome/Edge extension in `./extension/`.

## Prerequisites

- **Node.js 22+ LTS** (`node -v`) — uses built-in global `WebSocket` for Steel.dev CDP calls.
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

## Sign-In & Companion Extension

1. **Built-in remote browser (recommended for Vercel/mobile):** Set `STEEL_API_KEY` on Vercel. Clicking **Sign in to SPeCTRUM** opens an in-page browser modal where you complete Microsoft 365 + MFA; once signed in, the app saves your session, upgrades to a Moodle Mobile token if allowed, and closes the modal automatically.
2. **Chrome/Edge extension (`./extension/`):** Load `./extension` as an unpacked extension in `chrome://extensions` or `edge://extensions` (Developer mode), enter your dashboard URL and `APP_ACCESS_SECRET`, and sign in to SPeCTRUM normally — the extension syncs `MoodleSession` automatically.

*(The manual `MoodleSession` cookie paste form has been removed from the dashboard UI; `PUT /api/session` remains enabled for extension and remote-login sync.)*

## Deploying to Vercel

Configure these **Environment Variables** in Vercel Project Settings:

| Variable | Required | Purpose |
| :--- | :--- | :--- |
| `APP_ACCESS_SECRET` | Yes | Random 32+ char secret to unlock the dashboard, sign `HttpOnly; SameSite=Strict; Secure` cookies, and authenticate extension sync. Fails closed with `503` if missing on Vercel. |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Yes* | Upstash Redis REST credentials for persistent storage on serverless functions. *(`KV_REST_API_URL` and `KV_REST_API_TOKEN` from Vercel's Upstash Storage integration work automatically.)* |
| `STEEL_API_KEY` | Optional | Enables the built-in Steel.dev remote browser sign-in modal inside the dashboard. |
| `APP_ORIGIN` | Optional | Canonical `https://<project>.vercel.app` URL. Adds clickable dashboard links inside Discord embeds and allows matching Origin headers for custom domains. |
| `SPECTRUM_ENCRYPTION_KEY` | Optional | Separate AES-256-GCM encryption key for Redis secrets (defaults to `APP_ACCESS_SECRET`, so rotating `APP_ACCESS_SECRET` won't wipe saved cookies/webhooks if this is set). |
| `CRON_SECRET` | Optional | Random 32+ char bearer token for external schedulers calling `GET /api/cron/notify`. **Not needed** for the built-in Vercel Schedule. |

## Scheduled Checks

`vercel.json` configures a private **Vercel Schedule** (`attendance-refresh`) targeting `api/schedules/attendance-refresh.ts`:

- **Cadence:** `0 7-19 * * *` in `Asia/Kuala_Lumpur` (hourly from 7:00 AM through 7:00 PM MYT; Hobby plan applies up to ~15 min jitter).
- **What it runs:** Checks open attendance (auto-marking **Present** on passwordless sessions if Auto-attendance is enabled), refreshes expired cookies via mobile token when available, and scans courses for new files and announcements.
- **Faster checks (optional):** To catch short 10–15 minute attendance windows, set `CRON_SECRET` and call `GET https://<your-domain>/api/cron/notify` with `Authorization: Bearer <CRON_SECRET>` every 5–10 minutes from an external scheduler.

See [Vercel Deployment Security Audit](./docs/security_audit_vercel.md) for security controls and operational risks.

## Discord Alerts

In the dashboard's **Discord alerts** panel, paste a webhook URL (`https://discord.com/api/webhooks/<id>/<token>`), click **Save webhook**, and click **Test**.

- **Blue embed (`#1D3B6E`):** Open or password-protected attendance sessions requiring manual action (and failed auto-attend attempts).
- **Green embed (`#15803D`):** Auto-recorded attendance confirmations.
- **Green embed (`#57F287`):** New SPeCTRUM lecture files / folder uploads.
- **Blurple embed (`#5865F2`):** New SPeCTRUM forum or embedded (EN/MY) announcements.
- **Plain reminder:** Missing or expired `MoodleSession` (rate-limited to once every 6 hours).
- Webhook requests are spaced by 1 second and automatically retry HTTP `429` responses using `Retry-After`.

## Local Storage & Security

- Locally, data is stored in `./data/` (gitignored). Never commit `./data/`, `.env.local`, or `*.session.json`.
- Set `SPECTRUM_DATA_DIR` to move local JSON files outside the repo.
- Selectors in `src/server/parser.ts` are provisional Moodle 4.x selectors until verified against a live SPeCTRUM capture.

## Checks

```powershell
npm.cmd run typecheck
npm.cmd build
npm.cmd test
```
