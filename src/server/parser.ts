// shortcut: provisional Moodle 4.x mod_attendance selectors, update after live spectrum.um.edu.my HTML capture
import * as cheerio from "cheerio";
import type { ApiErrorCode, AttendanceStatusOption, CourseEntry, DayOfWeek, TimetableSlot, UpcomingTask } from "../shared/types.js";

export const SPECTRUM_ORIGIN = "https://spectrum.um.edu.my";

export class AppError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly statusCode = 400,
    public readonly detail?: string
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function extractSesskey(html: string): { sesskey: string; authenticated: boolean } {
  const $ = cheerio.load(html);
  const isLoginForm =
    $('form#login, form[action*="login/index.php"], input[name="password"]').length > 0 &&
    $('a[href*="logout.php"], [data-userid], .usermenu').length === 0;

  if (isLoginForm) {
    return { sesskey: "", authenticated: false };
  }

  const jsonMatch = html.match(/"sesskey"\s*:\s*"([A-Za-z0-9]+)"/);
  const inputVal = $('input[name="sesskey"]').first().attr("value")?.trim();
  const hrefMatch = $('a[href*="sesskey="]').first().attr("href")?.match(/[?&]sesskey=([A-Za-z0-9]+)/);
  const sesskey = jsonMatch?.[1] ?? inputVal ?? hrefMatch?.[1] ?? "";

  const hasAuthMarker =
    Boolean(sesskey) &&
    ($('a[href*="logout.php"]').length > 0 ||
      $('.usermenu').length > 0 ||
      /M\.cfg\s*=/.test(html) ||
      $('form[action*="attendance.php"]').length > 0);

  return { sesskey, authenticated: hasAuthMarker };
}

function normalizeCourseUrl(rawHref: string): string | null {
  try {
    const resolved = new URL(rawHref, SPECTRUM_ORIGIN);
    if (resolved.origin !== SPECTRUM_ORIGIN || resolved.pathname !== "/course/view.php") {
      return null;
    }
    const id = resolved.searchParams.get("id");
    if (!id || !/^\d+$/.test(id)) {
      return null;
    }
    return `${SPECTRUM_ORIGIN}/course/view.php?id=${id}`;
  } catch {
    return null;
  }
}

export function parseEnrolledCourses(
  htmlOrAjaxJson: string
): Array<{ courseName: string; courseUrl: string }> {
  const seen = new Set<string>();
  const results: Array<{ courseName: string; courseUrl: string }> = [];

  const pushCourse = (name: string, rawUrl: string) => {
    const courseUrl = normalizeCourseUrl(rawUrl);
    const courseName = name.replace(/\s+/g, " ").trim();
    if (!courseUrl || !courseName || seen.has(courseUrl)) {
      return;
    }
    seen.add(courseUrl);
    results.push({ courseName, courseUrl });
  };

  const trimmed = htmlOrAjaxJson.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const payload = JSON.parse(trimmed) as unknown;
      const items = Array.isArray(payload) ? payload : [payload];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const record = item as {
          error?: boolean;
          data?: { courses?: Array<{ fullname?: string; shortname?: string; viewurl?: string; id?: number }> };
        };
        if (record.error) continue;
        for (const course of record.data?.courses ?? []) {
          const url =
            course.viewurl ?? (course.id ? `${SPECTRUM_ORIGIN}/course/view.php?id=${course.id}` : "");
          const name = course.fullname ?? course.shortname ?? "";
          if (url && name) {
            pushCourse(name, url);
          }
        }
      }
      return results;
    } catch {
      throw new AppError("PARSE_ERROR", "Failed to parse enrolled courses JSON from SPeCTRUM", 502);
    }
  }

  const $ = cheerio.load(htmlOrAjaxJson);
  $('a[href*="/course/view.php?id="]').each((_, el) => {
    const href = $(el).attr("href") ?? "";
    const text = $(el).find(".coursename, .multiline").first().text() || $(el).text();
    const cleaned = text.replace(/^Course name\s*/i, "").trim();
    pushCourse(cleaned, href);
  });

  return results;
}

