import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ApiResponse,
  AttendanceCheckResponse,
  AttendanceStatusOption,
  AuthStatus,
  AutoAttendConfig,
  AutoAttendRecord,
  CourseAttendanceResult,
  CourseEntry,
  CourseUpdateItem,
  CourseUpdatesCheckResponse,
  CourseUpdatesResponse,
  DayOfWeek,
  MayaTimetable,
  MayaTimetableSlot,
  NotifyCheckResponse,
  OpenSession,
  RemoteLoginPollResponse,
  RemoteLoginStartResponse,
  RemoteLoginStatus,
  RemoteMayaPollResponse,
  SessionStatus,
  SubmitAttendanceRequest,
  SubmitAttendanceResponse,
  SyncCoursesResponse,
  TasksResponse,
  WebhookStatus
} from "../shared/types.js";
import {
  formatAutoSubmittedEmbed,
  formatCourseUpdatesEmbed,
  formatOpenSessionsEmbed,
  maskWebhookUrl,
  sendDiscordWebhook,
  validateDiscordWebhookUrl
} from "./discord.js";
import {
  AppError,
  dedupeOverlappingSlots,
  extractCourseCode,
  extractOccTokens,
  filterCoursesByOccMap,
  filterTasksByOccMap,
  normalizeOcc,
  parseAttendanceSchedule,
  parseAttendanceTable,
  parseCourseAttendanceLinks,
  parseCourseMaterials,
  parseEmbeddedAnnouncements,
  parseEnrolledCourses,
  parseFolderFiles,
  parseForumDiscussions,
  parseMobileLaunchToken,
  parseSubmissionForm,
  parseSubmissionResult,
  parseUpcomingTasks
} from "./parser.js";
import {
  createSpectrumClient,
  mapWithConcurrency,
  validateSpectrumUrl,
  type SpectrumClient
} from "./spectrumClient.js";
import { createSteelClient, type SteelClient } from "./steel.js";
import { createStore, type Store } from "./store.js";

async function tryRefreshSession(store: Store, spectrum: SpectrumClient): Promise<string | null> {
  const auth = await store.readSessionAuth();
  if (!auth?.mobileToken || !auth.privateToken || typeof auth.userId !== "number") {
    console.warn(
      `[spectrum] auto-refresh unavailable (mobileToken=${Boolean(auth?.mobileToken)} privateToken=${Boolean(auth?.privateToken)} userId=${typeof auth?.userId === "number"})`
    );
    return null;
  }
  const fresh = await spectrum.refreshMoodleSessionFromMobileToken(
    auth.mobileToken,
    auth.privateToken,
    auth.userId
  );
  if (!fresh) return null;
  await store.writeSession(fresh, {
    mobileToken: auth.mobileToken,
    privateToken: auth.privateToken,
    userId: auth.userId
  });
  return fresh;
}

async function withSessionRefresh<T>(
  store: Store,
  spectrum: SpectrumClient,
  fn: (token: string) => Promise<T>
): Promise<T> {
  let token = await store.readSession();
  if (!token) {
    token = await tryRefreshSession(store, spectrum);
  }
  token = requireToken(token);
  try {
    return await fn(token);
  } catch (err) {
    if (err instanceof AppError && err.code === "SESSION_EXPIRED") {
      const refreshed = await tryRefreshSession(store, spectrum);
      if (!refreshed) throw err;
      return fn(refreshed);
    }
    throw err;
  }
}

async function extractTimetableFromCourses(
  spectrum: SpectrumClient,
  token: string,
  courses: CourseEntry[],
  occByCourse: Map<string, Set<string>>
): Promise<MayaTimetableSlot[]> {
  const lists = await mapWithConcurrency(courses, UPSTREAM_CONCURRENCY, async (course) => {
    const code = extractCourseCode(course.courseName);
    const defaultOcc = code ? [...(occByCourse.get(code) ?? [])][0] : undefined;
    try {
      const html = await spectrum.fetchAttendanceAllSessionsPage(token, course.attendanceUrl);
      const parsed = parseAttendanceSchedule(html, course.courseName, defaultOcc);
      return parsed.length > 0 ? parsed : parseAttendanceSchedule("", course.courseName, defaultOcc);
    } catch (err) {
      if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
      return parseAttendanceSchedule("", course.courseName, defaultOcc);
    }
  });
  const seen = new Set<string>();
  const deduped: MayaTimetableSlot[] = [];
  for (const slot of lists.flat()) {
    if (seen.has(slot.id)) continue;
    seen.add(slot.id);
    deduped.push(slot);
  }
  return dedupeOverlappingSlots(deduped);
}

function extractOccsFromGroupNames(names: string[]): string[] {
  const seen = new Set<string>();
  const occs: string[] = [];
  for (const name of names) {
    const parsed = extractOccTokens(name);
    if (parsed.length > 0) {
      for (const t of parsed) {
        if (!seen.has(t)) {
          seen.add(t);
          occs.push(t);
        }
      }
    } else if (/^\d+[A-Za-z]?$/.test(name.trim())) {
      const norm = normalizeOcc(name);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        occs.push(norm);
      }
    }
  }
  return occs;
}

const MAX_BODY_BYTES = 64 * 1024;
const UPSTREAM_CONCURRENCY = 3;
const AUTH_COOKIE_NAME = "spectrum_desk_auth";
const AUTH_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const EXPIRY_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const NOTIFY_DEDUP_MS = 24 * 60 * 60 * 1000;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

function safeEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getHostname(raw: string, isOrigin: boolean): string | null {
  try {
    const parsed = new URL(isOrigin ? raw : `http://${raw}`);
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isLocalHostname(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost";
}

function isExtensionSyncRequest(
  req: http.IncomingMessage,
  pathname: string,
  method: string
): boolean {
  const origin = req.headers.origin ?? "";
  return (
    method === "PUT" &&
    (pathname === "/api/session" || pathname === "/api/maya") &&
    origin.startsWith("chrome-extension://")
  );
}

function isAllowedRequestHost(
  req: http.IncomingMessage,
  isVercel: boolean,
  allowExtensionOrigin = false
): boolean {
  const hostHeader = req.headers.host;
  if (!hostHeader) return false;
  const hostName = getHostname(hostHeader, false);
  if (!hostName) return false;

  const origin = req.headers.origin;
  if (allowExtensionOrigin && origin?.startsWith("chrome-extension://")) {
    return isVercel ? true : isLocalHostname(hostName);
  }

  if (!isVercel) {
    if (!isLocalHostname(hostName)) return false;
    if (origin) {
      const originHost = getHostname(origin, true);
      if (!originHost || !isLocalHostname(originHost)) return false;
    }
    return true;
  }

  if (!origin) return true;
  const originHost = getHostname(origin, true);
  if (!originHost) return false;

  const configuredOrigin = process.env.APP_ORIGIN;
  if (configuredOrigin) {
    const allowedHost = getHostname(configuredOrigin, true);
    if (allowedHost && originHost === allowedHost) return true;
  }
  return originHost === hostName;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function signAuthToken(secret: string): string {
  const expiresAt = Date.now() + AUTH_MAX_AGE_SECONDS * 1000;
  const nonce = crypto.randomBytes(12).toString("base64url");
  const payload = `${expiresAt}.${nonce}`;
  const sig = crypto.createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
  return `${payload}.${sig}`;
}

function verifyAuthToken(token: string | undefined, secret: string): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;
  const expiresAt = Number(parts[0]);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  const payload = `${parts[0]}.${parts[1]}`;
  const expectedSig = crypto.createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
  return safeEqual(parts[2], expectedSig);
}

function sendJson<T>(
  res: http.ServerResponse,
  statusCode: number,
  body: ApiResponse<T>,
  extraHeaders: Record<string, string> = {}
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders
  });
  res.end(payload);
}

function sendOk<T>(
  res: http.ServerResponse,
  data: T,
  statusCode = 200,
  extraHeaders?: Record<string, string>
): void {
  sendJson(res, statusCode, { ok: true, data }, extraHeaders);
}

