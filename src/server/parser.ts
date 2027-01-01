// shortcut: provisional Moodle 4.x mod_attendance selectors, update after live spectrum.um.edu.my HTML capture
import crypto from "node:crypto";
import * as cheerio from "cheerio";
import type {
  ApiErrorCode,
  AttendanceStatusOption,
  CourseEntry,
  DayOfWeek,
  MayaTimetableSlot,
  UpcomingTask
} from "../shared/types.js";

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

export function extractCourseCode(text: string): string | null {
  const match = /\b([A-Z]{2,4}\d{4})\b/i.exec(text);
  return match?.[1] ? match[1].toUpperCase() : null;
}

export function normalizeOcc(raw: string): string {
  const trimmed = raw.trim().toUpperCase();
  return trimmed.replace(/^0+(?=\d)/, "");
}

export function extractOccTokens(text: string): string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];
  const regex =
    /\b(?:occ(?:urrence)?(?:\s*\/\s*group)?|group)\s*[:#-]?\s*([0-9]+[A-Za-z]?(?:\s*(?:&|,|\/|\band\b)\s*(?:occ\s*)?[0-9]+[A-Za-z]?)*)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const group = match[1] ?? "";
    for (const part of group.split(/\s*(?:&|,|\/|\band\b)\s*/i)) {
      const cleaned = part.replace(/^occ\s*/i, "");
      const norm = normalizeOcc(cleaned);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        tokens.push(norm);
      }
    }
  }
  return tokens;
}

const MINOR_WORDS = new Set(["of", "and", "in", "for", "to", "the", "at", "on"]);
const ROMAN_NUMERALS = new Set(["I", "II", "III", "IV", "V", "VI"]);

