import type {
  ApiResponse,
  AttendanceCheckResponse,
  AuthStatus,
  AutoAttendConfig,
  CourseEntry,
  CourseUpdatesCheckResponse,
  CourseUpdatesResponse,
  MayaTimetable,
  MayaTimetableSlot,
  NotifyCheckResponse,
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
} from "../shared/types";

async function request<T>(url: string, init?: RequestInit): Promise<ApiResponse<T>> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers
      }
    });
    return (await res.json()) as ApiResponse<T>;
  } catch {
    return {
      ok: false,
      error: {
        code: "UPSTREAM_ERROR",
        message: "Cannot reach the server API. Check that the server or deployment is running."
      }
    };
  }
}

export function getAuthStatus(): Promise<ApiResponse<AuthStatus>> {
  return request<AuthStatus>("/api/auth/status");
}

export function login(secret: string): Promise<ApiResponse<AuthStatus>> {
  return request<AuthStatus>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ secret })
  });
}

export function logout(): Promise<ApiResponse<AuthStatus>> {
  return request<AuthStatus>("/api/auth/logout", { method: "POST" });
}

export function getSession(verify = false): Promise<ApiResponse<SessionStatus>> {
  return request<SessionStatus>(verify ? "/api/session?verify=1" : "/api/session");
}

export function saveSession(moodleSession: string): Promise<ApiResponse<SessionStatus>> {
  return request<SessionStatus>("/api/session", {
    method: "PUT",
    body: JSON.stringify({ moodleSession })
  });
}

export function clearSession(): Promise<ApiResponse<SessionStatus>> {
  return request<SessionStatus>("/api/session", { method: "DELETE" });
}

export function getWebhook(): Promise<ApiResponse<WebhookStatus>> {
  return request<WebhookStatus>("/api/webhook");
}

export function saveWebhook(webhookUrl: string): Promise<ApiResponse<WebhookStatus>> {
  return request<WebhookStatus>("/api/webhook", {
    method: "PUT",
    body: JSON.stringify({ webhookUrl })
  });
}

export function clearWebhook(): Promise<ApiResponse<WebhookStatus>> {
  return request<WebhookStatus>("/api/webhook", { method: "DELETE" });
}

export function testWebhook(): Promise<ApiResponse<{ sent: true }>> {
  return request<{ sent: true }>("/api/webhook/test", { method: "POST" });
}

export function runNotifyCheck(): Promise<ApiResponse<NotifyCheckResponse>> {
  return request<NotifyCheckResponse>("/api/notifications/check", { method: "POST" });
}

export function getAutoAttend(): Promise<ApiResponse<AutoAttendConfig>> {
  return request<AutoAttendConfig>("/api/auto-attend");
}

export function saveAutoAttend(enabled: boolean): Promise<ApiResponse<AutoAttendConfig>> {
  return request<AutoAttendConfig>("/api/auto-attend", {
    method: "PUT",
    body: JSON.stringify({ enabled })
  });
}

export function runAutoAttend(): Promise<ApiResponse<NotifyCheckResponse>> {
  return request<NotifyCheckResponse>("/api/auto-attend/run", { method: "POST" });
}

export function getCourses(): Promise<ApiResponse<CourseEntry[]>> {
  return request<CourseEntry[]>("/api/courses");
}

export function syncCourses(): Promise<ApiResponse<SyncCoursesResponse>> {
  return request<SyncCoursesResponse>("/api/courses/sync", { method: "POST" });
}

export function saveCourses(courses: CourseEntry[]): Promise<ApiResponse<CourseEntry[]>> {
  return request<CourseEntry[]>("/api/courses", {
    method: "PUT",
    body: JSON.stringify({ courses })
  });
}

export function getAttendance(): Promise<ApiResponse<AttendanceCheckResponse>> {
  return request<AttendanceCheckResponse>("/api/attendance");
}

export function submitAttendance(
  payload: SubmitAttendanceRequest
): Promise<ApiResponse<SubmitAttendanceResponse>> {
  return request<SubmitAttendanceResponse>("/api/attendance/submit", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function getTasks(): Promise<ApiResponse<TasksResponse>> {
  return request<TasksResponse>("/api/tasks");
}

export function getMaya(): Promise<ApiResponse<MayaTimetable>> {
  return request<MayaTimetable>("/api/maya");
}

export function saveMaya(slots: MayaTimetableSlot[]): Promise<ApiResponse<MayaTimetable>> {
  return request<MayaTimetable>("/api/maya", {
    method: "PUT",
    body: JSON.stringify({ slots })
  });
}

export function clearMaya(): Promise<ApiResponse<MayaTimetable>> {
  return request<MayaTimetable>("/api/maya", { method: "DELETE" });
}

export function syncTimetableFromSpectrum(): Promise<ApiResponse<MayaTimetable>> {
  return request<MayaTimetable>("/api/timetable/sync", { method: "POST" });
}

export function getUpdates(): Promise<ApiResponse<CourseUpdatesResponse>> {
  return request<CourseUpdatesResponse>("/api/updates");
}

export function checkUpdates(reset = false): Promise<ApiResponse<CourseUpdatesCheckResponse>> {
  return request<CourseUpdatesCheckResponse>("/api/updates/check", {
    method: "POST",
    body: JSON.stringify({ reset })
  });
}

export function getRemoteLoginStatus(): Promise<ApiResponse<RemoteLoginStatus>> {
  return request<RemoteLoginStatus>("/api/remote-login/status");
}

export function startRemoteLogin(
  target: "spectrum" | "maya" = "spectrum",
  isMobile?: boolean
): Promise<ApiResponse<RemoteLoginStartResponse>> {
  return request<RemoteLoginStartResponse>("/api/remote-login/start", {
    method: "POST",
    body: JSON.stringify({ target, ...(isMobile ? { isMobile: true } : {}) })
  });
}

export function pollRemoteLogin(sessionId: string): Promise<ApiResponse<RemoteLoginPollResponse>> {
  return request<RemoteLoginPollResponse>("/api/remote-login/poll", {
    method: "POST",
    body: JSON.stringify({ sessionId })
  });
}

export function pollRemoteMaya(sessionId: string): Promise<ApiResponse<RemoteMayaPollResponse>> {
  return request<RemoteMayaPollResponse>("/api/remote-login/maya-poll", {
    method: "POST",
    body: JSON.stringify({ sessionId })
  });
}

export function cancelRemoteLogin(sessionId: string): Promise<ApiResponse<{ released: true }>> {
  return request<{ released: true }>("/api/remote-login/cancel", {
    method: "POST",
    body: JSON.stringify({ sessionId })
  });
}

export function typeRemoteLogin(
  sessionId: string,
  text: string,
  submit = false
): Promise<ApiResponse<{ status: "sent" | "expired" }>> {
  return request<{ status: "sent" | "expired" }>("/api/remote-login/type", {
    method: "POST",
    body: JSON.stringify({ sessionId, text, ...(submit ? { submit: true } : {}) })
  });
}