function sendError(res: http.ServerResponse, err: unknown): void {
  if (err instanceof AppError) {
    sendJson(res, err.statusCode, {
      ok: false,
      error: { code: err.code, message: err.message, detail: err.detail }
    });
    return;
  }
  const message = err instanceof Error ? err.message : "Internal server error";
  sendJson(res, 500, {
    ok: false,
    error: { code: "UPSTREAM_ERROR", message }
  });
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const preParsed = (req as http.IncomingMessage & { body?: unknown }).body;
  if (preParsed !== undefined) {
    if (typeof preParsed === "string") {
      if (Buffer.byteLength(preParsed, "utf8") > MAX_BODY_BYTES) {
        throw new AppError("VALIDATION_ERROR", "Request body exceeds 64 KB limit", 413);
      }
      return preParsed.trim() ? (JSON.parse(preParsed) as unknown) : {};
    }
    return preParsed;
  }

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new AppError("VALIDATION_ERROR", "Request body exceeds 64 KB limit", 413);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
  }
}

function requireToken(token: string | null): string {
  if (!token) {
    throw new AppError("SESSION_MISSING", "No MoodleSession cookie is configured", 401);
  }
  return token;
}

function pickPresentStatusId(options: AttendanceStatusOption[]): string {
  const present = options.find((opt) => /\bpresent\b/i.test(opt.label));
  return present?.id ?? options[0]?.id ?? "";
}

async function submitAttendanceSession(
  spectrum: SpectrumClient,
  token: string,
  req: { submitUrl: string; statusId: string; password?: string }
): Promise<SubmitAttendanceResponse> {
  const submitUrl = req.submitUrl.trim();
  const statusId = req.statusId.trim();
  const password = req.password ?? "";

  if (!submitUrl || !statusId) {
    throw new AppError("VALIDATION_ERROR", "submitUrl and statusId are required", 400);
  }
  const validatedSubmitUrl = validateSpectrumUrl(submitUrl, ["/mod/attendance/attendance.php"]).href;

  const formHtml = await spectrum.fetchSubmissionForm(token, validatedSubmitUrl);
  const form = parseSubmissionForm(formHtml, validatedSubmitUrl);

  if (!form.statusOptions.some((opt) => opt.id === statusId)) {
    throw new AppError("VALIDATION_ERROR", "Selected status is not available for this session", 400);
  }
  if (form.requiresPassword && !password.trim()) {
    throw new AppError("VALIDATION_ERROR", "Session password is required by the lecturer", 400);
  }

  const fields: Record<string, string> = {
    ...form.hiddenFields,
    status: statusId
  };
  if (form.requiresPassword) {
    fields.studentpassword = password;
  }

  const resultHtml = await spectrum.postSubmissionForm(token, form.actionUrl, fields);
  const outcome = parseSubmissionResult(resultHtml);
  if (!outcome.submitted) {
    throw new AppError(
      "SUBMIT_REJECTED",
      outcome.errorMessage ?? "SPeCTRUM rejected the attendance submission",
      422
    );
  }

  return {
    submitted: true,
    recordedStatus: outcome.recordedStatus ?? "Recorded"
  };
}

const VALID_DAYS = new Set<DayOfWeek>(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);

function validateMayaSlots(raw: unknown): MayaTimetableSlot[] {
  if (!Array.isArray(raw)) {
    throw new AppError("VALIDATION_ERROR", "slots must be an array", 400);
  }
  const seen = new Set<string>();
  const validated: MayaTimetableSlot[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw new AppError("VALIDATION_ERROR", "Each MAYA slot must be an object", 400);
    }
    const slot = item as Partial<MayaTimetableSlot>;
    const courseCode = typeof slot.courseCode === "string" ? slot.courseCode.trim().toUpperCase() : "";
    const occRaw = typeof slot.occ === "string" ? slot.occ.trim() : "";
    const occ = normalizeOcc(occRaw);
    const day = typeof slot.day === "string" ? (slot.day.trim() as DayOfWeek) : ("" as DayOfWeek);
    const startTime = typeof slot.startTime === "string" ? slot.startTime.trim() : "";
    const endTime = typeof slot.endTime === "string" ? slot.endTime.trim() : "";

    if (!courseCode || !/^[A-Z]{2,4}\d{4}$/.test(courseCode)) {
      throw new AppError("VALIDATION_ERROR", "Each slot needs a valid courseCode (e.g. WIX1002)", 400);
    }
    if (!occ) {
      throw new AppError("VALIDATION_ERROR", "Each slot needs an occurrence (occ)", 400);
    }
    if (!VALID_DAYS.has(day)) {
      throw new AppError("VALIDATION_ERROR", "Each slot day must be Mon, Tue, Wed, Thu, Fri, Sat, or Sun", 400);
    }
    if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) {
      throw new AppError("VALIDATION_ERROR", "startTime and endTime must use HH:MM format", 400);
    }

    const key = `${courseCode}|${occ}|${day}|${startTime}|${endTime}`;
    if (seen.has(key)) continue;
    seen.add(key);

    validated.push({
      id: typeof slot.id === "string" && slot.id.trim() ? slot.id.trim() : key,
      courseCode,
      courseName: typeof slot.courseName === "string" && slot.courseName.trim() ? slot.courseName.trim() : undefined,
      occ,
      day,
      startTime,
      endTime,
      activityType:
        typeof slot.activityType === "string" && slot.activityType.trim() ? slot.activityType.trim() : undefined,
      location: typeof slot.location === "string" && slot.location.trim() ? slot.location.trim() : undefined,
      lecturer: typeof slot.lecturer === "string" && slot.lecturer.trim() ? slot.lecturer.trim() : undefined
    });
  }

  return validated;
}

function validateCourseEntries(raw: unknown): CourseEntry[] {
  if (!Array.isArray(raw)) {
    throw new AppError("VALIDATION_ERROR", "courses must be an array", 400);
  }
  const seen = new Set<string>();
  const validated: CourseEntry[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw new AppError("VALIDATION_ERROR", "Each course entry must be an object", 400);
    }
    const entry = item as Partial<CourseEntry>;
    const courseName = typeof entry.courseName === "string" ? entry.courseName.trim() : "";
    const attendanceUrlRaw = typeof entry.attendanceUrl === "string" ? entry.attendanceUrl.trim() : "";
    if (!courseName || !attendanceUrlRaw) {
      throw new AppError("VALIDATION_ERROR", "Each course needs a courseName and attendanceUrl", 400);
    }
    const parsedAttendance = validateSpectrumUrl(attendanceUrlRaw, ["/mod/attendance/view.php"]);
    const cmid = parsedAttendance.searchParams.get("id");
    const attendanceUrl = parsedAttendance.href;
    if (seen.has(attendanceUrl)) continue;
    seen.add(attendanceUrl);

    let courseUrl: string | undefined;
    if (typeof entry.courseUrl === "string" && entry.courseUrl.trim()) {
      courseUrl = validateSpectrumUrl(entry.courseUrl.trim(), ["/course/"]).href;
    }

    validated.push({
      id: typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : cmid ? `mod-${cmid}` : attendanceUrl,
      courseName,
      courseUrl,
      attendanceUrl,
      source: entry.source === "synced" ? "synced" : "manual",
      lastSyncedAt: typeof entry.lastSyncedAt === "string" ? entry.lastSyncedAt : undefined
    });
  }

  return validated;
}

async function serveStatic(
  res: http.ServerResponse,
  clientDistDir: string,
  pathname: string
): Promise<boolean> {
  try {
    const resolvedRoot = path.resolve(clientDistDir);
    const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let targetPath = path.resolve(resolvedRoot, relative);
    if (!targetPath.startsWith(resolvedRoot + path.sep) && targetPath !== resolvedRoot) {
      res.writeHead(403);
      res.end("Forbidden");
      return true;
    }

    let stat = await fs.stat(targetPath).catch(() => null);
    if (!stat || stat.isDirectory()) {
      targetPath = path.join(resolvedRoot, "index.html");
      stat = await fs.stat(targetPath).catch(() => null);
      if (!stat) return false;
    }

    const ext = path.extname(targetPath);
    const content = await fs.readFile(targetPath);
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer"
    });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

export interface ServerOptions {
  dataDir?: string;
  spectrumClient?: SpectrumClient;
  steelClient?: SteelClient;
  clientDistDir?: string;
  webhookFetch?: typeof fetch;
}