export function extractCourseTitle(courseName: string): string | undefined {
  const beforeDash = courseName.split("—")[0] ?? courseName;
  const stripped = beforeDash.replace(/^\s*[A-Z]{2,4}\d{4}\s*[-:]?\s*/i, "").trim();
  if (!stripped) return undefined;
  const isAllCaps = stripped === stripped.toUpperCase() && /[A-Z]/.test(stripped);
  if (!isAllCaps) return stripped;
  return stripped
    .split(/\s+/)
    .map((word, idx) => {
      if (ROMAN_NUMERALS.has(word)) return word;
      if (word.includes("@")) return word;
      const lower = word.toLowerCase();
      if (idx > 0 && MINOR_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

export function filterCoursesByOccMap(
  syncedCourses: CourseEntry[],
  occByCourse: Map<string, Set<string>>
): { kept: CourseEntry[]; filteredOut: CourseEntry[] } {
  if (occByCourse.size === 0) {
    return { kept: syncedCourses, filteredOut: [] };
  }

  const kept: CourseEntry[] = [];
  const filteredOut: CourseEntry[] = [];

  for (const course of syncedCourses) {
    const code = extractCourseCode(course.courseName);
    if (!code) {
      filteredOut.push(course);
      continue;
    }
    const allowedOccs = occByCourse.get(code);
    if (!allowedOccs) {
      filteredOut.push(course);
      continue;
    }
    const occTokens = extractOccTokens(course.courseName);
    if (occTokens.length === 0 || allowedOccs.size === 0 || occTokens.some((token) => allowedOccs.has(token))) {
      kept.push(course);
    } else {
      filteredOut.push(course);
    }
  }

  return { kept, filteredOut };
}

export function filterTasksByOccMap(
  tasks: UpcomingTask[],
  occByCourse: Map<string, Set<string>>
): UpcomingTask[] {
  if (occByCourse.size === 0) {
    return tasks;
  }
  return tasks.filter((task) => {
    const occTokens = extractOccTokens(task.name);
    if (occTokens.length === 0) return true;
    const code = extractCourseCode(task.courseName) ?? extractCourseCode(task.name);
    if (!code) return true;
    const allowedOccs = occByCourse.get(code);
    if (!allowedOccs || allowedOccs.size === 0) return true;
    return occTokens.some((token) => allowedOccs.has(token));
  });
}

export function filterCoursesByMaya(
  syncedCourses: CourseEntry[],
  slots: MayaTimetableSlot[]
): { kept: CourseEntry[]; filteredOut: CourseEntry[] } {
  if (slots.length === 0) {
    return { kept: syncedCourses, filteredOut: [] };
  }

  const byCourse = new Map<string, Set<string>>();
  for (const slot of slots) {
    const code = slot.courseCode.trim().toUpperCase();
    if (!code) continue;
    let occs = byCourse.get(code);
    if (!occs) {
      occs = new Set<string>();
      byCourse.set(code, occs);
    }
    const normOcc = normalizeOcc(slot.occ);
    if (normOcc) occs.add(normOcc);
  }

  return filterCoursesByOccMap(syncedCourses, byCourse);
}

export function parseMobileLaunchToken(
  locationOrHtml: string
): { mobileToken: string; privateToken?: string } | null {
  const match = /moodlemobile:\/\/token=([A-Za-z0-9+/=_%-]+)/i.exec(locationOrHtml);
  if (!match?.[1]) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(decodeURIComponent(match[1]), "base64").toString("utf8");
  } catch {
    return null;
  }
  const parts = decoded.split(":::");
  const mobileToken = parts[1]?.trim() ?? "";
  if (!mobileToken) return null;
  const privateToken = parts[2]?.trim() || undefined;
  return { mobileToken, privateToken };
}

function to24Hour(hourRaw: string, minRaw: string, meridiem?: string): string {
  let hour = Number(hourRaw);
  const minute = Number(minRaw);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute < 0 || minute > 59) {
    return "";
  }
  if (meridiem) {
    const m = meridiem.toLowerCase();
    if (m === "pm" && hour < 12) hour += 12;
    if (m === "am" && hour === 12) hour = 0;
  }
  if (hour < 0 || hour > 23) return "";
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const WEEKDAY_NAMES: DayOfWeek[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_MAP: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11
};

function extractDayFromText(text: string): DayOfWeek | null {
  const dayMatch = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?\b/i.exec(text);
  if (dayMatch?.[1]) {
    const raw = dayMatch[1];
    return (raw.charAt(0).toUpperCase() + raw.slice(1, 3).toLowerCase()) as DayOfWeek;
  }

  const monthMatch =
    /\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{2,4})\b/i.exec(
      text
    );
  if (monthMatch?.[1] && monthMatch[2] && monthMatch[3]) {
    const d = Number(monthMatch[1]);
    const m = MONTH_MAP[monthMatch[2].slice(0, 3).toLowerCase()];
    let y = Number(monthMatch[3]);
    if (y < 100) y += 2000;
    if (m !== undefined && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(y, m, d));
      if (dt.getUTCMonth() === m && dt.getUTCDate() === d) {
        return WEEKDAY_NAMES[dt.getUTCDay()] ?? null;
      }
    }
  }

  const numMatch = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/.exec(text);
  if (numMatch?.[1] && numMatch[2] && numMatch[3]) {
    const d = Number(numMatch[1]);
    const m = Number(numMatch[2]) - 1;
    let y = Number(numMatch[3]);
    if (y < 100) y += 2000;
    if (m >= 0 && m <= 11 && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(y, m, d));
      if (dt.getUTCMonth() === m && dt.getUTCDate() === d) {
        return WEEKDAY_NAMES[dt.getUTCDay()] ?? null;
      }
    }
  }

  return null;
}