export function parseCourseAttendanceLinks(
  courseHtml: string,
  courseMeta: { courseName: string; courseUrl: string }
): CourseEntry[] {
  const $ = cheerio.load(courseHtml);
  const seen = new Set<string>();
  const entries: CourseEntry[] = [];
  const now = new Date().toISOString();

  $('a[href*="/mod/attendance/view.php"]').each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    let resolved: URL;
    try {
      resolved = new URL(href, courseMeta.courseUrl);
    } catch {
      return;
    }
    if (resolved.origin !== SPECTRUM_ORIGIN || resolved.pathname !== "/mod/attendance/view.php") {
      return;
    }
    const cmid = resolved.searchParams.get("id");
    if (!cmid || !/^\d+$/.test(cmid)) return;
    const attendanceUrl = `${SPECTRUM_ORIGIN}/mod/attendance/view.php?id=${cmid}`;
    if (seen.has(attendanceUrl)) return;
    seen.add(attendanceUrl);

    const activityName = $(el).find(".instancename").first().clone().children(".accesshide").remove().end().text().trim()
      || $(el).text().replace(/\s+/g, " ").trim();
    const label =
      activityName && activityName.toLowerCase() !== "attendance"
        ? `${courseMeta.courseName} — ${activityName}`
        : courseMeta.courseName;

    entries.push({
      id: `mod-${cmid}`,
      courseName: label,
      courseUrl: courseMeta.courseUrl,
      attendanceUrl,
      source: "synced",
      lastSyncedAt: now
    });
  });

  return entries;
}

export function parseAttendanceTable(
  attendanceHtml: string,
  baseUrl: string
): Array<{ sessionId: string; submitUrl: string; description: string; dateLabel: string }> {
  const $ = cheerio.load(attendanceHtml);
  const sessions: Array<{ sessionId: string; submitUrl: string; description: string; dateLabel: string }> = [];
  const seen = new Set<string>();

  $("table tr").each((_, row) => {
    const submitLink = $(row).find('a[href*="attendance.php"]').filter((__, a) => {
      const href = $(a).attr("href") ?? "";
      return href.includes("sessid=");
    }).first();

    if (submitLink.length === 0) return;

    const rawHref = submitLink.attr("href");
    if (!rawHref) return;

    let resolved: URL;
    try {
      resolved = new URL(rawHref, baseUrl);
    } catch {
      return;
    }
    if (resolved.origin !== SPECTRUM_ORIGIN || !resolved.pathname.startsWith("/mod/attendance/")) {
      return;
    }
    const sessionId = resolved.searchParams.get("sessid") ?? "";
    if (!sessionId || seen.has(resolved.href)) return;
    seen.add(resolved.href);

    const cells = $(row).find("td");
    const dateLabel = cells.eq(0).text().replace(/\s+/g, " ").trim() || "Current session";
    const description = cells.eq(1).text().replace(/\s+/g, " ").trim() || "Attendance session";

    sessions.push({
      sessionId,
      submitUrl: resolved.href,
      description,
      dateLabel
    });
  });

  return sessions;
}

export interface ParsedSubmissionForm {
  actionUrl: string;
  hiddenFields: Record<string, string>;
  statusOptions: AttendanceStatusOption[];
  requiresPassword: boolean;
}

export function parseSubmissionForm(formHtml: string, submitUrl: string): ParsedSubmissionForm {
  const $ = cheerio.load(formHtml);
  const form = $('form:has(input[name="status"]), form[action*="attendance.php"]').first();
  if (form.length === 0) {
    throw new AppError(
      "PARSE_ERROR",
      "Could not find the student attendance submission form on SPeCTRUM",
      502
    );
  }

  const rawAction = form.attr("action") || submitUrl;
  let actionUrl: string;
  try {
    const resolved = new URL(rawAction, submitUrl);
    if (resolved.origin !== SPECTRUM_ORIGIN || !resolved.pathname.startsWith("/mod/attendance/")) {
      throw new Error("Invalid form action origin");
    }
    actionUrl = resolved.href;
  } catch {
    throw new AppError("PARSE_ERROR", "Attendance form action URL is invalid or unexpected", 502);
  }

  const hiddenFields: Record<string, string> = {};
  form.find('input[type="hidden"][name]').each((_, el) => {
    const name = $(el).attr("name");
    if (!name) return;
    hiddenFields[name] = $(el).attr("value") ?? "";
  });

  const submitButton = form.find('input[type="submit"][name], button[type="submit"][name]').first();
  const submitBtnName = submitButton.attr("name");
  if (submitBtnName) {
    hiddenFields[submitBtnName] = submitButton.attr("value") ?? "Save changes";
  }

  const statusOptions: AttendanceStatusOption[] = [];
  form.find('input[type="radio"][name="status"]').each((_, el) => {
    const id = $(el).attr("value")?.trim();
    if (!id) return;
    const inputId = $(el).attr("id");
    const explicitLabel = inputId ? form.find(`label[for="${inputId}"]`).text() : "";
    const parentLabel = $(el).closest("label").text();
    const label = (explicitLabel || parentLabel || $(el).parent().text())
      .replace(/\s+/g, " ")
      .trim();
    statusOptions.push({ id, label: label || `Status ${id}` });
  });

  if (statusOptions.length === 0) {
    throw new AppError("PARSE_ERROR", "No attendance status options found on submission form", 502);
  }

  if (!hiddenFields.sesskey) {
    const fallbackKey = extractSesskey(formHtml).sesskey;
    if (!fallbackKey) {
      throw new AppError("PARSE_ERROR", "Missing Moodle sesskey on attendance submission form", 502);
    }
    hiddenFields.sesskey = fallbackKey;
  }

  const requiresPassword = form.find('input[name="studentpassword"]').length > 0;

  return { actionUrl, hiddenFields, statusOptions, requiresPassword };
}

