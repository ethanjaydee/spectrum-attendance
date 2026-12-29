# SPeCTRUM Personal Attendance Tool

*   **Author:** ethanjaydee
*   **Status:** Draft
*   **Date:** 2026-12-29

--------------------------------------------------------------------------------

## Overview

This document defines the tech stack and design for a single-user, local-only web tool used to check and submit attendance on Universiti Malaya's SPeCTRUM (`spectrum.um.edu.my`) Moodle portal. The tool pairs a React frontend (`Vite` + `TypeScript`) with a minimal local Node.js HTTP proxy (`fetch` + `cheerio`) running on `localhost`, authenticated via a manually supplied `MoodleSession` cookie. It is built strictly for personal desktop use and will not be deployed or shared publicly.

## The Problem

Marking attendance on SPeCTRUM requires repeated manual navigation across the Moodle portal: opening SPeCTRUM, finding the current course, locating its Attendance activity, checking whether a submission window is open, and stepping through Moodle's submission form. Repeating this across multiple classes every week creates friction.

A browser-only React website cannot submit attendance directly to `spectrum.um.edu.my`. Browsers enforce the Same-Origin Policy, blocking cross-origin reads and credentialed POST requests to Moodle HTML pages, and SPeCTRUM's `MoodleSession` cookie is `HttpOnly` so client-side JavaScript cannot access it.

To work within browser security boundaries without automating Microsoft 365 login, this design runs a local React UI backed by a minimal Node.js HTTP proxy on `localhost`. The proxy sends requests to SPeCTRUM with a `MoodleSession` cookie supplied by the user, parses Moodle's `mod_attendance` HTML pages, shows open attendance sessions in one view, and submits one-click or password-protected attendance forms.

Trade-off acknowledged up front: because `MoodleSession` expires after inactivity, this tool only saves effort if checking all courses and submitting from one dashboard takes less time than copying a fresh cookie from browser DevTools when a session expires.

## Goals

*   Show open attendance sessions across the user's configured SPeCTRUM courses in one local React dashboard.
*   Support one-click self-marking (selecting a Moodle status such as Present and submitting) and lecturer-provided session password entry.
*   Detect an expired or invalid `MoodleSession` cookie on every request and prompt the user to replace it rather than failing silently.
*   Verify every submission against SPeCTRUM's returned HTML so the UI reports confirmed attendance or the exact Moodle rejection reason (wrong password, closed session, expired cookie).
*   Keep the stack to a single runtime and language (Node.js + TypeScript) running strictly on `localhost`, with no external hosting or third-party data transfer.

## Non-Goals

*   Public deployment, multi-user support, or sharing the application with other students.
*   Automating Universiti Malaya Microsoft 365 (`@siswa365.um.edu.my`) login, storing university passwords, handling MFA, or running headless browser automation.
*   QR code scanning, mobile browser access over LAN or tunnels, or local HTTPS setup for phone camera access.
*   Bypassing university attendance controls such as campus-Wi-Fi IP/subnet checks, closed attendance windows, or rotating QR-only sessions.
*   Unattended or scheduled background attendance marking without explicit user action.

## Open Questions

*   **Live SPeCTRUM HTML markup and form fields**: Exact DOM selectors and POST fields on `spectrum.um.edu.my` (course attendance links, open "Submit attendance" link, status radio button IDs, `studentpassword`, `sesskey`, hidden Moodle `_qf__*` form inputs, and confirmation/error banners) have not been captured from a live authenticated session yet.
*   **SPeCTRUM `MoodleSession` expiration lifetime**: The actual idle and absolute timeout duration of `MoodleSession` on UM's SPeCTRUM instance is unverified and determines how often manual cookie replacement is needed.
*   **Campus IP/subnet enforcement**: Whether any of the user's courses restrict submission to campus network ranges; the local proxy sends traffic from the host machine's current network.

## Critical User Journeys (CUJs)

### CUJ 1: Supply Session Cookie and View Open Attendance Sessions

*   **Given**: The local React frontend and Node.js proxy are running on `localhost`, the user is signed into `spectrum.um.edu.my` in their desktop browser, and the target courses are configured or discoverable.
*   **When**: The user pastes their current `MoodleSession` cookie into the React UI and requests a session check.
*   **Then**: The local proxy fetches the SPeCTRUM attendance pages using that cookie, verifies that SPeCTRUM returned authenticated pages rather than a login redirect, and the React UI displays each course with its currently open attendance session(s) or a "no open session" state.

### CUJ 2: Submit One-Click Self-Marked Attendance