function extractTimeRangeFromText(text: string): { startTime: string; endTime: string } | null {
  const timeRangeRe =
    /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(?:-|–|—|\bto\b)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\b/i;
  const timeMatch = timeRangeRe.exec(text);
  if (!timeMatch) return null;

  const hasMinute = Boolean(timeMatch[2] || timeMatch[5]);
  const hasMeridiem = Boolean(timeMatch[3] || timeMatch[6]);
  // Guard against plain date/week ranges like "21 - 27"
  if (!hasMinute && !hasMeridiem) return null;

  const sHourRaw = timeMatch[1] ?? "";
  const sMinRaw = timeMatch[2] ?? "00";
  const eHourRaw = timeMatch[4] ?? "";
  const eMinRaw = timeMatch[5] ?? "00";
  const sMer = timeMatch[3];
  const eMer = timeMatch[6];

  const startMeridiem = sMer || (eMer && Number(sHourRaw) < Number(eHourRaw) ? eMer : undefined);
  let startTime = to24Hour(sHourRaw, sMinRaw, startMeridiem);
  let endTime = to24Hour(eHourRaw, eMinRaw, eMer);
  if (!startTime || !endTime) return null;

  if (!sMer && !eMer) {
    const sh = Number(startTime.slice(0, 2));
    const eh = Number(endTime.slice(0, 2));
    // Handle UM afternoon slots written without AM/PM, e.g. "12:00 - 02:00"
    if (sh >= 8 && eh >= 1 && eh <= 7 && eh < sh) {
      endTime = `${String(eh + 12).padStart(2, "0")}:${endTime.slice(3)}`;
    }
  }

  if (startTime === endTime) return null;
  return { startTime, endTime };
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function dedupeOverlappingSlots(
  slots: Array<MayaTimetableSlot & { _count?: number }>
): MayaTimetableSlot[] {
  const byCourseDay = new Map<string, Array<MayaTimetableSlot & { _count?: number }>>();
  for (const slot of slots) {
    const key = `${slot.courseCode}|${slot.day}`;
    const list = byCourseDay.get(key) ?? [];
    list.push(slot);
    byCourseDay.set(key, list);
  }

  const result: MayaTimetableSlot[] = [];
  for (const group of byCourseDay.values()) {
    const sorted = [...group].sort((a, b) => {
      const countDiff = (b._count ?? 1) - (a._count ?? 1);
      if (countDiff !== 0) return countDiff;
      const durA = timeToMinutes(a.endTime) - timeToMinutes(a.startTime);
      const durB = timeToMinutes(b.endTime) - timeToMinutes(b.startTime);
      return durA - durB;
    });

    const kept: Array<MayaTimetableSlot & { _count?: number }> = [];
    for (const candidate of sorted) {
      const cs = timeToMinutes(candidate.startTime);
      const ce = timeToMinutes(candidate.endTime);
      const overlaps = kept.some((existing) => {
        const es = timeToMinutes(existing.startTime);
        const ee = timeToMinutes(existing.endTime);
        return cs < ee && es < ce;
      });
      if (!overlaps) {
        kept.push(candidate);
      }
    }

    for (const item of kept) {
      const { _count: _ignored, ...clean } = item;
      result.push(clean);
    }
  }

  const dayOrder: Record<DayOfWeek, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  result.sort((a, b) => dayOrder[a.day] - dayOrder[b.day] || a.startTime.localeCompare(b.startTime));
  return result;
}

export function parseAttendanceSchedule(
  html: string,
  courseName: string,
  defaultOcc?: string
): MayaTimetableSlot[] {
  const courseCode = extractCourseCode(courseName);
  if (!courseCode) return [];

  const title = extractCourseTitle(courseName);
  const occ = extractOccTokens(courseName)[0] ?? (defaultOcc ? normalizeOcc(defaultOcc) : "All");
  const defaultType = /\b(Lecture|Tutorial|Lab|Practical|Seminar)\b/i.exec(courseName)?.[1];
  const $ = cheerio.load(html);
  const counts = new Map<string, { slot: MayaTimetableSlot; count: number }>();

  $("table tr").each((_, row) => {
    const rowText = $(row)
      .find("td, th")
      .toArray()
      .map((cell) => $(cell).text().replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" ");
    if (!rowText) return;
    const day = extractDayFromText(rowText);
    const range = extractTimeRangeFromText(rowText);
    if (!day || !range) return;

    const id = `${courseCode}|${day}|${range.startTime}|${range.endTime}`;
    const existing = counts.get(id);
    if (existing) {
      existing.count++;
      return;
    }

    const rowType = /\b(Lecture|Tutorial|Lab|Practical|Seminar)\b/i.exec(rowText)?.[1];
    counts.set(id, {
      count: 1,
      slot: {
        id,
        courseCode,
        ...(title ? { courseName: title } : {}),
        occ,
        day,
        startTime: range.startTime,
        endTime: range.endTime,
        activityType: rowType ?? defaultType
      }
    });
  });

  if (counts.size > 0) {
    const entries = [...counts.values()];
    const maxCount = Math.max(...entries.map((e) => e.count));
    const recurringDays = new Set(entries.filter((e) => e.count >= 2).map((e) => e.slot.day));
    const filtered =
      maxCount >= 2
        ? entries.filter((e) => {
            if (e.count >= 2) return true;
            const dur = timeToMinutes(e.slot.endTime) - timeToMinutes(e.slot.startTime);
            return !recurringDays.has(e.slot.day) && dur <= 240;
          })
        : entries;
    return dedupeOverlappingSlots(filtered.map((e) => ({ ...e.slot, _count: e.count })));
  }

  const titleDay = extractDayFromText(courseName);
  const titleRange = extractTimeRangeFromText(courseName);
  if (titleDay && titleRange) {
    return [
      {
        id: `${courseCode}|${titleDay}|${titleRange.startTime}|${titleRange.endTime}`,
        courseCode,
        ...(title ? { courseName: title } : {}),
        occ,
        day: titleDay,
        startTime: titleRange.startTime,
        endTime: titleRange.endTime,
        activityType: defaultType
      }
    ];
  }

  return [];
}

const ANNOUNCEMENT_KEYWORD_RE = /announc|pengum|news/i;

export function isAnnouncementForumTitle(title: string): boolean {
  return ANNOUNCEMENT_KEYWORD_RE.test(title);
}

export function canonicalDiscussionUrl(rawHref: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(rawHref, baseUrl);
    if (resolved.origin !== SPECTRUM_ORIGIN || !resolved.pathname.includes("/mod/forum/discuss.php")) {
      return null;
    }
    const id = resolved.searchParams.get("d");
    if (!id || !/^\d+$/.test(id)) return null;
    return `${resolved.origin}${resolved.pathname}?d=${id}`;
  } catch {
    return null;
  }
}