export function parseSubmissionResult(resultHtml: string): {
  submitted: boolean;
  recordedStatus?: string;
  errorMessage?: string;
} {
  const $ = cheerio.load(resultHtml);

  const errorSelectors = [
    "#id_error_studentpassword",
    ".invalid-feedback",
    ".form-control-feedback.invalid-feedback",
    ".alert-danger",
    ".alert-error",
    ".error"
  ];
  for (const selector of errorSelectors) {
    const text = $(selector)
      .toArray()
      .map((el) => $(el).text().replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" ");
    if (text) {
      return { submitted: false, errorMessage: text };
    }
  }

  const successBanner = $(".alert-success, .notifysuccess")
    .first()
    .text()
    .replace(/\s+/g, " ")
    .trim();
  if (successBanner) {
    return { submitted: true, recordedStatus: successBanner };
  }

  const bodyText = $("body").text().replace(/\s+/g, " ");
  if (/your attendance in this session has been recorded/i.test(bodyText)) {
    return { submitted: true, recordedStatus: "Your attendance in this session has been recorded." };
  }

  const selfRecordedCell = $("table td")
    .toArray()
    .map((el) => $(el).text().replace(/\s+/g, " ").trim())
    .find((t) => /self-recorded/i.test(t));
  if (selfRecordedCell) {
    return { submitted: true, recordedStatus: selfRecordedCell };
  }

  return {
    submitted: false,
    errorMessage: "Could not confirm attendance submission from SPeCTRUM response"
  };
}

// shortcut: provisional Moodle 4.x timeline AJAX shape (core_calendar_get_action_events_by_timesort), verify against live SPeCTRUM response if empty
export function parseUpcomingTasks(ajaxJson: string): UpcomingTask[] {
  let payload: unknown;
  try {
    payload = JSON.parse(ajaxJson);
  } catch {
    throw new AppError("PARSE_ERROR", "Failed to parse upcoming tasks JSON from SPeCTRUM", 502);
  }

  const items = Array.isArray(payload) ? payload : [payload];
  const seen = new Set<string>();
  const tasks: UpcomingTask[] = [];
  const nowMs = Date.now();

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const record = item as {
      error?: boolean;
      data?: {
        events?: Array<{
          id?: number | string;
          name?: string;
          activityname?: string;
          activitystr?: string;
          modulename?: string;
          timesort?: number;
          timestart?: number;
          overdue?: boolean;
          url?: string;
          action?: { url?: string };
          course?: { fullname?: string; shortname?: string; viewurl?: string; id?: number };
        }>;
      };
    };
    if (record.error) continue;

    for (const ev of record.data?.events ?? []) {
      const id = ev.id !== undefined ? String(ev.id) : "";
      const name = (ev.name ?? ev.activityname ?? "").replace(/\s+/g, " ").trim();
      const ts = typeof ev.timesort === "number" ? ev.timesort : ev.timestart;
      if (!id || !name || typeof ts !== "number" || !Number.isFinite(ts) || seen.has(id)) continue;
      seen.add(id);

      const courseUrlRaw =
        ev.course?.viewurl ??
        (ev.course?.id ? `${SPECTRUM_ORIGIN}/course/view.php?id=${ev.course.id}` : "");
      const courseUrl = courseUrlRaw ? normalizeCourseUrl(courseUrlRaw) ?? undefined : undefined;
      const courseName = (ev.course?.fullname ?? ev.course?.shortname ?? "Course")
        .replace(/\s+/g, " ")
        .trim();

      const candidateUrl = ev.action?.url ?? ev.url ?? "";
      let safeUrl = courseUrl ?? `${SPECTRUM_ORIGIN}/my/`;
      if (candidateUrl) {
        try {
          const parsed = new URL(candidateUrl, SPECTRUM_ORIGIN);
          if (parsed.origin === SPECTRUM_ORIGIN) {
            safeUrl = parsed.href;
          }
        } catch {
          // keep fallback safeUrl
        }
      }

      const activityName = (ev.modulename ?? ev.activitystr ?? "Activity").trim() || "Activity";
      const dueMs = ts * 1000;
      tasks.push({
        id,
        name,
        courseName,
        courseUrl,
        activityName,
        dueAt: new Date(dueMs).toISOString(),
        overdue: Boolean(ev.overdue) || dueMs < nowMs,
        url: safeUrl
      });
    }
  }

  tasks.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  return tasks;
}