*   **Given**: A valid `MoodleSession` cookie is active and a course shows an open attendance session that does not require a password.
*   **When**: The user selects their attendance status (such as Present) and clicks Submit in the React UI.
*   **Then**: The local proxy fetches the live submission form to extract the current `sesskey` and hidden Moodle fields, posts the selected status to SPeCTRUM, parses the confirmation page, and the React UI displays confirmed submission (or Moodle's exact error message if submission fails).

### CUJ 3: Submit Password-Protected Attendance

*   **Given**: A valid `MoodleSession` cookie is active and an open attendance session requires a lecturer-provided password.
*   **When**: The React UI displays a password input for that session, the user types the lecturer's password, and clicks Submit.
*   **Then**: The local proxy posts the status, `studentpassword`, `sesskey`, and hidden Moodle fields to SPeCTRUM; on success the UI marks the session recorded, and on failure (such as an incorrect password) the UI keeps the session card open and displays SPeCTRUM's error message for immediate retry.

### CUJ 4: Recover From an Expired `MoodleSession` Cookie

*   **Given**: A previously supplied `MoodleSession` cookie has expired on SPeCTRUM.
*   **When**: The user refreshes attendance sessions or attempts to submit attendance.
*   **Then**: The local proxy detects the login redirect or missing authenticated Moodle markers, aborts the operation without reporting success, and the React UI prompts the user to paste a fresh `MoodleSession` cookie and retry.

## Technical Plan (Architecture)

### Tech Stack

| Layer | Choice | Purpose & Rationale |
| :--- | :--- | :--- |
| Runtime & Language | Node.js (20+ LTS), TypeScript | Single runtime and shared API types between frontend and proxy; avoids maintaining a second language toolchain. |
| Frontend UI | React, Vite, CSS Modules | Lightweight single-page dashboard on `localhost` with zero CSS/UI framework overhead; Vite proxies `/api` requests during development. |
| Local HTTP Proxy | Node.js built-in `node:http` | Serves 8 local `/api/*` endpoints and static `dist/client/` assets with zero web framework dependency. |
| Upstream HTTP Client | Node.js built-in `fetch` | Sends cookie-authenticated requests to `https://spectrum.um.edu.my` with `redirect: "manual"` to catch login redirects immediately. |
| HTML Parsing | `cheerio` | Parses Moodle `mod_attendance` tables, submission forms, and course pages via CSS selectors in pure functions testable against saved HTML fixtures. |
| Local Storage | Built-in `node:fs/promises` + gitignored JSON files | Stores synced/manual courses (`data/courses.json`) and session cookie (`data/session.json`) via atomic temp-file rename; no database engine required for a single user. |
| Dev & Test Tooling | `tsx`, `Vitest`, `tsc` | Runs the TypeScript server locally, type-checks both client and server, and tests HTML parsers and security guards against static fixtures without hitting live SPeCTRUM. |

### System Architecture & Data Flow

```text
+-------------------------------------------------------------------------+
| Desktop Browser (http://127.0.0.1:5173 in dev / :3001 when built)       |
|  React Dashboard (Vite + TypeScript)                                    |
|  - SessionBar (paste/clear MoodleSession, show valid/expired status)    |
|  - CourseSyncPanel (trigger Sync, manual add/edit/delete fallback)      |
|  - AttendanceList (open sessions, status radio picker, password input)  |
+------------------------------------+------------------------------------+
                                     | HTTP JSON (/api/*), same-origin / Vite proxy
                                     v
+-------------------------------------------------------------------------+
| Local Node.js Proxy (bound strictly to 127.0.0.1:3001)                  |
|  - server.ts         : Origin/Host guard, API router, static dist/      |
|  - store.ts          : Atomic JSON I/O (data/courses.json, session.json)|
|  - spectrumClient.ts : fetch + Cookie header + redirect/SSRF guards     |
|  - parser.ts         : Pure cheerio HTML parsers (no network I/O)       |
+---------------------+-------------------------------+-------------------+
                      |                               |
          Read/Write  |                               | HTTPS (Cookie: MoodleSession=...)
          (gitignored)|                               | redirect: "manual", max 3 concurrent
                      v                               v
       +-----------------------------+   +--------------------------------+
       | Local Disk (data/)          |   | https://spectrum.um.edu.my     |
       | - data/courses.json         |   | - /my/ or /lib/ajax/service.php|
       | - data/session.json         |   | - /course/view.php             |
       +-----------------------------+   | - /mod/attendance/view.php     |
                                         | - /mod/attendance/attendance.php|
                                         +--------------------------------+
```

### Component Boundaries

1.  **Frontend (`src/client/`)**:
    *   Renders session status, course management controls, and open attendance cards.
    *   Never stores `MoodleSession` in `localStorage` or `sessionStorage`; clears the cookie input field immediately after submitting it to `PUT /api/session`.
    *   Calls relative `/api/*` paths only. In development, `vite.config.ts` forwards `/api` to `http://127.0.0.1:3001`. After `npm run build`, the Node server serves `dist/client/` and `/api/*` together on `http://127.0.0.1:3001`.
2.  **Proxy HTTP Entrypoint (`src/server/server.ts`)**:
    *   Binds exclusively to `127.0.0.1` (never `0.0.0.0`) so campus Wi-Fi peers cannot reach it.
    *   Enforces an allowlist on incoming `Host` and `Origin` headers (`127.0.0.1` / `localhost` ports only) to block cross-site requests from other open browser tabs.
    *   Enforces a request body size limit (e.g., 64 KB) and strict JSON schema checks on every mutating route.
3.  **Local Store (`src/server/store.ts`)**:
    *   Reads and writes `data/courses.json` and `data/session.json` inside a gitignored directory (default `./data`, overridable via `SPECTRUM_DATA_DIR` so the user can place files outside the repository if desired).
    *   Writes atomically (write to `<file>.tmp`, then rename) so interrupted writes cannot corrupt saved courses.
    *   Never logs raw `MoodleSession` values and never exposes the raw cookie string in any API response.
4.  **SPeCTRUM HTTP Client (`src/server/spectrumClient.ts`)**:
    *   Enforces an upstream URL allowlist: only `https://spectrum.um.edu.my` paths under `/my/`, `/course/`, `/lib/ajax/service.php`, and `/mod/attendance/` are allowed (prevents SSRF via edited JSON or crafted form URLs).
    *   Uses `redirect: "manual"` and a 10-second per-request timeout. Any `302`/`303` to `login/index.php`, `login.microsoftonline.com`, or HTML missing authenticated Moodle markers returns a typed `SESSION_EXPIRED` error immediately.
    *   Caps upstream parallelism to 3 concurrent requests per refresh or sync to avoid overloading SPeCTRUM.
5.  **Pure HTML Parser (`src/server/parser.ts`)**:
    *   Stateless `cheerio` functions isolated from network calls:
        *   `extractSesskey(html)` — extracts Moodle's session key and authenticated user indicator.
        *   `parseEnrolledCourses(htmlOrJson)` — extracts course IDs, names, and URLs from dashboard HTML or Moodle's enrolled-courses AJAX response.
        *   `parseCourseAttendanceLinks(html)` — locates every `/mod/attendance/view.php` link on a course page.
        *   `parseAttendanceTable(html)` — finds rows containing an open `"Submit attendance"` link (`attendance.php`).
        *   `parseSubmissionForm(html)` — extracts `sesskey`, radio `status` options (`id` + label), hidden Moodle `_qf__*` and `sessid` fields, and whether `studentpassword` is required.
        *   `parseSubmissionResult(html)` — inspects Moodle's post-submission page for confirmed status text vs. validation error banners.

### Local API Contract

All responses return JSON (`{ ok: true, data }` or `{ ok: false, error: { code, message, detail? } }`). Standardized error codes: `SESSION_MISSING`, `SESSION_EXPIRED`, `VALIDATION_ERROR`, `PARSE_ERROR`, `SUBMIT_REJECTED`, `UPSTREAM_ERROR`.

| Endpoint | Request Body | Behavior & Response |
| :--- | :--- | :--- |
| `GET /api/session` | None | Checks whether `data/session.json` exists and optionally validates it against SPeCTRUM. Returns `{ configured, valid, checkedAt }` (never returns the cookie string). |
| `PUT /api/session` | `{ moodleSession: string }` | Validates non-empty cookie token (no whitespace/newlines), tests it against SPeCTRUM, saves to `data/session.json` only if valid, and returns `{ configured: true, valid: true, checkedAt }`. |
| `DELETE /api/session` | None | Deletes `data/session.json` and clears in-memory state. |
| `GET /api/courses` | None | Returns saved entries from `data/courses.json`. |
| `POST /api/courses/sync` | None | Runs on-demand discovery: fetches enrolled courses from SPeCTRUM, scans each course page for `mod/attendance/view.php` links, merges discovered items into `data/courses.json` without deleting `source: "manual"` entries, and returns `{ courses, warnings }`. |
| `PUT /api/courses` | `{ courses: CourseEntry[] }` | Manual fallback: validates each `attendanceUrl` against the `https://spectrum.um.edu.my/mod/attendance/view.php` allowlist and saves to `data/courses.json`. |
| `GET /api/attendance` | None | Fetches each saved `attendanceUrl` (max 3 concurrent), finds open `"Submit attendance"` links, loads each open submission form to extract status options and `requiresPassword`, and returns per-course open sessions plus any per-course warnings. |
| `POST /api/attendance/submit` | `{ submitUrl, statusId, password? }` | Validates `submitUrl` host/path, performs a fresh GET to capture current `sesskey` and hidden form inputs, POSTs `application/x-www-form-urlencoded` to SPeCTRUM, follows at most one SPeCTRUM-origin redirect, verifies confirmation HTML via `parseSubmissionResult`, and returns `{ submitted: true, recordedStatus }` or `SUBMIT_REJECTED` with Moodle's error text. |

### Local Storage Schemas

**`data/courses.json`** (gitignored):

```json
{
  "version": 1,
  "courses": [
    {
      "id": "mod-123456",
      "courseName": "WIA2005 Algorithm Design and Analysis",
      "courseUrl": "https://spectrum.um.edu.my/course/view.php?id=9876",
      "attendanceUrl": "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
      "source": "synced",
      "lastSyncedAt": "2026-12-29T05:00:00Z"
    }
  ]
}
```

**`data/session.json`** (gitignored):

```json
{
  "version": 1,
  "moodleSession": "<redacted-session-token>",
  "updatedAt": "2026-12-29T05:00:00Z"
}
```

### Key Failure Handling & Verification Flow

*   **Fresh GET Before POST**: `POST /api/attendance/submit` always fetches the live `attendance.php` form immediately before posting so `sesskey` and hidden `_qf__*` fields are never stale, and confirms the requested `statusId` matches a real option on the form.
*   **Never Infer Success From HTTP Status Alone**: Moodle often responds with HTTP `200` on validation failure (such as an incorrect session password) or `303` to a login page on session expiry. The proxy reports success only when `parseSubmissionResult` matches confirmed submission output and finds no Moodle error alerts.
*   **Sync Degrades to Manual Config**: If Moodle changes dashboard AJAX or course-page HTML and `POST /api/courses/sync` fails with `PARSE_ERROR`, previously saved entries in `data/courses.json` remain untouched and the user can manage `attendanceUrl` entries directly via `PUT /api/courses`.
*   **Pre-Implementation Selector Verification Spike**: Because live SPeCTRUM HTML has not been inspected yet, implementation begins by saving anonymized HTML captures of `/my/`, one course page, one `mod/attendance/view.php` page, and one open `attendance.php` form into local test fixtures to lock every `cheerio` selector before building the UI.

## Alternatives Considered

### Alternative A: Browser Extension or Userscript on `spectrum.um.edu.my`

*   **Pros**: Runs directly on the `spectrum.um.edu.my` origin, reuses the browser's live `MoodleSession` cookie and `sesskey` with zero CORS issues, and requires no separate backend process or disk cookie storage.
*   **Cons**: Constrained by extension packaging/permissions and tied to desktop or extension-capable browser environments rather than running as a standalone React web application.
*   **Reason for Rejection**: Rejected by author: selected a standalone React frontend paired with a local companion proxy instead of an in-page browser extension.

### Alternative B: Static React Quick-Launcher Dashboard (No Automated Submission)

*   **Pros**: Zero backend server, zero CORS or cookie-expiry issues, works on both phone and desktop browsers, and avoids parsing Moodle HTML forms.
*   **Cons**: Only shortens navigation by opening SPeCTRUM tabs; the user still completes the final attendance form inside SPeCTRUM's native UI.
*   **Reason for Rejection**: Rejected by author: preferred submitting attendance directly from the local React dashboard via a companion proxy rather than handing off to SPeCTRUM tabs.

### Alternative C: Local Browser Automation (Playwright + Persistent Browser Profile)

*   **Pros**: Handles UM Microsoft 365 SSO, MFA, JavaScript rendering, and session renewal inside a real browser profile without manual `MoodleSession` copying.
*   **Cons**: Bundles a full browser binary, consumes significantly more RAM/CPU, runs slower per check, and risks Microsoft 365 automated-browser detection.
*   **Reason for Rejection**: Rejected by author: preferred a lightweight direct HTTP proxy with a manually supplied `MoodleSession` cookie over running local browser automation.

### Alternative D: Moodle Mobile Web Service Token (`webservice/rest/server.php`)

*   **Pros**: Uses structured JSON endpoints and longer-lived tokens than browser session cookies.
*   **Cons**: Stock Moodle Web Services do not guarantee student self-marking endpoints for the third-party `mod_attendance` plugin on UM's server, risking a forced fallback to HTML form submission anyway.
*   **Reason for Rejection**: Rejected by author: selected direct HTTP proxying over relying on unverified Moodle mobile web service coverage for `mod_attendance`.

### Alternative E: Next.js App Router (Local Full-Stack React + Route Handlers)

*   **Pros**: Single process and single port in development without configuring a Vite proxy or writing a separate `node:http` server entrypoint.
*   **Cons**: Adds SSR, framework caching semantics, and larger dependency/upgrade overhead that a local single-user utility does not need.
*   **Reason for Rejection**: Rejected by author: chose `Vite + React (TypeScript)` with a minimal local Node.js proxy to avoid unnecessary full-stack framework complexity.

### Alternative F: Split Stack — Vite + React + Python Backend (FastAPI + `httpx` + `BeautifulSoup`)

*   **Pros**: Python's `httpx` and `BeautifulSoup` simplify interactive HTML inspection and scraping experiments.
*   **Cons**: Requires maintaining two runtimes (Node.js and Python), two package ecosystems, and starting two independent processes locally on Windows.
*   **Reason for Rejection**: Rejected by author: chose a single-runtime Node.js + TypeScript stack (`fetch` + `cheerio`) to keep setup and shared types unified.

### Alternative G: Manual-Only Course List or Full Automatic Discovery on Every Refresh

*   **Pros**: Manual-only avoids scraping dashboard/course HTML completely; full auto-discovery removes all manual course upkeep across semesters.
*   **Cons**: Manual-only misses newly added Attendance activities mid-semester and requires copying every URL by hand; full auto-discovery multiplies HTTP requests and parser fragility on every attendance refresh.
*   **Reason for Rejection**: Rejected by author: chose hybrid on-demand sync saved locally (with manual add/edit/delete fallback) so daily refreshes hit saved attendance URLs directly while still automating semester setup.

### Alternative H: In-Memory-Only Cookie or Browser `localStorage` Persistence

*   **Pros**: In-memory cookie storage avoids writing `MoodleSession` to disk; browser `localStorage` removes all server-side file I/O.
*   **Cons**: In-memory storage forces re-pasting a still-valid cookie after every server restart; `localStorage` exposes `MoodleSession` to same-origin scripts/extensions and ties saved courses to a single browser profile and port.
*   **Reason for Rejection**: Rejected by author: chose gitignored local JSON files (`data/courses.json` and `data/session.json`) so both courses and active sessions survive local server restarts while staying outside browser storage.

--------------------------------------------------------------------------------

## Non-Functional Requirements

### Security & Privacy

*   **Plaintext Session Cookie Exposure**: `data/session.json` stores a live `MoodleSession` token that grants full access to the user's SPeCTRUM account. Mitigation: add `data/` and `*.session.json` to `.gitignore` before creating any data files, support `SPECTRUM_DATA_DIR` to place files outside the repository, never log or echo the raw cookie string in API responses or error messages, and provide `DELETE /api/session` for one-click wiping.
*   **Local Network & Cross-Tab Isolation**: The Node.js server binds strictly to `127.0.0.1` (never `0.0.0.0`) so devices on campus Wi-Fi cannot connect, and rejects requests whose `Host` or `Origin` header is outside `localhost` / `127.0.0.1` to prevent cross-site requests from other open browser tabs.
*   **Upstream SSRF Prevention**: Every upstream `fetch` validates that the target URL uses `https:` on host `spectrum.um.edu.my` and matches an allowlisted path prefix (`/my/`, `/course/`, `/lib/ajax/service.php`, `/mod/attendance/`), blocking tampered `courses.json` or request payloads from sending the cookie to other hosts.
*   **Zero External Telemetry or Hosting**: No analytics, remote storage, or public deployment. All network traffic goes solely between `127.0.0.1` and `https://spectrum.um.edu.my`.

### Performance & Latency

*   **Bounded Upstream Concurrency**: Sync and attendance checks cap concurrent requests to 3 with a 10-second per-request timeout so checking 4–8 courses completes within a few seconds without triggering rate limits or overloading SPeCTRUM.
*   **Single-Command Local Runtime**: Built mode serves both static React assets (`dist/client/`) and `/api/*` from one `node` process on `http://127.0.0.1:3001`.

### Future Improvements

*   **OS Credential Storage for `MoodleSession`**: Replace plaintext `data/session.json` with Windows Credential Manager storage if keeping a plaintext cookie file on disk becomes unacceptable.
*   **Playwright Auth Bridge**: Swap the manual `MoodleSession` input for a persistent local Playwright browser profile if SPeCTRUM's idle timeout forces daily cookie copying.
*   **QR URL Paste Support**: Add a URL paste field for scanned SPeCTRUM QR attendance links if a future course requires QR-only submission.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Prerequisite Spike: Live SPeCTRUM Fixture Capture

Before implementing selectors in `./src/server/parser.ts`, capture one set of anonymized responses from a live logged-in `spectrum.um.edu.my` browser session (stripping personal identifiers, student IDs, emails, and session cookies) and save them under `./tests/fixtures/`:

1.  Dashboard response (`/my/` HTML and, if courses load via AJAX, the `lib/ajax/service.php` JSON response).
2.  One enrolled course page (`/course/view.php`) containing an Attendance activity link.
3.  One attendance overview page (`/mod/attendance/view.php`) with an active `"Submit attendance"` link.
4.  One open submission form (`/mod/attendance/attendance.php`) showing status radio options, hidden `_qf__*` inputs, `sesskey`, and (where applicable) `studentpassword`.
5.  One post-submission confirmation page and one invalid-password rejection page.

All selector constants in `./src/server/parser.ts` must be finalized against these captured fixtures before writing client UI code.

### Target Files to Create/Modify

#### 1. `./.gitignore` (Create)

*   **Type / Scope**: Repository Configuration
*   **Proposed Changes**: Ignore `node_modules/`, `dist/`, `data/`, `*.session.json`, `.env*`, and `tests/fixtures/live-*.html`. Prevents accidental commits of plaintext `MoodleSession` tokens, personal course lists, build artifacts, or un-anonymized HTML captures.

#### 2. `./package.json` (Create)

*   **Type / Scope**: Package Manifest & Scripts (ESM: `"type": "module"`)
*   **Proposed Changes**:
    *   Runtime `dependencies`: `react`, `react-dom`, `cheerio`.
    *   `devDependencies`: `typescript`, `vite`, `@vitejs/plugin-react`, `tsx`, `vitest`, `@types/react`, `@types/react-dom`, `@types/node`.
    *   `scripts`:
        *   `dev:server`: `tsx watch src/server/server.ts`
        *   `dev:client`: `vite`
        *   `build`: `vite build && tsc -p tsconfig.server.json`
        *   `start`: `node dist/server/server/server.js`
        *   `typecheck`: `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`
        *   `test`: `vitest run`
    *   Keeps dependencies minimal and avoids adding a cross-platform process runner for local development.

#### 3. `./tsconfig.json` (Create)

*   **Type / Scope**: TypeScript Base & Client Configuration
*   **Proposed Changes**: Enable `strict: true`, `noUncheckedIndexedAccess: true`, `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "bundler"`, `jsx: "react-jsx"`, `noEmit: true`, covering `src/client/**/*`, `src/shared/**/*`, and `vite.config.ts`. Ensures strict type safety for the React frontend and shared contracts.

#### 4. `./tsconfig.server.json` (Create)

*   **Type / Scope**: TypeScript Server Build Configuration
*   **Proposed Changes**: Extend `./tsconfig.json`, override `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `rootDir: "src"`, `outDir: "dist/server"`, `noEmit: false`, and include `src/server/**/*` and `src/shared/**/*`. Emits runnable Node.js ESM output at `dist/server/server/server.js` (relative imports inside `src/server/` and `src/shared/` use `.js` extensions per `NodeNext`).

#### 5. `./vite.config.ts` (Create)

*   **Type / Scope**: Frontend Bundler & Dev Proxy Configuration
*   **Proposed Changes**: Register `@vitejs/plugin-react`, set `build.outDir` to `dist/client`, bind dev server strictly to `host: "127.0.0.1"` on `port: 5173`, and proxy `/api` to `http://127.0.0.1:3001`. Keeps frontend requests same-origin during development.

#### 6. `./vitest.config.ts` (Create)

*   **Type / Scope**: Test Runner Configuration
*   **Proposed Changes**: Configure Vitest with `environment: "node"` and test glob `tests/**/*.test.ts` so parser and server tests execute against static fixtures without a browser.

#### 7. `./index.html` (Create)

*   **Type / Scope**: HTML Entrypoint
*   **Proposed Changes**: Minimal HTML document with title `SPeCTRUM Attendance`, root mount `<div id="root"></div>`, and `<script type="module" src="/src/client/main.tsx"></script>`.

#### 8. `./src/shared/types.ts` (Create)

*   **Type / Scope**: Shared TypeScript Contract
*   **Proposed Changes**: Define shared API types imported by both client and server:
    *   `ApiErrorCode`: `"SESSION_MISSING" | "SESSION_EXPIRED" | "VALIDATION_ERROR" | "PARSE_ERROR" | "SUBMIT_REJECTED" | "UPSTREAM_ERROR"`.
    *   `ApiResponse<T>`: discriminated union `{ ok: true; data: T } | { ok: false; error: { code: ApiErrorCode; message: string; detail?: string } }`.
    *   `SessionStatus`: `{ configured: boolean; valid: boolean; checkedAt: string | null }`.
    *   `CourseEntry`: `{ id: string; courseName: string; courseUrl?: string; attendanceUrl: string; source: "synced" | "manual"; lastSyncedAt?: string }`.
    *   `AttendanceStatusOption`: `{ id: string; label: string }`.
    *   `OpenSession`: `{ sessionId: string; submitUrl: string; description: string; dateLabel: string; statusOptions: AttendanceStatusOption[]; requiresPassword: boolean }`.
    *   `CourseAttendanceResult`: `{ course: CourseEntry; openSessions: OpenSession[]; warning?: string; checkedAt: string }`.
    *   `SubmitAttendanceRequest`: `{ submitUrl: string; statusId: string; password?: string }`.
    *   `SubmitAttendanceResponse`: `{ submitted: true; recordedStatus: string }`.
    *   `SyncCoursesResponse`: `{ courses: CourseEntry[]; warnings: string[] }`.

#### 9. `./src/server/store.ts` (Create)

*   **Type / Scope**: Local JSON Persistence Module
*   **Proposed Changes**:
    *   `resolveDataDir(overrideDir?)`: uses `overrideDir ?? process.env.SPECTRUM_DATA_DIR ?? path.resolve(process.cwd(), "data")`.
    *   `readSession()` / `writeSession(moodleSession: string)` / `deleteSession()`: reads, atomically writes (`<file>.tmp` then `fs.rename`), and deletes `session.json` (`{ version: 1, moodleSession, updatedAt }`). Never includes the raw cookie token in logs or thrown error messages.
    *   `readCourses()` / `writeCourses(courses: CourseEntry[])`: reads and atomically writes `courses.json` (`{ version: 1, courses }`), defaulting to an empty array when the file does not exist.
    *   Ensures the data directory exists (`fs.mkdir(..., { recursive: true })`) before writing.

#### 10. `./src/server/spectrumClient.ts` (Create)

*   **Type / Scope**: Upstream SPeCTRUM HTTP Client
*   **Proposed Changes**:
    *   `validateSpectrumUrl(rawUrl: string, allowedPrefixes: string[]): URL`: enforces `https:`, exact hostname `spectrum.um.edu.my`, and path prefix allowlist (`/my/`, `/course/`, `/lib/ajax/service.php`, `/mod/attendance/`); throws `VALIDATION_ERROR` otherwise to block SSRF.
    *   `mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]>`: caps upstream parallelism to 3 concurrent requests without adding an external dependency.
    *   `createSpectrumClient(fetchImpl = fetch)`: encapsulates authenticated requests to SPeCTRUM using `Cookie: MoodleSession=<token>`, `redirect: "manual"`, and `AbortSignal.timeout(10_000)`.
    *   Classifies `302`/`303` redirects targeting `login/index.php` or `login.microsoftonline.com` (or responses missing authenticated Moodle markers) as `SESSION_EXPIRED`.
    *   Provides methods: `verifySession(token)`, `fetchDashboard(token)`, `fetchEnrolledCoursesAjax(token, sesskey)`, `fetchCoursePage(token, courseUrl)`, `fetchAttendancePage(token, attendanceUrl)`, `fetchSubmissionForm(token, submitUrl)`, and `postSubmissionForm(token, formActionUrl, formFields)` (following at most one verified SPeCTRUM-origin redirect after POST).

#### 11. `./src/server/parser.ts` (Create)

*   **Type / Scope**: Pure HTML/JSON Parser Module (`cheerio`)
*   **Proposed Changes**: Pure functions with zero network calls, locked to the captured SPeCTRUM fixtures:
    *   `extractSesskey(html: string): { sesskey: string; authenticated: boolean }`: locates Moodle's `sesskey` and authenticated markers; returns `authenticated: false` on login markup.
    *   `parseEnrolledCourses(htmlOrAjaxJson: string): Array<{ courseName: string; courseUrl: string }>`: extracts enrolled course URLs from dashboard HTML or Moodle's enrolled-courses AJAX JSON payload.
    *   `parseCourseAttendanceLinks(courseHtml: string, courseMeta: { courseName: string; courseUrl: string }): CourseEntry[]`: finds every `/mod/attendance/view.php` activity link on a course page and derives stable IDs (`mod-<cmid>`).
    *   `parseAttendanceTable(attendanceHtml: string, baseUrl: string): Array<{ sessionId: string; submitUrl: string; description: string; dateLabel: string }>`: finds rows containing an active `"Submit attendance"` link (`attendance.php`) and resolves absolute `https://spectrum.um.edu.my/...` URLs.
    *   `parseSubmissionForm(formHtml: string, submitUrl: string): { actionUrl: string; hiddenFields: Record<string, string>; statusOptions: AttendanceStatusOption[]; requiresPassword: boolean }`: extracts live `sesskey`, `sessid`, `_qf__*` hidden inputs, radio `status` options, and detects `input[name="studentpassword"]`. Throws typed `PARSE_ERROR` when expected form markers are missing.
    *   `parseSubmissionResult(resultHtml: string): { submitted: boolean; recordedStatus?: string; errorMessage?: string }`: checks for Moodle alert/error banners first, then verifies confirmation/recorded status text so HTTP 200 validation errors are never reported as success.

#### 12. `./src/server/server.ts` (Create)

*   **Type / Scope**: Local HTTP Proxy Entrypoint & API Router (`node:http`)
*   **Proposed Changes**:
    *   Exports `createServer({ dataDir?, spectrumClient? })` for direct testability and starts listening on `127.0.0.1` (`process.env.PORT || 3001`) only when executed as the main module.
    *   Enforces `Host` and `Origin` header allowlist (`localhost` / `127.0.0.1` only; rejects other origins with HTTP `403`), enforces a 64 KB JSON body limit, and strips raw cookie tokens from all responses and error logs.
    *   Implements all 8 API routes defined in the Technical Plan:
        *   `GET /api/session` (checks configured state and validates against SPeCTRUM when requested; never returns cookie string).
        *   `PUT /api/session` (validates non-empty token without whitespace/newlines, verifies with `verifySession`, persists only if valid).
        *   `DELETE /api/session` (removes `session.json`).
        *   `GET /api/courses` (returns saved courses).
        *   `POST /api/courses/sync` (runs hybrid discovery with concurrency 3, merges discovered links with `source: "manual"` entries preserved, writes `courses.json`, returns `{ courses, warnings }`).
        *   `PUT /api/courses` (validates each `attendanceUrl` against `https://spectrum.um.edu.my/mod/attendance/view.php`, persists `courses.json`).
        *   `GET /api/attendance` (fetches saved attendance pages with concurrency 3, loads open submission forms to populate `statusOptions` and `requiresPassword`, returns per-course results and warnings).
        *   `POST /api/attendance/submit` (validates `submitUrl`, performs fresh GET for live `sesskey` and hidden fields, confirms `statusId` exists on the form, requires non-empty `password` when `requiresPassword` is true, posts form, verifies confirmation HTML via `parseSubmissionResult`).
    *   In built mode, serves static files from `dist/client/` with path-traversal protection (`path.resolve` prefix check) and `index.html` fallback for non-`/api` GET paths.

#### 13. `./src/client/api.ts` (Create)

*   **Type / Scope**: Frontend API Client
*   **Proposed Changes**: Thin typed `fetch` wrappers for all 8 relative `/api/*` endpoints (`getSession`, `saveSession`, `clearSession`, `getCourses`, `syncCourses`, `saveCourses`, `getAttendance`, `submitAttendance`), parsing `ApiResponse<T>` and returning structured network errors when the local server is unreachable.

#### 14. `./src/client/components/SessionBar.tsx` (Create)

*   **Type / Scope**: React UI Component
*   **Proposed Changes**: Renders session status badge (`Not configured`, `Valid`, `Expired`), a masked input (`type="password"`) for pasting `MoodleSession` with a Save button (clears component input state immediately after `PUT /api/session`), and a Clear Session button (`DELETE /api/session`). Displays inline instructions for locating `MoodleSession` in browser DevTools.

#### 15. `./src/client/components/CourseSyncPanel.tsx` (Create)

*   **Type / Scope**: React UI Component
*   **Proposed Changes**: Renders the saved course list count, a "Sync from SPeCTRUM" button (`POST /api/courses/sync`) showing sync warnings if any course failed to parse, and a collapsible manual editor (`PUT /api/courses`) to add, rename, or remove course attendance URLs when sync breaks or a lecturer adds a new activity.

#### 16. `./src/client/components/AttendanceList.tsx` (Create)

*   **Type / Scope**: React UI Component
*   **Proposed Changes**: Displays each course card and its open attendance session(s) (or `"No open session"` state). For each open session, renders accessible radio buttons for `statusOptions`, a conditional password input when `requiresPassword` is true, a Submit button disabled while in flight, and an inline confirmation or Moodle rejection banner (retaining form state on `SUBMIT_REJECTED` for immediate retry).

#### 17. `./src/client/App.tsx` (Create)

*   **Type / Scope**: Root React Application Component
*   **Proposed Changes**: Coordinates initial load (`GET /api/session`, `GET /api/courses`), Refresh Attendance button (`GET /api/attendance`), global `SESSION_EXPIRED` interception (highlighting `SessionBar` so the user can paste a fresh cookie and retry), and composes `SessionBar`, `CourseSyncPanel`, and `AttendanceList`.

#### 18. `./src/client/main.tsx` and `./src/client/styles.module.css` (Create)

*   **Type / Scope**: React Bootstrap & Scoped Styling
*   **Proposed Changes**: Mounts `<App />` via `createRoot` in `main.tsx` and defines minimal single-column desktop layout, card borders, accessible focus outlines, and status colors (`valid`, `expired`, `error`, `confirmed`) in `styles.module.css` with zero external CSS frameworks.

#### 19. `./tests/fixtures/*` (Create — 7 Static Test Fixtures)

*   **Type / Scope**: Static Anonymized Test Data
*   **Proposed Changes**: Create sanitized fixtures derived from the Prerequisite Spike:
    *   `./tests/fixtures/dashboard.html` (or `enrolled-courses.json` matching UM's Moodle 4.x dashboard response)
    *   `./tests/fixtures/course-page.html`
    *   `./tests/fixtures/attendance-open.html`
    *   `./tests/fixtures/attendance-empty.html`
    *   `./tests/fixtures/submit-form-password.html`
    *   `./tests/fixtures/submit-success.html`
    *   `./tests/fixtures/submit-error-password.html`
    *   Allows full offline unit testing of every parser and failure path without touching live SPeCTRUM.

#### 20. `./tests/parser.test.ts` (Create)

*   **Type / Scope**: Parser Unit Tests (`Vitest`)
*   **Proposed Changes**: Tests every pure function in `./src/server/parser.ts` against `./tests/fixtures/*`: `sesskey` extraction on authenticated vs. login HTML, enrolled course parsing, Attendance activity link discovery, open vs. empty attendance tables, one-click vs. password-required submission forms (hidden `_qf__*` inputs + status radios), confirmed submission vs. HTTP 200 invalid-password rejection, and `PARSE_ERROR` on unexpected markup.

#### 21. `./tests/server.test.ts` (Create)

*   **Type / Scope**: Proxy Security & Route Integration Tests (`Vitest`)
*   **Proposed Changes**: Exercises `createServer` with a temporary `SPECTRUM_DATA_DIR` and stubbed `fetch`:
    *   Rejects non-localhost `Origin` / `Host` headers with HTTP `403`.
    *   Confirms `GET /api/session` and error payloads never contain the raw `MoodleSession` token.
    *   Rejects non-`spectrum.um.edu.my` URLs and disallowed paths on `PUT /api/courses` and `POST /api/attendance/submit` (`VALIDATION_ERROR`).
    *   Confirms `POST /api/courses/sync` preserves `source: "manual"` courses while updating `source: "synced"` entries.
    *   Confirms `POST /api/attendance/submit` executes a fresh GET before POST, surfaces `302`/`303` login redirects as `SESSION_EXPIRED`, and returns `SUBMIT_REJECTED` when SPeCTRUM returns an HTTP 200 password error page.
    *   Verifies atomic store writes and `DELETE /api/session` cleanup.

#### 22. `./README.md` (Create)

*   **Type / Scope**: Local Runbook Documentation
*   **Proposed Changes**: Documents Node.js 20+ prerequisite, how to run the live fixture capture spike, dev workflow (`npm run dev:server` and `npm run dev:client`), single-command daily runtime (`npm run build` then `npm start` on `http://127.0.0.1:3001`), where to copy `MoodleSession` in DevTools, how to set `SPECTRUM_DATA_DIR`, and a reminder never to commit `data/`.

### Verification Plan

*   **Compilation/Build**: Run `npm run typecheck` and `npm run build`; both must exit with code `0` and emit `./dist/client/index.html` and `./dist/server/server/server.js`.
*   **Unit & Route Integration Tests**: Run `npm test` (`vitest run`); all tests in `./tests/parser.test.ts` and `./tests/server.test.ts` must pass offline against static fixtures, covering parser success/failure paths, `Origin`/`Host` blocking, SSRF URL allowlisting, fresh GET-before-POST submission, and zero cookie leakage in responses.
*   **Static Security Check**: Confirm `git status --ignored` lists `data/` as ignored before saving any live `session.json`, and verify `server.ts` listens strictly on `127.0.0.1`.
*   **Manual Live Smoke Test (Post-Spike)**: Start `npm start`, open `http://127.0.0.1:3001`, paste a live `MoodleSession` cookie, run `Sync from SPeCTRUM` (and verify manual fallback edit), refresh open sessions during a real class, and verify both one-click/password submission confirmation and expired-cookie recovery against `spectrum.um.edu.my`.

--------------------------------------------------------------------------------

*Drafted with EGM*