function createNotificationRunner(options: ServerOptions = {}) {
  const store = createStore(options.dataDir);
  const spectrum = options.spectrumClient ?? createSpectrumClient();
  const webhookFetch = options.webhookFetch ?? fetch;

  async function scanOpenAttendance(token: string, courses: CourseEntry[], checkedAt: string) {
    return mapWithConcurrency(
      courses,
      UPSTREAM_CONCURRENCY,
      async (course): Promise<CourseAttendanceResult> => {
        try {
          const attendanceHtml = await spectrum.fetchAttendancePage(token, course.attendanceUrl);
          const openLinks = parseAttendanceTable(attendanceHtml, course.attendanceUrl);
          const warnings: string[] = [];

          const openSessions = (
            await mapWithConcurrency(openLinks, UPSTREAM_CONCURRENCY, async (session): Promise<OpenSession | null> => {
              try {
                const formHtml = await spectrum.fetchSubmissionForm(token, session.submitUrl);
                const parsedForm = parseSubmissionForm(formHtml, session.submitUrl);
                return {
                  sessionId: session.sessionId,
                  submitUrl: session.submitUrl,
                  description: session.description,
                  dateLabel: session.dateLabel,
                  statusOptions: parsedForm.statusOptions,
                  requiresPassword: parsedForm.requiresPassword
                };
              } catch (err) {
                if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
                warnings.push(err instanceof Error ? err.message : "Failed to load submission form");
                return null;
              }
            })
          ).filter((s): s is OpenSession => s !== null);

          return {
            course,
            openSessions,
            warning: warnings.length > 0 ? warnings.join("; ") : undefined,
            checkedAt
          };
        } catch (err) {
          if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
          return {
            course,
            openSessions: [],
            warning: err instanceof Error ? err.message : "Failed to check course attendance",
            checkedAt
          };
        }
      }
    );
  }

  async function runNotificationCheck(opts?: { forceAutoAttend?: boolean }): Promise<NotifyCheckResponse> {
    const checkedAt = new Date().toISOString();
    const webhookUrl = await store.readWebhookUrl();
    const autoAttend = await store.readAutoAttend();
    const shouldAutoAttend = Boolean(opts?.forceAutoAttend || autoAttend.enabled);

    if (!webhookUrl && !shouldAutoAttend) {
      throw new AppError("VALIDATION_ERROR", "No Discord webhook URL is configured", 400);
    }

    let activeToken = await store.readSession();
    const courses = await store.readCourses();
    const state = await store.readNotifyState();
    const nowMs = Date.now();
    const warnings: string[] = [];

    const maybeSendExpiryAlert = async (message: string): Promise<boolean> => {
      if (!webhookUrl) return false;
      if (state.expiryAlertedAt && nowMs - state.expiryAlertedAt <= EXPIRY_ALERT_COOLDOWN_MS) {
        return false;
      }
      await sendDiscordWebhook(webhookUrl, { content: message }, webhookFetch);
      state.expiryAlertedAt = nowMs;
      state.lastNotifiedAt = checkedAt;
      await store.writeNotifyState(state);
      return true;
    };

    if (!activeToken) {
      activeToken = await tryRefreshSession(store, spectrum);
    }

    if (!activeToken) {
      const expiredAlertSent = await maybeSendExpiryAlert(
        "SPeCTRUM attendance check skipped: no MoodleSession cookie is saved. Open your dashboard to paste a fresh cookie."
      );
      return {
        checkedCourses: 0,
        openSessionsFound: 0,
        autoSubmitted: 0,
        autoFailed: 0,
        skippedPassword: 0,
        alertsSent: 0,
        expiredAlertSent,
        warnings: ["No MoodleSession cookie configured"],
        checkedAt
      };
    }

    let token = activeToken;
    let results: CourseAttendanceResult[];
    try {
      results = await scanOpenAttendance(token, courses, checkedAt);
    } catch (err) {
      if (err instanceof AppError && err.code === "SESSION_EXPIRED") {
        const refreshed = await tryRefreshSession(store, spectrum);
        if (refreshed) {
          token = refreshed;
          try {
            results = await scanOpenAttendance(token, courses, checkedAt);
          } catch (retryErr) {
            if (retryErr instanceof AppError && retryErr.code === "SESSION_EXPIRED") {
              const expiredAlertSent = await maybeSendExpiryAlert(
                "Your SPeCTRUM MoodleSession cookie expired. Sign in to spectrum.um.edu.my and paste a fresh cookie in your dashboard."
              );
              return {
                checkedCourses: courses.length,
                openSessionsFound: 0,
                autoSubmitted: 0,
                autoFailed: 0,
                skippedPassword: 0,
                alertsSent: 0,
                expiredAlertSent,
                warnings: [retryErr.message],
                checkedAt
              };
            }
            throw retryErr;
          }
        } else {
          const expiredAlertSent = await maybeSendExpiryAlert(
            "Your SPeCTRUM MoodleSession cookie expired. Sign in to spectrum.um.edu.my and paste a fresh cookie in your dashboard."
          );
          return {
            checkedCourses: courses.length,
            openSessionsFound: 0,
            autoSubmitted: 0,
            autoFailed: 0,
            skippedPassword: 0,
            alertsSent: 0,
            expiredAlertSent,
            warnings: [err.message],
            checkedAt
          };
        }
      } else {
        throw err;
      }
    }

    state.expiryAlertedAt = null;
    const newAlerts: Array<{ courseName: string; attendanceUrl: string; session: OpenSession }> = [];
    const autoSubmittedItems: Array<{
      courseName: string;
      attendanceUrl: string;
      session: OpenSession;
      recordedStatus: string;
    }> = [];
    const runRecords: AutoAttendRecord[] = [];
    let openSessionsFound = 0;
    let autoSubmitted = 0;
    let autoFailed = 0;
    let skippedPassword = 0;

    const persistAutoAttend = async () => {
      if (!shouldAutoAttend) return;
      autoAttend.lastRunAt = checkedAt;
      autoAttend.recentRuns = [...runRecords, ...autoAttend.recentRuns].slice(0, 20);
      await store.writeAutoAttend(autoAttend);
    };

    const queueAlertIfNew = (item: CourseAttendanceResult, session: OpenSession, key: string) => {
      const lastSent = state.notifiedKeys[key];
      if (!lastSent || nowMs - lastSent > NOTIFY_DEDUP_MS) {
        newAlerts.push({
          courseName: item.course.courseName,
          attendanceUrl: item.course.attendanceUrl,
          session
        });
      }
    };

    for (const item of results) {
      if (item.warning) warnings.push(`${item.course.courseName}: ${item.warning}`);
      for (const session of item.openSessions) {
        openSessionsFound++;
        const key = `${item.course.attendanceUrl}#${session.sessionId}`;

        if (!shouldAutoAttend) {
          queueAlertIfNew(item, session, key);
          continue;
        }

        if (session.requiresPassword) {
          skippedPassword++;
          runRecords.push({
            courseName: item.course.courseName,
            attendanceUrl: item.course.attendanceUrl,
            sessionId: session.sessionId,
            dateLabel: session.dateLabel,
            description: session.description,
            status: "skipped_password",
            at: checkedAt
          });
          queueAlertIfNew(item, session, key);
          continue;
        }

        const statusId = pickPresentStatusId(session.statusOptions);
        if (!statusId) {
          autoFailed++;
          const errorMsg = "No attendance status option available to submit";
          warnings.push(`${item.course.courseName}: ${errorMsg}`);
          runRecords.push({
            courseName: item.course.courseName,
            attendanceUrl: item.course.attendanceUrl,
            sessionId: session.sessionId,
            dateLabel: session.dateLabel,
            description: session.description,
            status: "failed",
            error: errorMsg,
            at: checkedAt
          });
          queueAlertIfNew(item, session, key);
          continue;
        }

        try {
          const outcome = await submitAttendanceSession(spectrum, token, {
            submitUrl: session.submitUrl,
            statusId
          });
          autoSubmitted++;
          state.notifiedKeys[key] = nowMs;
          autoSubmittedItems.push({
            courseName: item.course.courseName,
            attendanceUrl: item.course.attendanceUrl,
            session,
            recordedStatus: outcome.recordedStatus
          });
          runRecords.push({
            courseName: item.course.courseName,
            attendanceUrl: item.course.attendanceUrl,
            sessionId: session.sessionId,
            dateLabel: session.dateLabel,
            description: session.description,
            status: "submitted",
            recordedStatus: outcome.recordedStatus,
            at: checkedAt
          });
        } catch (err) {
          if (err instanceof AppError && err.code === "SESSION_EXPIRED") {
            const expiredAlertSent = await maybeSendExpiryAlert(
              "Your SPeCTRUM MoodleSession cookie expired. Sign in to spectrum.um.edu.my and paste a fresh cookie in your dashboard."
            );
            await store.writeNotifyState(state);
            await persistAutoAttend();
            return {
              checkedCourses: courses.length,
              openSessionsFound,
              autoSubmitted,
              autoFailed,
              skippedPassword,
              alertsSent: 0,
              expiredAlertSent,
              warnings: [...warnings, err.message],
              checkedAt
            };
          }
          autoFailed++;
          const errorMsg = err instanceof Error ? err.message : "Auto-attendance submission failed";
          warnings.push(`${item.course.courseName}: ${errorMsg}`);
          runRecords.push({
            courseName: item.course.courseName,
            attendanceUrl: item.course.attendanceUrl,
            sessionId: session.sessionId,
            dateLabel: session.dateLabel,
            description: session.description,
            status: "failed",
            error: errorMsg,
            at: checkedAt
          });
          queueAlertIfNew(item, session, key);
        }
      }
    }

    const appUrl = process.env.APP_ORIGIN;
    let alertsSent = 0;
    if (webhookUrl) {
      if (autoSubmittedItems.length > 0) {
        await sendDiscordWebhook(
          webhookUrl,
          formatAutoSubmittedEmbed(autoSubmittedItems, appUrl),
          webhookFetch
        );
        state.lastNotifiedAt = checkedAt;
      }
      if (newAlerts.length > 0) {
        await sendDiscordWebhook(
          webhookUrl,
          formatOpenSessionsEmbed(newAlerts, appUrl),
          webhookFetch
        );
        for (const alert of newAlerts) {
          state.notifiedKeys[`${alert.attendanceUrl}#${alert.session.sessionId}`] = nowMs;
        }
        state.lastNotifiedAt = checkedAt;
        alertsSent = newAlerts.length;
      }
    }

    await store.writeNotifyState(state);
    await persistAutoAttend();

    return {
      checkedCourses: courses.length,
      openSessionsFound,
      autoSubmitted,
      autoFailed,
      skippedPassword,
      alertsSent,
      expiredAlertSent: false,
      warnings,
      checkedAt
    };
  }

  async function runCourseUpdatesCheck(opts?: { reset?: boolean }): Promise<CourseUpdatesCheckResponse> {
    const checkedAt = new Date().toISOString();
    let token = await store.readSession();
    if (!token) {
      token = await tryRefreshSession(store, spectrum);
    }
    if (!token) {
      throw new AppError("SESSION_MISSING", "No MoodleSession cookie is configured", 401);
    }

    const courses = await store.readCourses();
    const courseMap = new Map<string, string>();
    for (const c of courses) {
      if (!c.courseUrl || courseMap.has(c.courseUrl)) continue;
      const baseTitle = (c.courseName.split("—")[0] ?? c.courseName).trim();
      courseMap.set(c.courseUrl, baseTitle);
    }
    const uniqueCourses = [...courseMap.entries()].map(([courseUrl, courseName]) => ({
      courseUrl,
      courseName
    }));

    const state = await store.readUpdatesState();
    const seenSet = new Set(state.seenIds);
    const warnings: string[] = [];
    const foundItems: CourseUpdateItem[] = [];

    const scanCourse = async (activeToken: string, course: { courseUrl: string; courseName: string }) => {
      const courseHtml = await spectrum.fetchCoursePage(activeToken, course.courseUrl);
      const root = parseCourseMaterials(courseHtml, course.courseUrl);
      const folderSet = new Set(root.folderUrls);
      const forumSet = new Set(root.forumUrls);
      const items: CourseUpdateItem[] = [];

      const collectPage = (html: string, pageUrl: string, parsed: ReturnType<typeof parseCourseMaterials>) => {
        for (const r of parsed.resources) {
          items.push({
            id: r.url,
            type: "file",
            title: r.title,
            courseName: course.courseName,
            url: r.url,
            detectedAt: checkedAt
          });
        }
        for (const ann of parseEmbeddedAnnouncements(html, pageUrl)) {
          items.push({
            id: ann.id,
            type: "announcement",
            title: ann.title,
            courseName: `${course.courseName} / ${ann.sectionTitle}`,
            url: ann.url,
            description: ann.body || undefined,
            detectedAt: checkedAt
          });
        }
      };

      collectPage(courseHtml, course.courseUrl, root);

      await mapWithConcurrency(root.sectionUrls.slice(0, 15), 5, async (sectionUrl) => {
        try {
          const sectionHtml = await spectrum.fetchCoursePage(activeToken, sectionUrl);
          const parsedSection = parseCourseMaterials(sectionHtml, sectionUrl);
          for (const f of parsedSection.folderUrls) folderSet.add(f);
          for (const fr of parsedSection.forumUrls) forumSet.add(fr);
          collectPage(sectionHtml, sectionUrl, parsedSection);
        } catch (err) {
          if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
          warnings.push(`${course.courseName}: skipped section (${err instanceof Error ? err.message : "error"})`);
        }
      });

      await mapWithConcurrency([...folderSet].slice(0, 15), 5, async (folderUrl) => {
        try {
          const folderHtml = await spectrum.fetchFolderPage(activeToken, folderUrl);
          for (const file of parseFolderFiles(folderHtml, folderUrl)) {
            items.push({
              id: file.url,
              type: "file",
              title: file.title,
              courseName: course.courseName,
              url: file.url,
              detectedAt: checkedAt
            });
          }
        } catch (err) {
          if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
          warnings.push(`${course.courseName}: skipped folder (${err instanceof Error ? err.message : "error"})`);
        }
      });

      await mapWithConcurrency([...forumSet], 5, async (forumUrl) => {
        try {
          const forumHtml = await spectrum.fetchForumPage(activeToken, forumUrl);
          const parsedForum = parseForumDiscussions(forumHtml, forumUrl);
          if (!parsedForum.isAnnouncement) return;
          for (const topic of parsedForum.topics) {
            items.push({
              id: topic.url,
              type: "announcement",
              title: topic.title,
              courseName: `${course.courseName} / ${parsedForum.forumTitle}`,
              url: topic.url,
              detectedAt: checkedAt
            });
          }
        } catch (err) {
          if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
          warnings.push(`${course.courseName}: skipped forum (${err instanceof Error ? err.message : "error"})`);
        }
      });

      return items;
    };

    const runScanPass = async (activeToken: string) =>
      mapWithConcurrency(uniqueCourses, UPSTREAM_CONCURRENCY, async (course) => {
        try {
          return await scanCourse(activeToken, course);
        } catch (err) {
          if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
          warnings.push(`${course.courseName}: ${err instanceof Error ? err.message : "scan error"}`);
          return [] as CourseUpdateItem[];
        }
      });

    let results: CourseUpdateItem[][];
    try {
      results = await runScanPass(token);
    } catch (err) {
      if (err instanceof AppError && err.code === "SESSION_EXPIRED") {
        const refreshed = await tryRefreshSession(store, spectrum);
        if (!refreshed) throw err;
        token = refreshed;
        results = await runScanPass(token);
      } else {
        throw err;
      }
    }

    const dedupIds = new Set<string>();
    for (const item of results.flat()) {
      if (dedupIds.has(item.id)) continue;
      dedupIds.add(item.id);
      foundItems.push(item);
    }

    if (opts?.reset || !state.baselineComplete) {
      const nextSeen = opts?.reset
        ? [...new Set(foundItems.map((i) => i.id))]
        : [...new Set([...state.seenIds, ...foundItems.map((i) => i.id)])];
      const recentUpdates = foundItems.slice(0, 500);
      await store.writeUpdatesState({
        baselineComplete: true,
        seenIds: nextSeen,
        recentUpdates,
        lastCheckedAt: checkedAt
      });
      return {
        checkedCourses: uniqueCourses.length,
        newFiles: 0,
        newAnnouncements: 0,
        baselineInitialized: true,
        alertsSent: 0,
        warnings,
        recentUpdates,
        checkedAt
      };
    }

    const newItems = foundItems.filter((item) => !seenSet.has(item.id));
    const newFiles = newItems.filter((item) => item.type === "file").length;
    const newAnnouncements = newItems.filter((item) => item.type === "announcement").length;
    let alertsSent = 0;

    if (newItems.length > 0) {
      const webhookUrl = await store.readWebhookUrl();
      if (webhookUrl) {
        const payload = formatCourseUpdatesEmbed(newItems, process.env.APP_ORIGIN);
        if (payload.embeds && payload.embeds.length > 0) {
          await sendDiscordWebhook(webhookUrl, payload, webhookFetch);
          alertsSent = newItems.length;
        }
      }
    }

    const updatedRecent = [...newItems, ...state.recentUpdates].slice(0, 500);
    await store.writeUpdatesState({
      baselineComplete: true,
      seenIds: [...state.seenIds, ...newItems.map((i) => i.id)],
      recentUpdates: updatedRecent,
      lastCheckedAt: checkedAt
    });

    return {
      checkedCourses: uniqueCourses.length,
      newFiles,
      newAnnouncements,
      baselineInitialized: false,
      alertsSent,
      warnings,
      recentUpdates: updatedRecent,
      checkedAt
    };
  }

  async function runSessionKeepalive(): Promise<{ ok: boolean; refreshed: boolean }> {
    let token = await store.readSession();
    if (!token) {
      const refreshed = await tryRefreshSession(store, spectrum);
      return { ok: Boolean(refreshed), refreshed: Boolean(refreshed) };
    }
    try {
      await spectrum.verifySession(token);
      return { ok: true, refreshed: false };
    } catch (err) {
      if (err instanceof AppError && err.code === "SESSION_EXPIRED") {
        const refreshed = await tryRefreshSession(store, spectrum);
        return { ok: Boolean(refreshed), refreshed: Boolean(refreshed) };
      }
      throw err;
    }
  }

  return {
    store,
    spectrum,
    webhookFetch,
    scanOpenAttendance,
    runNotificationCheck,
    runCourseUpdatesCheck,
    runSessionKeepalive
  };
}