const MYT_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kuala_Lumpur",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false
});

const WEEKDAYS = new Set<DayOfWeek>(["Mon", "Tue", "Wed", "Thu", "Fri"]);

function formatMytParts(unixSeconds: number): { day: string; time: string } {
  const parts = MYT_FORMATTER.formatToParts(new Date(unixSeconds * 1000));
  const day = parts.find((p) => p.type === "weekday")?.value ?? "";
  let hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  if (hour === "24") hour = "00";
  return { day, time: `${hour}:${minute}` };
}

function decodeHtmlEntities(raw: string): string {
  return cheerio.load(`<span>${raw}</span>`)("span").text().replace(/\s+/g, " ").trim();
}

export function parseTimetableFromCalendar(ajaxJson: string): TimetableSlot[] {
  let payload: unknown;
  try {
    payload = JSON.parse(ajaxJson);
  } catch {
    throw new AppError("PARSE_ERROR", "Failed to parse SPeCTRUM calendar JSON", 502);
  }

  const items = Array.isArray(payload) ? payload : [payload];
  const seen = new Set<string>();
  const slots: TimetableSlot[] = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const record = item as {
      error?: boolean;
      data?: {
        weeks?: Array<{
          days?: Array<{
            events?: Array<{
              id?: number | string;
              name?: string;
              modulename?: string;
              timestart?: number;
              timeduration?: number;
              course?: { fullname?: string; shortname?: string; viewurl?: string; id?: number };
            }>;
          }>;
        }>;
      };
    };
    if (record.error) continue;

    for (const week of record.data?.weeks ?? []) {
      for (const dayEntry of week.days ?? []) {
        for (const ev of dayEntry.events ?? []) {
          if (ev.modulename !== "attendance") continue;
          if (typeof ev.timestart !== "number" || !Number.isFinite(ev.timestart)) continue;

          const duration = typeof ev.timeduration === "number" && ev.timeduration > 0 ? ev.timeduration : 3600;
          const start = formatMytParts(ev.timestart);
          const end = formatMytParts(ev.timestart + duration);
          if (!WEEKDAYS.has(start.day as DayOfWeek) || start.time >= end.time) continue;

          const courseName = decodeHtmlEntities(
            ev.course?.fullname ?? ev.course?.shortname ?? ev.name ?? ""
          );
          if (!courseName) continue;

          const dedupKey = `${start.day}|${start.time}|${end.time}|${courseName.toLowerCase()}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);

          const rawLabel = ev.name ? decodeHtmlEntities(ev.name) : "";
          const location =
            rawLabel && rawLabel.toLowerCase() !== courseName.toLowerCase()
              ? rawLabel.slice(0, 120)
              : undefined;

          const courseUrlRaw =
            ev.course?.viewurl ??
            (ev.course?.id ? `${SPECTRUM_ORIGIN}/course/view.php?id=${ev.course.id}` : "");
          const courseUrl = courseUrlRaw ? normalizeCourseUrl(courseUrlRaw) ?? undefined : undefined;
          const slug = ev.course?.id
            ? String(ev.course.id)
            : courseName.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 20);

          slots.push({
            id: `sync-${start.day}-${start.time.replace(":", "")}-${end.time.replace(":", "")}-${slug}`,
            day: start.day as DayOfWeek,
            startTime: start.time,
            endTime: end.time,
            courseName: courseName.slice(0, 160),
            location,
            courseUrl,
            source: "synced"
          });
        }
      }
    }
  }

  return slots;
}