function cleanLinkTitle($: cheerio.CheerioAPI, el: Parameters<cheerio.CheerioAPI>[0], fallbackUrl: string): string {
  const clone = $(el).find(".instancename").first().clone();
  if (clone.length > 0) {
    clone.children(".accesshide").remove();
    const text = clone.text().replace(/\s+/g, " ").trim();
    if (text) return text;
  }
  const direct = $(el).text().replace(/\s+/g, " ").trim();
  if (direct) return direct;
  try {
    const lastSeg = new URL(fallbackUrl).pathname.split("/").pop() ?? "";
    return decodeURIComponent(lastSeg).trim();
  } catch {
    return "";
  }
}

export function parseCourseMaterials(
  html: string,
  baseUrl: string
): {
  resources: Array<{ title: string; url: string }>;
  folderUrls: string[];
  forumUrls: string[];
  sectionUrls: string[];
} {
  const $ = cheerio.load(html);
  const resourceSeen = new Set<string>();
  const folderSeen = new Set<string>();
  const forumSeen = new Set<string>();
  const sectionSeen = new Set<string>();

  const resources: Array<{ title: string; url: string }> = [];
  const folderUrls: string[] = [];
  const forumUrls: string[] = [];
  const sectionUrls: string[] = [];

  let normalizedBase = baseUrl;
  try {
    const b = new URL(baseUrl);
    b.hash = "";
    normalizedBase = b.href;
  } catch {
    // keep raw
  }

  const resourceSelector =
    'a[href*="/mod/resource/"], a[href*="/mod/folder/"], a[href*="/mod/assign/"], a[href*="/pluginfile.php/"]';
  $(resourceSelector).each((_, el) => {
    const rawHref = $(el).attr("href");
    if (!rawHref) return;
    let resolved: URL;
    try {
      resolved = new URL(rawHref, baseUrl);
    } catch {
      return;
    }
    if (resolved.origin !== SPECTRUM_ORIGIN || resolved.search.includes("action=")) return;
    const href = resolved.href;
    if (resourceSeen.has(href)) return;
    const title = cleanLinkTitle($, el, href);
    if (!title) return;
    resourceSeen.add(href);
    resources.push({ title, url: href });
  });

  $('a[href*="/mod/folder/view.php"]').each((_, el) => {
    const rawHref = $(el).attr("href");
    if (!rawHref) return;
    try {
      const resolved = new URL(rawHref, baseUrl);
      if (resolved.origin !== SPECTRUM_ORIGIN || folderSeen.has(resolved.href)) return;
      folderSeen.add(resolved.href);
      folderUrls.push(resolved.href);
    } catch {
      // ignore invalid URL
    }
  });

  $('a[href*="/mod/forum/view.php"]').each((_, el) => {
    const rawHref = $(el).attr("href");
    if (!rawHref) return;
    const title = cleanLinkTitle($, el, rawHref);
    if (!isAnnouncementForumTitle(title)) return;
    try {
      const resolved = new URL(rawHref, baseUrl);
      if (resolved.origin !== SPECTRUM_ORIGIN || forumSeen.has(resolved.href)) return;
      forumSeen.add(resolved.href);
      forumUrls.push(resolved.href);
    } catch {
      // ignore invalid URL
    }
  });

  $('a[href*="/course/section.php"], a[href*="/course/view.php"][href*="section="]').each((_, el) => {
    const rawHref = $(el).attr("href");
    if (!rawHref) return;
    try {
      const resolved = new URL(rawHref, baseUrl);
      resolved.hash = "";
      if (
        resolved.origin !== SPECTRUM_ORIGIN ||
        resolved.href === normalizedBase ||
        sectionSeen.has(resolved.href)
      ) {
        return;
      }
      sectionSeen.add(resolved.href);
      sectionUrls.push(resolved.href);
    } catch {
      // ignore invalid URL
    }
  });

  return { resources, folderUrls, forumUrls, sectionUrls };
}

