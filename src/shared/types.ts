export type ApiErrorCode =
  | "UNAUTHORIZED"
  | "SESSION_MISSING"
  | "SESSION_EXPIRED"
  | "VALIDATION_ERROR"
  | "PARSE_ERROR"
  | "SUBMIT_REJECTED"
  | "UPSTREAM_ERROR";

export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: ApiErrorCode; message: string; detail?: string } };

export interface SessionStatus {
  configured: boolean;
  valid: boolean;
  checkedAt: string | null;
  mobileTokenConfigured?: boolean;
  autoRefreshReady?: boolean;
}

export interface CourseEntry {
  id: string;
  courseName: string;
  courseUrl?: string;
  attendanceUrl: string;
  source: "synced" | "manual";
  lastSyncedAt?: string;
}

export interface AttendanceStatusOption {
  id: string;
  label: string;
}

export interface OpenSession {
  sessionId: string;
  submitUrl: string;
  description: string;
  dateLabel: string;
  statusOptions: AttendanceStatusOption[];
  requiresPassword: boolean;
}

export interface CourseAttendanceResult {
  course: CourseEntry;
  openSessions: OpenSession[];
  warning?: string;
  checkedAt: string;
}

export interface AttendanceCheckResponse {
  results: CourseAttendanceResult[];
  checkedAt: string;
}

export interface SubmitAttendanceRequest {
  submitUrl: string;
  statusId: string;
  password?: string;
}

export interface SubmitAttendanceResponse {
  submitted: true;
  recordedStatus: string;
}

export interface SyncCoursesResponse {
  courses: CourseEntry[];
  warnings: string[];
  filteredOut?: CourseEntry[];
  detectedOccs?: Record<string, string[]>;
}

export interface AuthStatus {
  authRequired: boolean;
  authenticated: boolean;
}

export interface WebhookStatus {
  configured: boolean;
  maskedUrl: string | null;
  lastNotifiedAt: string | null;
}

export interface AutoAttendRecord {
  courseName: string;
  attendanceUrl: string;
  sessionId: string;
  dateLabel: string;
  description: string;
  status: "submitted" | "failed" | "skipped_password";
  recordedStatus?: string;
  error?: string;
  at: string;
}

export interface AutoAttendConfig {
  enabled: boolean;
  updatedAt: string | null;
  lastRunAt: string | null;
  recentRuns: AutoAttendRecord[];
}

export interface NotifyCheckResponse {
  checkedCourses: number;
  openSessionsFound: number;
  autoSubmitted: number;
  autoFailed: number;
  skippedPassword: number;
  alertsSent: number;
  expiredAlertSent: boolean;
  warnings: string[];
  checkedAt: string;
}

export interface UpcomingTask {
  id: string;
  name: string;
  courseName: string;
  courseUrl?: string;
  activityName: string;
  dueAt: string;
  overdue: boolean;
  url: string;
}

export interface TasksResponse {
  tasks: UpcomingTask[];
  fetchedAt: string;
}

export type DayOfWeek = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";

export interface MayaTimetableSlot {
  id: string;
  courseCode: string;
  courseName?: string;
  occ: string;
  day: DayOfWeek;
  startTime: string;
  endTime: string;
  activityType?: string;
  location?: string;
  lecturer?: string;
}

export interface MayaTimetable {
  slots: MayaTimetableSlot[];
  syncedAt: string | null;
}

export interface RemoteLoginStatus {
  available: boolean;
}

export interface RemoteLoginStartResponse {
  sessionId: string;
  liveViewUrl: string;
}

export interface RemoteLoginPollResponse {
  status: "pending" | "connected" | "expired";
  session?: SessionStatus;
}

export interface RemoteMayaPollResponse {
  status: "pending" | "connected" | "expired";
  timetable?: MayaTimetable;
}

export interface CourseUpdateItem {
  id: string;
  type: "file" | "announcement";
  title: string;
  courseName: string;
  url: string;
  description?: string;
  detectedAt: string;
}

export interface CourseUpdatesResponse {
  baselineComplete: boolean;
  recentUpdates: CourseUpdateItem[];
  lastCheckedAt: string | null;
}

export interface CourseUpdatesCheckResponse {
  checkedCourses: number;
  newFiles: number;
  newAnnouncements: number;
  baselineInitialized: boolean;
  alertsSent: number;
  warnings: string[];
  recentUpdates: CourseUpdateItem[];
  checkedAt: string;
}
