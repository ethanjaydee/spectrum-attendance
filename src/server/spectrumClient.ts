import crypto from "node:crypto";
import { AppError, SPECTRUM_ORIGIN, extractSesskey, parseMobileLaunchToken } from "./parser.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const MOODLE_MOBILE_USER_AGENT = "MoodleMobile";
const ALLOWED_PATH_PREFIXES = [
  "/my/",
  "/course/",
  "/lib/ajax/service.php",
  "/mod/attendance/",
  "/mod/folder/",
  "/mod/forum/",
  "/admin/tool/mobile/",
  "/webservice/rest/server.php"
];

export function validateSpectrumUrl(
  rawUrl: string,
  allowedPrefixes: string[] = ALLOWED_PATH_PREFIXES
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid URL format", 400);
  }
  if (parsed.origin !== SPECTRUM_ORIGIN) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Only https://spectrum.um.edu.my URLs are allowed",
      400
    );
  }
  const allowed = allowedPrefixes.some(
    (prefix) => parsed.pathname === prefix || parsed.pathname.startsWith(prefix)
  );
  if (!allowed) {
    throw new AppError("VALIDATION_ERROR", "URL path is not in the SPeCTRUM allowlist", 400);
  }
  return parsed;
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      const item = items[idx] as T;
      results[idx] = await fn(item);
    }
  }

  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

function isLoginRedirect(location: string | null): boolean {
  if (!location) return false;
  return /login\/index\.php|login\.microsoftonline\.com|\/auth\//i.test(location);
}

export interface FetchResult {
  url: string;
  status: number;
  body: string;
}