export function parseFolderFiles(html: string, baseUrl: string): Array<{ title: string; url: string }> {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const files: Array<{ title: string; url: string }> = [];

  $('a[href*="/pluginfile.php/"]').each((_, el) => {
    const rawHref = $(el).attr("href");
    if (!rawHref) return;
    let resolved: URL;
    try {
      resolved = new URL(rawHref, baseUrl);
    } catch {
      return;
    }
    if (resolved.origin !== SPECTRUM_ORIGIN || resolved.search.includes("action=") || seen.has(resolved.href)) {
      return;
    }
    const title = cleanLinkTitle($, el, resolved.href);
    if (!title) return;
    seen.add(resolved.href);
    files.push({ title, url: resolved.href });
  });

  return files;
}

export function parseForumDiscussions(
  html: string,
  baseUrl: string
): { isAnnouncement: boolean; forumTitle: string; topics: Array<{ title: string; url: string }> } {
  const $ = cheerio.load(html);
  const forumTitle = ($("h1, h2").first().text().trim() || $("title").text().split("|")[0]?.trim() || "Announcements");
  if (!isAnnouncementForumTitle(forumTitle)) {
    return { isAnnouncement: false, forumTitle, topics: [] };
  }
  const seen = new Set<string>();
  const topics: Array<{ title: string; url: string }> = [];

  $('a[href*="/mod/forum/discuss.php"]').each((_, el) => {
    const rawHref = $(el).attr("href");
    const title = $(el).text().replace(/\s+/g, " ").trim();
    if (!rawHref || !title) return;
    const topicUrl = canonicalDiscussionUrl(rawHref, baseUrl);
    if (!topicUrl || seen.has(topicUrl)) return;
    seen.add(topicUrl);
    topics.push({ title, url: topicUrl });
  });

  return { isAnnouncement: true, forumTitle, topics };
}

const SALUTATION_RE =
  /^(dear|hi|hello|assalam|good\s+(morning|afternoon|evening)|attention|reminder|notice)\b/i;

function extractNoticeText(
  $: cheerio.CheerioAPI,
  el: Parameters<cheerio.CheerioAPI>[0]
): { title: string; body: string } | null {
  const clone = $(el).clone();
  clone.find(".accesshide, button, script, style, .activity-actions, .completion-info").remove();
  clone.find("br").replaceWith("\n");

  const lines: string[] = [];
  const blocks = clone.find("p, li, h1, h2, h3, h4, h5, h6").toArray();
  if (blocks.length > 0) {
    for (const block of blocks) {
      const raw = $(block).text();
      for (const part of raw.split("\n")) {
        const cleaned = part.replace(/\s+/g, " ").trim();
        if (cleaned) lines.push(cleaned);
      }
    }
  } else {
    for (const part of clone.text().split("\n")) {
      const cleaned = part.replace(/\s+/g, " ").trim();
      if (cleaned) lines.push(cleaned);
    }
  }

  const fullText = lines.join(" ").trim();
  if (fullText.length < 15) return null;

  const first = lines[0] ?? fullText;
  const second = lines[1];
  let title: string;
  let body: string;

  if (second && SALUTATION_RE.test(first) && first.length <= 40) {
    title = second.slice(0, 100);
    body = fullText.slice(0, 500);
  } else {
    title = first.slice(0, 100);
    const rest = lines.slice(1).join(" ").trim();
    body = (rest || fullText).slice(0, 500);
  }

  return { title, body };
}