export async function runScheduledSessionKeepalive(
  options: ServerOptions = {}
): Promise<{ ok: boolean; refreshed: boolean }> {
  return createNotificationRunner(options).runSessionKeepalive();
}

export async function runScheduledNotificationCheck(options: ServerOptions = {}): Promise<NotifyCheckResponse> {
  return createNotificationRunner(options).runNotificationCheck();
}

export async function runScheduledUpdatesCheck(options: ServerOptions = {}): Promise<CourseUpdatesCheckResponse> {
  return createNotificationRunner(options).runCourseUpdatesCheck();
}

export function createRequestHandler(options: ServerOptions = {}) {
  const {
    store,
    spectrum,
    webhookFetch,
    scanOpenAttendance,
    runNotificationCheck,
    runCourseUpdatesCheck
  } = createNotificationRunner(options);
  const steel = options.steelClient ?? createSteelClient();
  const clientDistDir = options.clientDistDir ?? path.resolve(process.cwd(), "dist/client");

  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const isVercel = process.env.VERCEL === "1";
    const appSecret = process.env.APP_ACCESS_SECRET ?? "";
    const cronSecret = process.env.CRON_SECRET ?? "";
    const authRequired = isVercel || appSecret.length > 0;

    const host = req.headers.host;
    if (!host) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden host or origin");
      return;
    }
    const requestUrl = new URL(req.url ?? "/", `http://${host}`);
    const pathname = requestUrl.pathname;
    const method = req.method ?? "GET";

    if (!isAllowedRequestHost(req, isVercel, isExtensionSyncRequest(req, pathname, method))) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden host or origin");
      return;
    }

    try {
      // Fail closed in Vercel production if APP_ACCESS_SECRET is missing or too short
      if (isVercel && pathname.startsWith("/api/") && pathname !== "/api/cron/notify") {
        if (appSecret.length < 16) {
          throw new AppError(
            "VALIDATION_ERROR",
            "Server misconfigured: APP_ACCESS_SECRET (16+ chars) is required in production",
            503
          );
        }
      }

      if (pathname === "/api/auth/status" && method === "GET") {
        if (!authRequired) {
          sendOk<AuthStatus>(res, { authRequired: false, authenticated: true });
          return;
        }
        const cookies = parseCookies(req.headers.cookie);
        const authenticated = verifyAuthToken(cookies[AUTH_COOKIE_NAME], appSecret);
        sendOk<AuthStatus>(res, { authRequired: true, authenticated });
        return;
      }

      if (pathname === "/api/auth/login" && method === "POST") {
        if (!authRequired) {
          sendOk<AuthStatus>(res, { authRequired: false, authenticated: true });
          return;
        }
        const body = (await readJsonBody(req)) as { secret?: unknown };
        const provided = typeof body.secret === "string" ? body.secret : "";
        if (!provided || !safeEqual(provided, appSecret)) {
          throw new AppError("UNAUTHORIZED", "Invalid access secret", 401);
        }
        const signed = signAuthToken(appSecret);
        const secureAttr = isVercel ? "; Secure" : "";
        const cookieHeader = `${AUTH_COOKIE_NAME}=${encodeURIComponent(signed)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${AUTH_MAX_AGE_SECONDS}${secureAttr}`;
        sendOk<AuthStatus>(
          res,
          { authRequired: true, authenticated: true },
          200,
          { "Set-Cookie": cookieHeader }
        );
        return;
      }

      if (pathname === "/api/auth/logout" && method === "POST") {
        const secureAttr = isVercel ? "; Secure" : "";
        const cookieHeader = `${AUTH_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureAttr}`;
        sendOk<AuthStatus>(
          res,
          { authRequired, authenticated: !authRequired },
          200,
          { "Set-Cookie": cookieHeader }
        );
        return;
      }

      if (pathname === "/api/cron/notify" && method === "GET") {
        if (!cronSecret || cronSecret.length < 16) {
          throw new AppError(
            "VALIDATION_ERROR",
            "Server misconfigured: CRON_SECRET (16+ chars) is required for scheduled checks",
            503
          );
        }
        const authHeader = req.headers.authorization ?? "";
        const expected = `Bearer ${cronSecret}`;
        if (!safeEqual(authHeader, expected)) {
          throw new AppError("UNAUTHORIZED", "Invalid cron authorization token", 401);
        }
        const summary = await runNotificationCheck();
        sendOk<NotifyCheckResponse>(res, summary);
        return;
      }

      // Require authenticated cookie for all other /api/* endpoints when auth is enabled
      if (pathname.startsWith("/api/") && authRequired) {
        const cookies = parseCookies(req.headers.cookie);
        const cookieOk = verifyAuthToken(cookies[AUTH_COOKIE_NAME], appSecret);
        const bearerOk =
          method === "PUT" &&
          (pathname === "/api/session" || pathname === "/api/maya") &&
          safeEqual(req.headers.authorization ?? "", `Bearer ${appSecret}`);
        if (!cookieOk && !bearerOk) {
          throw new AppError("UNAUTHORIZED", "Authentication required; unlock the desk first", 401);
        }
      }

      if (pathname === "/api/session" && method === "GET") {
        const auth = await store.readSessionAuth();
        if (!auth?.moodleSession) {
          sendOk<SessionStatus>(res, {
            configured: false,
            valid: false,
            checkedAt: null,
            mobileTokenConfigured: false,
            autoRefreshReady: false
          });
          return;
        }
        const mobileTokenConfigured = Boolean(auth.mobileToken);
        const autoRefreshReady = Boolean(
          auth.mobileToken && auth.privateToken && typeof auth.userId === "number"
        );
        const shouldVerify = requestUrl.searchParams.get("verify") === "1";
        if (!shouldVerify) {
          sendOk<SessionStatus>(res, {
            configured: true,
            valid: true,
            checkedAt: null,
            mobileTokenConfigured,
            autoRefreshReady
          });
          return;
        }
        const checkedAt = new Date().toISOString();
        try {
          await spectrum.verifySession(auth.moodleSession);
          sendOk<SessionStatus>(res, {
            configured: true,
            valid: true,
            checkedAt,
            mobileTokenConfigured,
            autoRefreshReady
          });
        } catch (err) {
          if (err instanceof AppError && err.code === "SESSION_EXPIRED") {
            const refreshed = await tryRefreshSession(store, spectrum);
            if (refreshed) {
              sendOk<SessionStatus>(res, {
                configured: true,
                valid: true,
                checkedAt,
                mobileTokenConfigured,
                autoRefreshReady
              });
              return;
            }
            sendOk<SessionStatus>(res, {
              configured: true,
              valid: false,
              checkedAt,
              mobileTokenConfigured,
              autoRefreshReady
            });
            return;
          }
          throw err;
        }
        return;
      }

      if (pathname === "/api/session" && method === "PUT") {
        const body = (await readJsonBody(req)) as { moodleSession?: unknown };
        const rawCookie = typeof body.moodleSession === "string" ? body.moodleSession.trim() : "";
        if (!rawCookie || /\s/.test(rawCookie)) {
          throw new AppError(
            "VALIDATION_ERROR",
            "MoodleSession cookie must be a non-empty token without whitespace",
            400
          );
        }
        await spectrum.verifySession(rawCookie);
        const mobile = await spectrum.exchangeMobileToken(rawCookie).catch(() => null);
        const checkedAt = await store.writeSession(rawCookie, mobile ?? undefined);
        const state = await store.readNotifyState();
        state.expiryAlertedAt = null;
        await store.writeNotifyState(state);
        sendOk<SessionStatus>(res, {
          configured: true,
          valid: true,
          checkedAt,
          mobileTokenConfigured: Boolean(mobile?.mobileToken),
          autoRefreshReady: Boolean(
            mobile?.mobileToken && mobile?.privateToken && typeof mobile?.userId === "number"
          )
        });
        return;
      }

      if (pathname === "/api/session" && method === "DELETE") {
        await store.deleteSession();
        sendOk<SessionStatus>(res, { configured: false, valid: false, checkedAt: null });
        return;
      }

      if (pathname === "/api/remote-login/status" && method === "GET") {
        const available = Boolean(process.env.STEEL_API_KEY?.trim());
        sendOk<RemoteLoginStatus>(res, { available });
        return;
      }

      if (pathname === "/api/remote-login/start" && method === "POST") {
        const apiKey = process.env.STEEL_API_KEY?.trim() ?? "";
        if (!apiKey) {
          throw new AppError(
            "VALIDATION_ERROR",
            "Remote sign-in is not configured (missing STEEL_API_KEY)",
            503
          );
        }
        const body = (await readJsonBody(req).catch(() => ({}))) as {
          target?: unknown;
          isMobile?: unknown;
        };
        const passport = crypto.randomBytes(16).toString("hex");
        const initialUrl =
          body?.target === "maya"
            ? "https://maya.um.edu.my/"
            : `https://spectrum.um.edu.my/admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=${passport}&confirmed=1`;
        const isMobile = body?.isMobile === true;
        const started = isMobile
          ? await steel.startSession(apiKey, initialUrl, { isMobile: true })
          : await steel.startSession(apiKey, initialUrl);
        sendOk<RemoteLoginStartResponse>(res, started);
        return;
      }

      if (pathname === "/api/remote-login/maya-poll" && method === "POST") {
        const apiKey = process.env.STEEL_API_KEY?.trim() ?? "";
        if (!apiKey) {
          throw new AppError(
            "VALIDATION_ERROR",
            "Remote sign-in is not configured (missing STEEL_API_KEY)",
            503
          );
        }
        const body = (await readJsonBody(req)) as { sessionId?: unknown };
        const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
        const { active, slots } = await steel.readMayaSlots(apiKey, sessionId);
        if (!active) {
          sendOk<RemoteMayaPollResponse>(res, { status: "expired" });
          return;
        }
        if (slots.length > 0) {
          const validated = validateMayaSlots(slots);
          if (validated.length > 0) {
            const timetable: MayaTimetable = {
              slots: validated,
              syncedAt: new Date().toISOString()
            };
            await store.writeMaya(timetable);
            await steel.releaseSession(apiKey, sessionId).catch(() => undefined);
            sendOk<RemoteMayaPollResponse>(res, { status: "connected", timetable });
            return;
          }
        }
        sendOk<RemoteMayaPollResponse>(res, { status: "pending" });
        return;
      }

      if (pathname === "/api/remote-login/poll" && method === "POST") {
        const apiKey = process.env.STEEL_API_KEY?.trim() ?? "";
        if (!apiKey) {
          throw new AppError(
            "VALIDATION_ERROR",
            "Remote sign-in is not configured (missing STEEL_API_KEY)",
            503
          );
        }
        const body = (await readJsonBody(req)) as { sessionId?: unknown };
        const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
        const { active, moodleSession, launchTokenUrl, pageUrl } = await steel.readSpectrumCookie(
          apiKey,
          sessionId
        );
        if (!active) {
          sendOk<RemoteLoginPollResponse>(res, { status: "expired" });
          return;
        }
        if (moodleSession) {
          if (launchTokenUrl) {
            const parsed = parseMobileLaunchToken(launchTokenUrl);
            if (parsed) {
              let userId: number | undefined;
              try {
                const info = (await spectrum.callMobileWs(
                  parsed.mobileToken,
                  "core_webservice_get_site_info"
                )) as { userid?: number } | null;
                if (typeof info?.userid === "number") userId = info.userid;
              } catch {
                // save token even if site info lookup fails
              }
              const checkedAt = await store.writeSession(moodleSession, {
                mobileToken: parsed.mobileToken,
                privateToken: parsed.privateToken,
                userId
              });
              const state = await store.readNotifyState();
              state.expiryAlertedAt = null;
              await store.writeNotifyState(state);
              await steel.releaseSession(apiKey, sessionId).catch(() => undefined);
              sendOk<RemoteLoginPollResponse>(res, {
                status: "connected",
                session: {
                  configured: true,
                  valid: true,
                  checkedAt,
                  mobileTokenConfigured: true,
                  autoRefreshReady: Boolean(
                    parsed.mobileToken && parsed.privateToken && typeof userId === "number"
                  )
                }
              });
              return;
            }
          } else if (
            pageUrl &&
            /login\/index\.php|login\.microsoftonline\.com|\/auth\/|oauth2callback\.php|\/admin\/tool\/mobile\/launch\.php/i.test(
              pageUrl
            )
          ) {
            sendOk<RemoteLoginPollResponse>(res, { status: "pending" });
            return;
          }

          try {
            await spectrum.verifySession(moodleSession);
            const mobile = await spectrum.exchangeMobileToken(moodleSession).catch(() => null);
            const checkedAt = await store.writeSession(moodleSession, mobile ?? undefined);
            const state = await store.readNotifyState();
            state.expiryAlertedAt = null;
            await store.writeNotifyState(state);
            await steel.releaseSession(apiKey, sessionId).catch(() => undefined);
            sendOk<RemoteLoginPollResponse>(res, {
              status: "connected",
              session: {
                configured: true,
                valid: true,
                checkedAt,
                mobileTokenConfigured: Boolean(mobile?.mobileToken),
                autoRefreshReady: Boolean(
                  mobile?.mobileToken && mobile?.privateToken && typeof mobile?.userId === "number"
                )
              }
            });
            return;
          } catch (err) {
            if (err instanceof AppError && err.code === "SESSION_EXPIRED") {
              sendOk<RemoteLoginPollResponse>(res, { status: "pending" });
              return;
            }
            throw err;
          }
        }
        sendOk<RemoteLoginPollResponse>(res, { status: "pending" });
        return;
      }

      if (pathname === "/api/remote-login/type" && method === "POST") {
        const apiKey = process.env.STEEL_API_KEY?.trim() ?? "";
        if (!apiKey) {
          throw new AppError(
            "VALIDATION_ERROR",
            "Remote sign-in is not configured (missing STEEL_API_KEY)",
            503
          );
        }
        const body = (await readJsonBody(req)) as {
          sessionId?: unknown;
          text?: unknown;
          submit?: unknown;
        };
        const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
        const text = typeof body.text === "string" ? body.text : "";
        if (!text || text.length > 512) {
          throw new AppError(
            "VALIDATION_ERROR",
            "text must be a non-empty string up to 512 characters",
            400
          );
        }
        const { active } = await steel.typeText(apiKey, sessionId, text, body.submit === true);
        sendOk<{ status: "sent" | "expired" }>(res, { status: active ? "sent" : "expired" });
        return;
      }

      if (pathname === "/api/remote-login/cancel" && method === "POST") {
        const apiKey = process.env.STEEL_API_KEY?.trim() ?? "";
        const body = (await readJsonBody(req)) as { sessionId?: unknown };
        const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
        if (apiKey && sessionId) {
          await steel.releaseSession(apiKey, sessionId).catch(() => undefined);
        }
        sendOk<{ released: true }>(res, { released: true });
        return;
      }

      if (pathname === "/api/webhook" && method === "GET") {
        const webhookUrl = await store.readWebhookUrl();
        const state = await store.readNotifyState();
        sendOk<WebhookStatus>(res, {
          configured: Boolean(webhookUrl),
          maskedUrl: webhookUrl ? maskWebhookUrl(webhookUrl) : null,
          lastNotifiedAt: state.lastNotifiedAt
        });
        return;
      }

      if (pathname === "/api/webhook" && method === "PUT") {
        const body = (await readJsonBody(req)) as { webhookUrl?: unknown };
        const rawUrl = typeof body.webhookUrl === "string" ? body.webhookUrl.trim() : "";
        const validated = validateDiscordWebhookUrl(rawUrl);
        await store.writeWebhookUrl(validated.href);
        const state = await store.readNotifyState();
        sendOk<WebhookStatus>(res, {
          configured: true,
          maskedUrl: maskWebhookUrl(validated.href),
          lastNotifiedAt: state.lastNotifiedAt
        });
        return;
      }

      if (pathname === "/api/webhook" && method === "DELETE") {
        await store.deleteWebhookUrl();
        const state = await store.readNotifyState();
        sendOk<WebhookStatus>(res, {
          configured: false,
          maskedUrl: null,
          lastNotifiedAt: state.lastNotifiedAt
        });
        return;
      }

      if (pathname === "/api/webhook/test" && method === "POST") {
        const webhookUrl = await store.readWebhookUrl();
        if (!webhookUrl) {
          throw new AppError("VALIDATION_ERROR", "Save a Discord webhook URL first", 400);
        }
        await sendDiscordWebhook(
          webhookUrl,
          { content: "Test alert from SPeCTRUM Attendance — Discord webhook is connected." },
          webhookFetch
        );
        sendOk<{ sent: true }>(res, { sent: true });
        return;
      }

      if (pathname === "/api/notifications/check" && method === "POST") {
        const summary = await runNotificationCheck();
        sendOk<NotifyCheckResponse>(res, summary);
        return;
      }

      if (pathname === "/api/auto-attend" && method === "GET") {
        const config = await store.readAutoAttend();
        sendOk<AutoAttendConfig>(res, config);
        return;
      }

      if (pathname === "/api/auto-attend" && method === "PUT") {
        const body = (await readJsonBody(req)) as { enabled?: unknown };
        if (typeof body.enabled !== "boolean") {
          throw new AppError("VALIDATION_ERROR", "enabled must be a boolean", 400);
        }
        const current = await store.readAutoAttend();
        const updated: AutoAttendConfig = {
          ...current,
          enabled: body.enabled,
          updatedAt: new Date().toISOString()
        };
        await store.writeAutoAttend(updated);
        sendOk<AutoAttendConfig>(res, updated);
        return;
      }

      if (pathname === "/api/auto-attend/run" && method === "POST") {
        const token = (await store.readSession()) ?? (await tryRefreshSession(store, spectrum));
        requireToken(token);
        const summary = await runNotificationCheck({ forceAutoAttend: true });
        sendOk<NotifyCheckResponse>(res, summary);
        return;
      }

      if (pathname === "/api/maya" && method === "GET") {
        const maya = await store.readMaya();
        sendOk<MayaTimetable>(res, maya);
        return;
      }

      if (pathname === "/api/maya" && method === "PUT") {
        const body = (await readJsonBody(req)) as { slots?: unknown };
        const slots = validateMayaSlots(body.slots);
        const timetable: MayaTimetable = {
          slots,
          syncedAt: new Date().toISOString()
        };
        await store.writeMaya(timetable);
        sendOk<MayaTimetable>(res, timetable);
        return;
      }

      if (pathname === "/api/maya" && method === "DELETE") {
        await store.deleteMaya();
        sendOk<MayaTimetable>(res, { slots: [], syncedAt: null });
        return;
      }

      if (pathname === "/api/courses" && method === "GET") {
        const courses = await store.readCourses();
        sendOk<CourseEntry[]>(res, courses);
        return;
      }

      if (pathname === "/api/courses" && method === "PUT") {
        const body = (await readJsonBody(req)) as { courses?: unknown };
        const courses = validateCourseEntries(body.courses);
        await store.writeCourses(courses);
        sendOk<CourseEntry[]>(res, courses);
        return;
      }

      if (pathname === "/api/courses/sync" && method === "POST") {
        const responseData = await withSessionRefresh(store, spectrum, async (token) => {
          const warnings: string[] = [];
          const { sesskey, html } = await spectrum.fetchDashboard(token);

          const courseMap = new Map<string, { courseName: string; courseUrl: string }>();
          for (const course of parseEnrolledCourses(html)) {
            courseMap.set(course.courseUrl, course);
          }

          if (sesskey) {
            try {
              const ajaxJson = await spectrum.fetchEnrolledCoursesAjax(token, sesskey);
              for (const course of parseEnrolledCourses(ajaxJson)) {
                courseMap.set(course.courseUrl, course);
              }
            } catch (err) {
              if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
              warnings.push(
                err instanceof Error ? `Course AJAX sync failed: ${err.message}` : "Course AJAX sync failed"
              );
            }
          }

          const discoveredCourses = [...courseMap.values()];
          if (discoveredCourses.length === 0) {
            throw new AppError(
              "PARSE_ERROR",
              "No enrolled courses found on SPeCTRUM dashboard. Use manual course URLs as fallback.",
              502
            );
          }

          const scanned = await mapWithConcurrency(discoveredCourses, UPSTREAM_CONCURRENCY, async (course) => {
            try {
              const courseHtml = await spectrum.fetchCoursePage(token, course.courseUrl);
              const links = parseCourseAttendanceLinks(courseHtml, course);
              if (links.length > 0) return links;
              try {
                const indexHtml = await spectrum.fetchCourseAttendanceIndex(token, course.courseUrl);
                return parseCourseAttendanceLinks(indexHtml, course);
              } catch (err) {
                if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
                return links;
              }
            } catch (err) {
              if (err instanceof AppError && err.code === "SESSION_EXPIRED") throw err;
              warnings.push(`Skipped ${course.courseName}: ${err instanceof Error ? err.message : "parse error"}`);
              return [] as CourseEntry[];
            }
          });

          const existing = await store.readCourses();
          const manualEntries = existing.filter((c) => c.source === "manual");
          const manualUrls = new Set(manualEntries.map((c) => c.attendanceUrl));
          const syncedMap = new Map<string, CourseEntry>();

          for (const entry of scanned.flat()) {
            if (!manualUrls.has(entry.attendanceUrl)) {
              syncedMap.set(entry.attendanceUrl, entry);
            }
          }

          const maya = await store.readMaya();
          const occByCourse = new Map<string, Set<string>>();
          const detectedOccs: Record<string, string[]> = {};

          for (const slot of maya.slots) {
            const code = slot.courseCode.trim().toUpperCase();
            if (!code) continue;
            let set = occByCourse.get(code);
            if (!set) {
              set = new Set<string>();
              occByCourse.set(code, set);
            }
            const normOcc = normalizeOcc(slot.occ);
            if (normOcc) set.add(normOcc);
          }

          const auth = await store.readSessionAuth();
          if (auth?.mobileToken && typeof auth.userId === "number") {
            const courseIdMap = new Map<number, string>();
            for (const c of discoveredCourses) {
              try {
                const cid = Number(new URL(c.courseUrl).searchParams.get("id"));
                const code = extractCourseCode(c.courseName);
                if (Number.isInteger(cid) && cid > 0 && code) {
                  courseIdMap.set(cid, code);
                }
              } catch {
                // skip invalid courseUrl
              }
            }
            if (courseIdMap.size > 0) {
              const groupsByCourse = await spectrum.fetchUserCourseGroups(
                auth.mobileToken,
                auth.userId,
                [...courseIdMap.keys()]
              );
              for (const [cid, groupNames] of groupsByCourse.entries()) {
                const code = courseIdMap.get(cid);
                if (!code) continue;
                const occs = extractOccsFromGroupNames(groupNames);
                if (occs.length > 0) {
                  detectedOccs[code] = occs;
                  let set = occByCourse.get(code);
                  if (!set) {
                    set = new Set<string>();
                    occByCourse.set(code, set);
                  }
                  for (const o of occs) set.add(o);
                }
              }
            }
          }

          const { kept, filteredOut } = filterCoursesByOccMap([...syncedMap.values()], occByCourse);

          const merged = [...manualEntries, ...kept];
          await store.writeCourses(merged);

          const scheduleSlots = await extractTimetableFromCourses(spectrum, token, merged, occByCourse);
          if (scheduleSlots.length > 0) {
            await store.writeMaya({ slots: scheduleSlots, syncedAt: new Date().toISOString() });
          }

          return {
            courses: merged,
            warnings,
            filteredOut,
            ...(Object.keys(detectedOccs).length > 0 ? { detectedOccs } : {})
          };
        });

        sendOk<SyncCoursesResponse>(res, responseData);
        return;
      }

      if (pathname === "/api/timetable/sync" && method === "POST") {
        const timetable = await withSessionRefresh(store, spectrum, async (token) => {
          const courses = await store.readCourses();
          const occByCourse = new Map<string, Set<string>>();

          const auth = await store.readSessionAuth();
          if (auth?.mobileToken && typeof auth.userId === "number") {
            const courseIdMap = new Map<number, string>();
            for (const c of courses) {
              if (!c.courseUrl) continue;
              try {
                const cid = Number(new URL(c.courseUrl).searchParams.get("id"));
                const code = extractCourseCode(c.courseName);
                if (Number.isInteger(cid) && cid > 0 && code) courseIdMap.set(cid, code);
              } catch {
                // ignore invalid courseUrl
              }
            }
            if (courseIdMap.size > 0) {
              const groupsByCourse = await spectrum.fetchUserCourseGroups(
                auth.mobileToken,
                auth.userId,
                [...courseIdMap.keys()]
              );
              for (const [cid, groupNames] of groupsByCourse.entries()) {
                const code = courseIdMap.get(cid);
                if (!code) continue;
                const occs = extractOccsFromGroupNames(groupNames);
                if (occs.length > 0) occByCourse.set(code, new Set(occs));
              }
            }
          }

          const slots = await extractTimetableFromCourses(spectrum, token, courses, occByCourse);
          const next: MayaTimetable = { slots, syncedAt: new Date().toISOString() };
          await store.writeMaya(next);
          return next;
        });
        sendOk<MayaTimetable>(res, timetable);
        return;
      }

      if (pathname === "/api/attendance" && method === "GET") {
        const responseData = await withSessionRefresh(store, spectrum, async (token) => {
          const courses = await store.readCourses();
          const checkedAt = new Date().toISOString();
          const results = await scanOpenAttendance(token, courses, checkedAt);
          return { results, checkedAt };
        });
        sendOk<AttendanceCheckResponse>(res, responseData);
        return;
      }

      if (pathname === "/api/tasks" && method === "GET") {
        const responseData = await withSessionRefresh(store, spectrum, async (token) => {
          const { sesskey } = await spectrum.fetchDashboard(token);
          if (!sesskey) {
            throw new AppError("PARSE_ERROR", "Could not read SPeCTRUM session key for timeline", 502);
          }
          const ajaxJson = await spectrum.fetchUpcomingTasksAjax(token, sesskey);
          const rawTasks = parseUpcomingTasks(ajaxJson);

          const occByCourse = new Map<string, Set<string>>();
          const addOccs = (code: string | null, occs: string[]) => {
            if (!code || occs.length === 0) return;
            let set = occByCourse.get(code);
            if (!set) {
              set = new Set<string>();
              occByCourse.set(code, set);
            }
            for (const occ of occs) {
              const norm = normalizeOcc(occ);
              if (norm && norm !== "ALL") set.add(norm);
            }
          };

          const [maya, savedCourses, auth] = await Promise.all([
            store.readMaya(),
            store.readCourses(),
            store.readSessionAuth()
          ]);
          for (const slot of maya.slots) {
            addOccs(slot.courseCode.trim().toUpperCase(), [slot.occ]);
          }
          for (const c of savedCourses) {
            addOccs(extractCourseCode(c.courseName), extractOccTokens(c.courseName));
          }

          if (auth?.mobileToken && typeof auth.userId === "number") {
            const missingCourseIds = new Map<number, string>();
            for (const t of rawTasks) {
              if (!t.courseUrl) continue;
              const code = extractCourseCode(t.courseName) ?? extractCourseCode(t.name);
              if (!code || (occByCourse.get(code)?.size ?? 0) > 0) continue;
              try {
                const cid = Number(new URL(t.courseUrl).searchParams.get("id"));
                if (Number.isInteger(cid) && cid > 0) missingCourseIds.set(cid, code);
              } catch {
                // ignore invalid courseUrl
              }
            }
            if (missingCourseIds.size > 0) {
              const groupsByCourse = await spectrum.fetchUserCourseGroups(
                auth.mobileToken,
                auth.userId,
                [...missingCourseIds.keys()]
              );
              for (const [cid, groupNames] of groupsByCourse.entries()) {
                addOccs(missingCourseIds.get(cid) ?? null, extractOccsFromGroupNames(groupNames));
              }
            }
          }

          return {
            tasks: filterTasksByOccMap(rawTasks, occByCourse),
            fetchedAt: new Date().toISOString()
          };
        });
        sendOk<TasksResponse>(res, responseData);
        return;
      }

      if (pathname === "/api/updates" && method === "GET") {
        const state = await store.readUpdatesState();
        sendOk<CourseUpdatesResponse>(res, {
          baselineComplete: state.baselineComplete,
          recentUpdates: state.recentUpdates,
          lastCheckedAt: state.lastCheckedAt
        });
        return;
      }

      if (pathname === "/api/updates/check" && method === "POST") {
        const body = (await readJsonBody(req).catch(() => ({}))) as { reset?: unknown };
        const summary = await runCourseUpdatesCheck({ reset: body?.reset === true });
        sendOk<CourseUpdatesCheckResponse>(res, summary);
        return;
      }

      if (pathname === "/api/attendance/submit" && method === "POST") {
        const body = (await readJsonBody(req)) as Partial<SubmitAttendanceRequest>;
        const outcome = await withSessionRefresh(store, spectrum, (token) =>
          submitAttendanceSession(spectrum, token, {
            submitUrl: typeof body.submitUrl === "string" ? body.submitUrl : "",
            statusId: typeof body.statusId === "string" ? body.statusId : "",
            password: typeof body.password === "string" ? body.password : ""
          })
        );
        sendOk<SubmitAttendanceResponse>(res, outcome);
        return;
      }

      if (pathname.startsWith("/api/")) {
        throw new AppError("VALIDATION_ERROR", `Endpoint not found: ${method} ${pathname}`, 404);
      }

      if (method === "GET") {
        const served = await serveStatic(res, clientDistDir, pathname);
        if (served) return;
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    } catch (err) {
      sendError(res, err);
    }
  };
}

export function createServer(options: ServerOptions = {}): http.Server {
  return http.createServer(createRequestHandler(options));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 3001;
  const server = createServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(`SPeCTRUM proxy listening at http://127.0.0.1:${port}`);
  });
}