export function createSpectrumClient(fetchImpl: typeof fetch = fetch) {
  async function sendRequest(
    token: string,
    targetUrl: URL,
    init: { method?: "GET" | "POST"; body?: string; contentType?: string } = {},
    redirectsRemaining = 1
  ): Promise<FetchResult> {
    const headers: Record<string, string> = {
      Cookie: `MoodleSession=${token}`,
      Accept: "text/html,application/json;q=0.9,*/*;q=0.8"
    };
    if (init.contentType) {
      headers["Content-Type"] = init.contentType;
    }

    let response: Response;
    try {
      response = await fetchImpl(targetUrl.href, {
        method: init.method ?? "GET",
        headers,
        body: init.body,
        redirect: "manual",
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Network request failed";
      throw new AppError("UPSTREAM_ERROR", `SPeCTRUM request failed: ${message}`, 502);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (isLoginRedirect(location)) {
        throw new AppError("SESSION_EXPIRED", "SPeCTRUM session expired; paste a fresh MoodleSession cookie", 401);
      }
      if (location) {
        let resolved: URL;
        try {
          resolved = new URL(location, targetUrl.href);
        } catch {
          throw new AppError("UPSTREAM_ERROR", `Invalid HTTP ${response.status} redirect from SPeCTRUM`, 502);
        }
        const safeDest = `${resolved.origin}${resolved.pathname}`;
        if (resolved.origin !== SPECTRUM_ORIGIN) {
          throw new AppError(
            "SESSION_EXPIRED",
            `SPeCTRUM redirected to external host (${safeDest}); session may be expired`,
            401
          );
        }
        const isAllowedPath = ALLOWED_PATH_PREFIXES.some(
          (prefix) => resolved.pathname === prefix || resolved.pathname.startsWith(prefix)
        );
        if (!isAllowedPath) {
          throw new AppError("UPSTREAM_ERROR", `SPeCTRUM redirected to ${resolved.pathname}`, 502);
        }
        if (redirectsRemaining > 0) {
          return sendRequest(token, resolved, { method: "GET" }, redirectsRemaining - 1);
        }
        throw new AppError(
          "UPSTREAM_ERROR",
          `Unexpected HTTP ${response.status} redirect from SPeCTRUM to ${safeDest}`,
          502
        );
      }
      throw new AppError("UPSTREAM_ERROR", `Unexpected HTTP ${response.status} redirect from SPeCTRUM`, 502);
    }

    const body = await response.text();
    if (response.status === 401 || response.status === 403) {
      throw new AppError("SESSION_EXPIRED", "SPeCTRUM rejected the session cookie", 401);
    }
    if (response.status >= 500) {
      throw new AppError("UPSTREAM_ERROR", `SPeCTRUM returned HTTP ${response.status}`, 502);
    }

    return { url: targetUrl.href, status: response.status, body };
  }

  function assertAuthenticatedHtml(html: string): string {
    const { sesskey, authenticated } = extractSesskey(html);
    if (!authenticated) {
      throw new AppError(
        "SESSION_EXPIRED",
        "SPeCTRUM returned an unauthenticated page; paste a fresh MoodleSession cookie",
        401
      );
    }
    return sesskey;
  }

  return {
    async verifySession(token: string): Promise<{ sesskey: string; dashboardHtml: string }> {
      const url = validateSpectrumUrl(`${SPECTRUM_ORIGIN}/my/`, ["/my/"]);
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      const sesskey = assertAuthenticatedHtml(res.body);
      return { sesskey, dashboardHtml: res.body };
    },

    async fetchDashboard(token: string): Promise<{ sesskey: string; html: string }> {
      const url = validateSpectrumUrl(`${SPECTRUM_ORIGIN}/my/`, ["/my/"]);
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      const sesskey = assertAuthenticatedHtml(res.body);
      return { sesskey, html: res.body };
    },

    async fetchEnrolledCoursesAjax(token: string, sesskey: string): Promise<string> {
      const url = validateSpectrumUrl(
        `${SPECTRUM_ORIGIN}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=core_course_get_enrolled_courses_by_timeline_classification`,
        ["/lib/ajax/service.php"]
      );
      const payload = JSON.stringify([
        {
          index: 0,
          methodname: "core_course_get_enrolled_courses_by_timeline_classification",
          args: { offset: 0, limit: 0, classification: "all", sort: "fullname" }
        }
      ]);
      const res = await sendRequest(
        token,
        url,
        { method: "POST", body: payload, contentType: "application/json" },
        0
      );
      return res.body;
    },

    async fetchUpcomingTasksAjax(token: string, sesskey: string): Promise<string> {
      const url = validateSpectrumUrl(
        `${SPECTRUM_ORIGIN}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=core_calendar_get_action_events_by_timesort`,
        ["/lib/ajax/service.php"]
      );
      const payload = JSON.stringify([
        {
          index: 0,
          methodname: "core_calendar_get_action_events_by_timesort",
          args: {
            limitnum: 30,
            timesortfrom: Math.floor(Date.now() / 1000) - 7 * 86400,
            limittononsuspendedevents: true
          }
        }
      ]);
      const res = await sendRequest(
        token,
        url,
        { method: "POST", body: payload, contentType: "application/json" },
        0
      );
      return res.body;
    },

    async fetchCoursePage(token: string, courseUrl: string): Promise<string> {
      const url = validateSpectrumUrl(courseUrl, ["/course/"]);
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      assertAuthenticatedHtml(res.body);
      return res.body;
    },

    async fetchCourseAttendanceIndex(token: string, courseUrl: string): Promise<string> {
      const courseId = new URL(courseUrl).searchParams.get("id");
      if (!courseId || !/^\d+$/.test(courseId)) {
        throw new AppError("VALIDATION_ERROR", "Invalid course ID for attendance index lookup", 400);
      }
      const url = validateSpectrumUrl(
        `${SPECTRUM_ORIGIN}/mod/attendance/index.php?id=${courseId}`,
        ["/mod/attendance/index.php"]
      );
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      assertAuthenticatedHtml(res.body);
      return res.body;
    },

    async fetchAttendancePage(token: string, attendanceUrl: string): Promise<string> {
      const url = validateSpectrumUrl(attendanceUrl, ["/mod/attendance/view.php"]);
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      assertAuthenticatedHtml(res.body);
      return res.body;
    },

    async fetchSubmissionForm(token: string, submitUrl: string): Promise<string> {
      const url = validateSpectrumUrl(submitUrl, ["/mod/attendance/attendance.php"]);
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      assertAuthenticatedHtml(res.body);
      return res.body;
    },

    async postSubmissionForm(
      token: string,
      formActionUrl: string,
      formFields: Record<string, string>
    ): Promise<string> {
      const url = validateSpectrumUrl(formActionUrl, ["/mod/attendance/attendance.php"]);
      const encoded = new URLSearchParams(formFields).toString();
      const res = await sendRequest(
        token,
        url,
        {
          method: "POST",
          body: encoded,
          contentType: "application/x-www-form-urlencoded"
        },
        1
      );
      return res.body;
    },

    async fetchAttendanceAllSessionsPage(token: string, attendanceUrl: string): Promise<string> {
      const url = validateSpectrumUrl(attendanceUrl, ["/mod/attendance/view.php"]);
      url.searchParams.set("view", "5");
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      assertAuthenticatedHtml(res.body);
      return res.body;
    },

    async fetchFolderPage(token: string, folderUrl: string): Promise<string> {
      const url = validateSpectrumUrl(folderUrl, ["/mod/folder/view.php"]);
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      assertAuthenticatedHtml(res.body);
      return res.body;
    },

    async fetchForumPage(token: string, forumUrl: string): Promise<string> {
      const url = validateSpectrumUrl(forumUrl, ["/mod/forum/view.php"]);
      const res = await sendRequest(token, url, { method: "GET" }, 2);
      assertAuthenticatedHtml(res.body);
      return res.body;
    },

    async callMobileWs(
      mobileToken: string,
      wsfunction: string,
      params: Record<string, string | number> = {}
    ): Promise<unknown> {
      const url = validateSpectrumUrl(`${SPECTRUM_ORIGIN}/webservice/rest/server.php`, [
        "/webservice/rest/server.php"
      ]);
      const form = new URLSearchParams({
        wstoken: mobileToken,
        wsfunction,
        moodlewsrestformat: "json"
      });
      for (const [k, v] of Object.entries(params)) {
        form.set(k, String(v));
      }
      const res = await fetchImpl(url.href, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": MOODLE_MOBILE_USER_AGENT
        },
        body: form.toString(),
        redirect: "manual",
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
      });
      if (!res.ok) {
        throw new AppError("UPSTREAM_ERROR", `SPeCTRUM webservice returned HTTP ${res.status}`, 502);
      }
      const payload = (await res.json()) as { exception?: string; errorcode?: string; message?: string };
      if (payload && typeof payload === "object" && payload.exception) {
        if (payload.errorcode === "invalidtoken" || payload.errorcode === "accessexception") {
          throw new AppError("SESSION_EXPIRED", "SPeCTRUM mobile token expired or was rejected", 401);
        }
        throw new AppError("UPSTREAM_ERROR", payload.message ?? "SPeCTRUM webservice error", 502);
      }
      return payload;
    },

    async exchangeMobileToken(
      moodleSession: string
    ): Promise<{ mobileToken: string; privateToken?: string; userId?: number } | null> {
      try {
        const passport = crypto.randomBytes(16).toString("hex");
        const url = validateSpectrumUrl(
          `${SPECTRUM_ORIGIN}/admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=${passport}`,
          ["/admin/tool/mobile/"]
        );
        const res = await fetchImpl(url.href, {
          method: "GET",
          headers: {
            Cookie: `MoodleSession=${moodleSession}`,
            "User-Agent": MOODLE_MOBILE_USER_AGENT
          },
          redirect: "manual",
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
        });
        const location = res.headers.get("location") ?? "";
        const parsed = parseMobileLaunchToken(location || (await res.text()));
        if (!parsed) return null;
        let userId: number | undefined;
        try {
          const info = (await this.callMobileWs(
            parsed.mobileToken,
            "core_webservice_get_site_info"
          )) as { userid?: number };
          if (typeof info?.userid === "number") userId = info.userid;
        } catch {
          // still return token even if site info call fails
        }
        return { mobileToken: parsed.mobileToken, privateToken: parsed.privateToken, userId };
      } catch {
        return null;
      }
    },

    async refreshMoodleSessionFromMobileToken(
      mobileToken: string,
      privateToken: string,
      userId: number
    ): Promise<string | null> {
      try {
        const result = (await this.callMobileWs(mobileToken, "tool_mobile_get_autologin_key", {
          privatetoken: privateToken
        })) as { key?: string; autologinurl?: string };
        if (!result?.key || !result?.autologinurl) {
          console.warn("[spectrum] mobile session refresh failed: missing autologin key or url");
          return null;
        }
        const autoUrl = validateSpectrumUrl(result.autologinurl, ["/admin/tool/mobile/"]);
        autoUrl.searchParams.set("userid", String(userId));
        autoUrl.searchParams.set("key", result.key);
        const res = await fetchImpl(autoUrl.href, {
          method: "GET",
          headers: { "User-Agent": MOODLE_MOBILE_USER_AGENT },
          redirect: "manual",
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
        });
        const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
        const cookies = typeof getSetCookie === "function"
          ? getSetCookie.call(res.headers)
          : [res.headers.get("set-cookie") ?? ""];
        for (const header of cookies) {
          const match = /MoodleSession=([^;\s]+)/.exec(header);
          if (match?.[1]) return match[1];
        }
        console.warn(`[spectrum] mobile session refresh failed: no MoodleSession cookie (HTTP ${res.status})`);
        return null;
      } catch (err) {
        console.warn(
          "[spectrum] mobile session refresh failed:",
          err instanceof Error ? err.message : "unknown error"
        );
        return null;
      }
    },

    async fetchUserCourseGroups(
      mobileToken: string,
      userId: number,
      courseIds: number[]
    ): Promise<Map<number, string[]>> {
      const groupsByCourse = new Map<number, string[]>();
      await mapWithConcurrency(courseIds, 3, async (courseId) => {
        try {
          const payload = (await this.callMobileWs(
            mobileToken,
            "core_group_get_course_user_groups",
            { courseid: courseId, userid: userId }
          )) as { groups?: Array<{ name?: string }> };
          const names = (payload?.groups ?? [])
            .map((g) => (typeof g.name === "string" ? g.name.trim() : ""))
            .filter(Boolean);
          if (names.length > 0) {
            groupsByCourse.set(courseId, names);
          }
        } catch {
          // ignore per-course group lookup failures
        }
      });
      return groupsByCourse;
    }
  };
}

export type SpectrumClient = ReturnType<typeof createSpectrumClient>;