export function parseEmbeddedAnnouncements(
  html: string,
  courseUrl: string
): Array<{ id: string; sectionTitle: string; title: string; body: string; url: string }> {
  const $ = cheerio.load(html);
  const items: Array<{ id: string; sectionTitle: string; title: string; body: string; url: string }> = [];
  const seenIds = new Set<string>();
  let coursePath = courseUrl;
  try {
    coursePath = new URL(courseUrl).pathname;
  } catch {
    // keep raw courseUrl
  }

  const pushItem = (item: { id: string; sectionTitle: string; title: string; body: string; url: string }) => {
    if (seenIds.has(item.id)) return;
    seenIds.add(item.id);
    items.push(item);
  };

  $("li.section").each((_, section) => {
    const sectionTitle =
      $(section).find(".sectionname, h3.sectionname, h3").first().text().replace(/\s+/g, " ").trim() ||
      "Course section";
    const sectionId = $(section).attr("id") || sectionTitle;
    let legacyCount = 0;

    if (isAnnouncementForumTitle(sectionTitle)) {
      const paragraphs = $(section).find("p").toArray();
      for (let i = 0; i < paragraphs.length; i++) {
        const p = paragraphs[i];
        if (!p) continue;
        const heading = $(p).find("strong, b").first().text().replace(/\s+/g, " ").trim();
        if (!heading) continue;

        const bodyParts: string[] = [];
        for (let j = i + 1; j < paragraphs.length; j++) {
          const nextP = paragraphs[j];
          if (!nextP) continue;
          if ($(nextP).find("strong, b").length > 0) break;
          const text = $(nextP).text().replace(/\s+/g, " ").trim();
          if (text) bodyParts.push(text);
        }
        const body = bodyParts.join(" ");
        const hash = crypto
          .createHash("sha256")
          .update(JSON.stringify([coursePath, sectionId, heading, body]), "utf8")
          .digest("hex");
        pushItem({
          id: `embedded-announcement:${hash}`,
          sectionTitle,
          title: heading,
          body,
          url: `${courseUrl}#${encodeURIComponent(sectionId)}`
        });
        legacyCount++;
      }
    }

    if (legacyCount > 0) return;

    $(section)
      .find("li.modtype_label")
      .each((_, label) => {
        const contentEl = $(label).find(".contentwithoutlink, .activity-altcontent, .no-overflow").first();
        const target = contentEl.length > 0 ? contentEl[0] : label;
        if (!target) return;
        const extracted = extractNoticeText($, target);
        if (!extracted) return;

        const moduleId = $(label).attr("id")?.trim() || undefined;
        const hash = crypto
          .createHash("sha256")
          .update(JSON.stringify([moduleId || sectionTitle, extracted.title, extracted.body]), "utf8")
          .digest("hex");
        pushItem({
          id: moduleId ? `section-label:${moduleId}:${hash}` : `section-label:${hash}`,
          sectionTitle,
          title: extracted.title,
          body: extracted.body,
          url: `${courseUrl}#${encodeURIComponent(moduleId || sectionId)}`
        });
      });

    const summaryEl = $(section)
      .find(".summarytext, .summary")
      .filter((_, el) => $(el).closest("li.activity").length === 0)
      .first();
    if (summaryEl.length > 0 && summaryEl[0]) {
      const extracted = extractNoticeText($, summaryEl[0]);
      if (extracted) {
        const hash = crypto
          .createHash("sha256")
          .update(JSON.stringify([sectionTitle, extracted.title, extracted.body]), "utf8")
          .digest("hex");
        pushItem({
          id: `section-summary:${hash}`,
          sectionTitle,
          title: extracted.title,
          body: extracted.body,
          url: `${courseUrl}#${encodeURIComponent(sectionId)}`
        });
      }
    }
  });

  return items;
}
