import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type {
  AuthStatus,
  AutoAttendConfig,
  CourseAttendanceResult,
  CourseEntry,
  CourseUpdateItem,
  MayaTimetable,
  MayaTimetableSlot,
  NotifyCheckResponse,
  RemoteLoginStartResponse,
  SessionStatus,
  UpcomingTask,
  WebhookStatus
} from "../shared/types";
import {
  cancelRemoteLogin,
  checkUpdates,
  clearMaya,
  clearSession,
  clearWebhook,
  getAttendance,
  getAuthStatus,
  getAutoAttend,
  getCourses,
  getMaya,
  getRemoteLoginStatus,
  getSession,
  getTasks,
  getUpdates,
  getWebhook,
  login,
  logout,
  pollRemoteLogin,
  pollRemoteMaya,
  runAutoAttend,
  runNotifyCheck,
  saveAutoAttend,
  saveCourses,
  saveMaya,
  saveWebhook,
  startRemoteLogin,
  submitAttendance,
  syncCourses,
  syncTimetableFromSpectrum,
  testWebhook,
  typeRemoteLogin
} from "./api";
import { AttendanceList } from "./components/AttendanceList";
import { AutoAttendPanel } from "./components/AutoAttendPanel";
import { CoursesHub } from "./components/CoursesHub";
import { CourseSyncPanel } from "./components/CourseSyncPanel";
import { BrandMark, IconAlert } from "./components/Icons";
import { LandingPage } from "./components/LandingPage";
import { SessionBar } from "./components/SessionBar";
import { TasksPanel } from "./components/TasksPanel";
import { TimetablePanel } from "./components/TimetablePanel";
import { UpdatesPanel } from "./components/UpdatesPanel";
import { WebhookPanel } from "./components/WebhookPanel";
import styles from "./styles.module.css";

type ViewMode = "overview" | "dashboard";
type DashboardTab = "attendance" | "timetable" | "updates" | "tasks" | "courses";

function readViewFromHash(): ViewMode {
  return window.location.hash === "#dashboard" ? "dashboard" : "overview";
}

export function App() {
  const [view, setView] = useState<ViewMode>(() => readViewFromHash());
  const [activeTab, setActiveTab] = useState<DashboardTab>("attendance");
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [waitingForLogin, setWaitingForLogin] = useState(false);
  const [remoteLoginAvailable, setRemoteLoginAvailable] = useState(false);
  const [remoteSession, setRemoteSession] = useState<
    (RemoteLoginStartResponse & { target: "spectrum" | "maya" }) | null
  >(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteTypeValue, setRemoteTypeValue] = useState("");
  const [remoteTypeSecret, setRemoteTypeSecret] = useState(true);
  const [remoteTypeBusy, setRemoteTypeBusy] = useState(false);
  const [auth, setAuth] = useState<AuthStatus>({ authRequired: false, authenticated: true });
  const [authLoaded, setAuthLoaded] = useState(false);
  const [secretInput, setSecretInput] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [session, setSession] = useState<SessionStatus>({
    configured: false,
    valid: false,
    checkedAt: null
  });
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [courses, setCourses] = useState<CourseEntry[]>([]);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const [filteredOutCourses, setFilteredOutCourses] = useState<CourseEntry[]>([]);
  const [maya, setMaya] = useState<MayaTimetable>({ slots: [], syncedAt: null });
  const [mayaBusy, setMayaBusy] = useState(false);
  const [mayaError, setMayaError] = useState<string | null>(null);
  const [mayaNotice, setMayaNotice] = useState<string | null>(null);
  const [results, setResults] = useState<CourseAttendanceResult[]>([]);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);

  const [tasks, setTasks] = useState<UpcomingTask[]>([]);
  const [tasksFetchedAt, setTasksFetchedAt] = useState<string | null>(null);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [tasksBusy, setTasksBusy] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);

  const [updates, setUpdates] = useState<CourseUpdateItem[]>([]);
  const [updatesBaselineComplete, setUpdatesBaselineComplete] = useState(false);
  const [updatesLastCheckedAt, setUpdatesLastCheckedAt] = useState<string | null>(null);
  const [updatesBusy, setUpdatesBusy] = useState(false);
  const [updatesError, setUpdatesError] = useState<string | null>(null);
  const [updatesNotice, setUpdatesNotice] = useState<string | null>(null);

  const [webhook, setWebhook] = useState<WebhookStatus>({
    configured: false,
    maskedUrl: null,
    lastNotifiedAt: null
  });
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [webhookNotice, setWebhookNotice] = useState<string | null>(null);
  const [notifySummary, setNotifySummary] = useState<NotifyCheckResponse | null>(null);

  const [autoAttend, setAutoAttend] = useState<AutoAttendConfig>({
    enabled: false,
    updatedAt: null,
    lastRunAt: null,
    recentRuns: []
  });
  const [autoAttendBusy, setAutoAttendBusy] = useState(false);
  const [autoAttendError, setAutoAttendError] = useState<string | null>(null);
  const [autoAttendNotice, setAutoAttendNotice] = useState<string | null>(null);
  const [autoAttendSummary, setAutoAttendSummary] = useState<NotifyCheckResponse | null>(null);

  const [sessionBusy, setSessionBusy] = useState(false);
  const [coursesBusy, setCoursesBusy] = useState(false);
  const [attendanceBusy, setAttendanceBusy] = useState(false);

  const [sessionError, setSessionError] = useState<string | null>(null);
  const [coursesError, setCoursesError] = useState<string | null>(null);
  const [attendanceError, setAttendanceError] = useState<string | null>(null);

  const navigate = useCallback((nextView: ViewMode) => {
    setView(nextView);
    const targetHash = nextView === "dashboard" ? "#dashboard" : "#overview";
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onHashChange = () => setView(readViewFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Scroll-linked reading progress hairline on the sticky navbar
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const doc = document.documentElement;
      const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
      const progress = maxScroll > 0 ? Math.min(1, Math.max(0, window.scrollY / maxScroll)) : 0;
      shell.style.setProperty("--scroll-progress", progress.toFixed(4));
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [view]);

  const loadProtectedState = useCallback(async () => {
    const [sessRes, coursesRes, webhookRes, autoRes, mayaRes, remoteRes, updatesRes] = await Promise.all([
      getSession(false),
      getCourses(),
      getWebhook(),
      getAutoAttend(),
      getMaya(),
      getRemoteLoginStatus(),
      getUpdates()
    ]);
    if (sessRes.ok) {
      setSession(sessRes.data);
    } else if (sessRes.error.code === "UNAUTHORIZED") {
      setAuth({ authRequired: true, authenticated: false });
      return;
    } else {
      setSessionError(sessRes.error.message);
    }
    if (coursesRes.ok) setCourses(coursesRes.data);
    else setCoursesError(coursesRes.error.message);
    if (webhookRes.ok) setWebhook(webhookRes.data);
    else setWebhookError(webhookRes.error.message);
    if (autoRes.ok) setAutoAttend(autoRes.data);
    else setAutoAttendError(autoRes.error.message);
    if (mayaRes.ok) setMaya(mayaRes.data);
    else setMayaError(mayaRes.error.message);
    if (remoteRes.ok) setRemoteLoginAvailable(remoteRes.data.available);
    if (updatesRes.ok) {
      setUpdates(updatesRes.data.recentUpdates);
      setUpdatesBaselineComplete(updatesRes.data.baselineComplete);
      setUpdatesLastCheckedAt(updatesRes.data.lastCheckedAt);
    } else {
      setUpdatesError(updatesRes.error.message);
    }
    setSessionLoaded(true);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const authRes = await getAuthStatus();
      if (!active) return;
      if (authRes.ok) {
        setAuth(authRes.data);
        setAuthLoaded(true);
        if (!authRes.data.authRequired || authRes.data.authenticated) {
          await loadProtectedState();
        }
      } else {
        setAuthError(authRes.error.message);
        setAuthLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadProtectedState]);

  const markSessionExpired = useCallback((message: string) => {
    setSession((prev) => ({ ...prev, valid: false, checkedAt: new Date().toISOString() }));
    setSessionError(message);
  }, []);

  async function handleUnlock(e: FormEvent): Promise<void> {
    e.preventDefault();
    const secret = secretInput;
    if (!secret) return;
    setAuthBusy(true);
    setAuthError(null);
    const res = await login(secret);
    setAuthBusy(false);
    if (!res.ok) {
      setAuthError(res.error.message);
      return;
    }
    setSecretInput("");
    setAuth(res.data);
    await loadProtectedState();
  }

  async function handleLock(): Promise<void> {
    await logout();
    setAuth({ authRequired: true, authenticated: false });
    setSessionLoaded(false);
    setResults([]);
    setLastCheckedAt(null);
  }

  async function handleVerifySession(): Promise<void> {
    setSessionBusy(true);
    setSessionError(null);
    const res = await getSession(true);
    setSessionBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") setAuth({ authRequired: true, authenticated: false });
      setSessionError(res.error.message);
      return;
    }
    setSession(res.data);
    if (res.data.configured && !res.data.valid) {
      setSessionError("Stored SPeCTRUM session expired. Sign in again to reconnect.");
    }
  }

  async function handleCheckConnection(): Promise<void> {
    setSessionBusy(true);
    setSessionError(null);
    const res = await getSession(false);
    if (!res.ok) {
      setSessionBusy(false);
      if (res.error.code === "UNAUTHORIZED") setAuth({ authRequired: true, authenticated: false });
      setSessionError(res.error.message);
      return;
    }
    if (!res.data.configured) {
      setSessionBusy(false);
      setSession(res.data);
      setSessionError("No SPeCTRUM session detected yet. Sign in to SPeCTRUM, then check again.");
      return;
    }
    const verified = await getSession(true);
    setSessionBusy(false);
    if (!verified.ok) {
      if (verified.error.code === "UNAUTHORIZED") setAuth({ authRequired: true, authenticated: false });
      setSessionError(verified.error.message);
      return;
    }
    setSession(verified.data);
    if (!verified.data.valid) {
      setSessionError("SPeCTRUM session expired. Sign in again to refresh it.");
    }
  }

  function handleStartLogin(): void {
    setSessionError(null);
    setWaitingForLogin(true);
  }

  async function handleStartRemoteLogin(target: "spectrum" | "maya" = "spectrum"): Promise<void> {
    setRemoteBusy(true);
    if (target === "maya") setMayaError(null);
    else setSessionError(null);
    const isMobile =
      typeof window !== "undefined" && window.innerHeight > window.innerWidth && window.innerWidth <= 900;
    const res = await startRemoteLogin(target, isMobile);
    setRemoteBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") setAuth({ authRequired: true, authenticated: false });
      if (target === "maya") setMayaError(res.error.message);
      else setSessionError(res.error.message);
      return;
    }
    setRemoteSession({ ...res.data, target });
  }

  async function handleCancelRemoteLogin(): Promise<void> {
    const current = remoteSession;
    setRemoteSession(null);
    setRemoteTypeValue("");
    if (current) {
      await cancelRemoteLogin(current.sessionId);
    }
  }

  async function handleRemoteType(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!remoteSession || !remoteTypeValue) return;
    setRemoteTypeBusy(true);
    const res = await typeRemoteLogin(remoteSession.sessionId, remoteTypeValue);
    setRemoteTypeBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") {
        setAuth({ authRequired: true, authenticated: false });
        setRemoteSession(null);
        setRemoteTypeValue("");
      }
      return;
    }
    if (res.data.status === "expired") {
      setRemoteSession(null);
      setRemoteTypeValue("");
      const msg = "Remote browser session timed out. Click Sign in to try again.";
      if (remoteSession.target === "maya") setMayaError(msg);
      else setSessionError(msg);
      return;
    }
    setRemoteTypeValue("");
  }

  async function handleClearSession(): Promise<void> {
    setSessionBusy(true);
    setSessionError(null);
    const res = await clearSession();
    setSessionBusy(false);
    if (!res.ok) {
      setSessionError(res.error.message);
      return;
    }
    setSession(res.data);
    setResults([]);
    setLastCheckedAt(null);
  }

  async function handleSaveWebhook(url: string): Promise<boolean> {
    setWebhookBusy(true);
    setWebhookError(null);
    setWebhookNotice(null);
    const res = await saveWebhook(url);
    setWebhookBusy(false);
    if (!res.ok) {
      setWebhookError(res.error.message);
      return false;
    }
    setWebhook(res.data);
    setWebhookNotice("Discord webhook saved");
    return true;
  }

  async function handleTestWebhook(): Promise<void> {
    setWebhookBusy(true);
    setWebhookError(null);
    setWebhookNotice(null);
    const res = await testWebhook();
    setWebhookBusy(false);
    if (!res.ok) {
      setWebhookError(res.error.message);
      return;
    }
    setWebhookNotice("Test alert sent to Discord");
  }

  async function handleClearWebhook(): Promise<void> {
    setWebhookBusy(true);
    setWebhookError(null);
    setWebhookNotice(null);
    const res = await clearWebhook();
    setWebhookBusy(false);
    if (!res.ok) {
      setWebhookError(res.error.message);
      return;
    }
    setWebhook(res.data);
    setNotifySummary(null);
  }

  async function handleCheckAndNotify(): Promise<void> {
    setWebhookBusy(true);
    setWebhookError(null);
    setWebhookNotice(null);
    const res = await runNotifyCheck();
    setWebhookBusy(false);
    if (!res.ok) {
      setWebhookError(res.error.message);
      return;
    }
    setNotifySummary(res.data);
    if (res.data.expiredAlertSent) {
      markSessionExpired("MoodleSession expired; expiry alert sent to Discord");
    } else if (res.data.alertsSent > 0 || res.data.autoSubmitted > 0) {
      const parts: string[] = [];
      if (res.data.autoSubmitted > 0) parts.push(`auto-recorded ${res.data.autoSubmitted}`);
      if (res.data.alertsSent > 0) parts.push(`sent alert for ${res.data.alertsSent} session(s)`);
      setWebhookNotice(parts.join(" · "));
    } else {
      setWebhookNotice("No new open sessions to alert");
    }
  }

  async function handleToggleAutoAttend(enabled: boolean): Promise<void> {
    setAutoAttendBusy(true);
    setAutoAttendError(null);
    setAutoAttendNotice(null);
    const res = await saveAutoAttend(enabled);
    setAutoAttendBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") {
        setAuth({ authRequired: true, authenticated: false });
      }
      setAutoAttendError(res.error.message);
      return;
    }
    setAutoAttend(res.data);
    setAutoAttendNotice(enabled ? "Scheduled auto-attendance enabled" : "Scheduled auto-attendance turned off");
  }

  async function handleRunAutoAttend(): Promise<void> {
    setAutoAttendBusy(true);
    setAutoAttendError(null);
    setAutoAttendNotice(null);
    const res = await runAutoAttend();
    setAutoAttendBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") {
        setAuth({ authRequired: true, authenticated: false });
      } else if (res.error.code === "SESSION_EXPIRED" || res.error.code === "SESSION_MISSING") {
        markSessionExpired(res.error.message);
      } else {
        setAutoAttendError(res.error.message);
      }
      return;
    }
    setAutoAttendSummary(res.data);
    const refreshedConfig = await getAutoAttend();
    if (refreshedConfig.ok) setAutoAttend(refreshedConfig.data);
    if (res.data.expiredAlertSent) {
      markSessionExpired("MoodleSession expired; expiry alert sent to Discord");
    } else if (res.data.autoSubmitted > 0) {
      setAutoAttendNotice(`Recorded ${res.data.autoSubmitted} session(s)`);
      if (results.length > 0) {
        void handleRefreshAttendance();
      }
    } else if (res.data.skippedPassword > 0) {
      setAutoAttendNotice(`Skipped ${res.data.skippedPassword} password-protected session(s)`);
    } else if (res.data.autoFailed > 0) {
      setAutoAttendError(`Failed to record ${res.data.autoFailed} session(s)`);
    } else {
      setAutoAttendNotice("No open passwordless sessions found");
    }
  }

  async function handleSyncCourses(): Promise<void> {
    setCoursesBusy(true);
    setCoursesError(null);
    setSyncWarnings([]);
    const res = await syncCourses();
    setCoursesBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") {
        setAuth({ authRequired: true, authenticated: false });
      } else if (res.error.code === "SESSION_EXPIRED" || res.error.code === "SESSION_MISSING") {
        markSessionExpired(res.error.message);
      } else {
        setCoursesError(res.error.message);
      }
      return;
    }
    setCourses(res.data.courses);
    setSyncWarnings(res.data.warnings);
    setFilteredOutCourses(res.data.filteredOut ?? []);
    const refreshedMaya = await getMaya();
    if (refreshedMaya.ok) setMaya(refreshedMaya.data);
  }

  async function handleSyncTimetableFromSpectrum(): Promise<void> {
    setMayaBusy(true);
    setMayaError(null);
    setMayaNotice(null);
    const res = await syncTimetableFromSpectrum();
    setMayaBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") setAuth({ authRequired: true, authenticated: false });
      else if (res.error.code === "SESSION_EXPIRED" || res.error.code === "SESSION_MISSING") {
        markSessionExpired(res.error.message);
      } else {
        setMayaError(res.error.message);
      }
      return;
    }
    setMaya(res.data);
    if (res.data.slots.length > 0) {
      setMayaNotice(`Synced ${res.data.slots.length} weekly slot(s) from SPeCTRUM`);
    } else {
      setMayaError(
        "Checked your tracked courses but found no dated class sessions in SPeCTRUM. Add slots manually below."
      );
    }
  }

  async function handleRestoreCourse(course: CourseEntry): Promise<void> {
    const restored: CourseEntry = { ...course, source: "manual" };
    const next = courses.some((c) => c.attendanceUrl === course.attendanceUrl)
      ? courses
      : [...courses, restored];
    const ok = await handleSaveCourses(next);
    if (ok) {
      setFilteredOutCourses((prev) => prev.filter((c) => c.attendanceUrl !== course.attendanceUrl));
    }
  }

  async function handleSaveMayaSlots(slots: MayaTimetableSlot[]): Promise<boolean> {
    setMayaBusy(true);
    setMayaError(null);
    const res = await saveMaya(slots);
    setMayaBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") setAuth({ authRequired: true, authenticated: false });
      setMayaError(res.error.message);
      return false;
    }
    setMaya(res.data);
    return true;
  }

  async function handleClearMaya(): Promise<void> {
    setMayaBusy(true);
    setMayaError(null);
    const res = await clearMaya();
    setMayaBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") setAuth({ authRequired: true, authenticated: false });
      setMayaError(res.error.message);
      return;
    }
    setMaya(res.data);
  }

  async function handleSaveCourses(nextCourses: CourseEntry[]): Promise<boolean> {
    setCoursesBusy(true);
    setCoursesError(null);
    const res = await saveCourses(nextCourses);
    setCoursesBusy(false);
    if (!res.ok) {
      setCoursesError(res.error.message);
      return false;
    }
    setCourses(res.data);
    return true;
  }

  async function handleRefreshAttendance(): Promise<void> {
    setAttendanceBusy(true);
    setAttendanceError(null);
    const res = await getAttendance();
    setAttendanceBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") {
        setAuth({ authRequired: true, authenticated: false });
      } else if (res.error.code === "SESSION_EXPIRED" || res.error.code === "SESSION_MISSING") {
        markSessionExpired(res.error.message);
      } else {
        setAttendanceError(res.error.message);
      }
      return;
    }
    setResults(res.data.results);
    setLastCheckedAt(res.data.checkedAt);
  }

  const handleRefreshTasks = useCallback(async () => {
    setTasksBusy(true);
    setTasksError(null);
    const res = await getTasks();
    setTasksBusy(false);
    setTasksLoaded(true);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") {
        setAuth({ authRequired: true, authenticated: false });
      } else if (res.error.code === "SESSION_EXPIRED" || res.error.code === "SESSION_MISSING") {
        markSessionExpired(res.error.message);
      } else {
        setTasksError(res.error.message);
      }
      return;
    }
    setTasks(res.data.tasks);
    setTasksFetchedAt(res.data.fetchedAt);
  }, [markSessionExpired]);

  async function handleCheckUpdates(reset = false): Promise<void> {
    setUpdatesBusy(true);
    setUpdatesError(null);
    setUpdatesNotice(null);
    const res = await checkUpdates(reset);
    setUpdatesBusy(false);
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") {
        setAuth({ authRequired: true, authenticated: false });
      } else if (res.error.code === "SESSION_EXPIRED" || res.error.code === "SESSION_MISSING") {
        markSessionExpired(res.error.message);
      } else {
        setUpdatesError(res.error.message);
      }
      return;
    }
    setUpdates(res.data.recentUpdates);
    setUpdatesBaselineComplete(true);
    setUpdatesLastCheckedAt(res.data.checkedAt);
    if (res.data.baselineInitialized) {
      setUpdatesNotice("Baseline recorded from current courses (no Discord alerts sent).");
    } else if (res.data.newFiles > 0 || res.data.newAnnouncements > 0) {
      setUpdatesNotice(
        `Found ${res.data.newFiles} new file(s) and ${res.data.newAnnouncements} announcement(s).`
      );
    } else {
      setUpdatesNotice("No new files or announcements found.");
    }
  }

  async function handleSubmitAttendance(
    submitUrl: string,
    statusId: string,
    password?: string
  ): Promise<{ ok: boolean; message: string }> {
    const res = await submitAttendance({ submitUrl, statusId, password });
    if (!res.ok) {
      if (res.error.code === "UNAUTHORIZED") {
        setAuth({ authRequired: true, authenticated: false });
      } else if (res.error.code === "SESSION_EXPIRED" || res.error.code === "SESSION_MISSING") {
        markSessionExpired(res.error.message);
      }
      return { ok: false, message: res.error.message };
    }
    return { ok: true, message: res.data.recordedStatus };
  }

  const locked = auth.authRequired && !auth.authenticated;
  const sessionReady = !locked && session.configured && session.valid;
  const openSessionCount = results.reduce((sum, item) => sum + item.openSessions.length, 0);
  const uniqueCourseCount = new Set(courses.map((c) => c.courseUrl ?? c.courseName.toLowerCase())).size;
  const mayaCourseCount = new Set(maya.slots.map((s) => s.courseCode.toUpperCase())).size;

  useEffect(() => {
    if (view === "dashboard" && activeTab === "tasks" && sessionReady && !tasksLoaded && !tasksBusy) {
      void handleRefreshTasks();
    }
  }, [view, activeTab, sessionReady, tasksLoaded, tasksBusy, handleRefreshTasks]);

  useEffect(() => {
    if (view !== "dashboard" || locked || !sessionLoaded || sessionReady) return;
    let cancelled = false;
    const check = () => {
      if (document.visibilityState === "hidden") return;
      void (async () => {
        const res = await getSession(false);
        if (cancelled || !res.ok) return;
        if (res.data.configured && res.data.valid) {
          setSession(res.data);
          setSessionError(null);
        }
      })();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [view, locked, sessionLoaded, sessionReady]);

  useEffect(() => {
    if (!waitingForLogin || sessionReady) return;
    let ticks = 0;
    let cancelled = false;
    const timer = window.setInterval(() => {
      ticks++;
      if (ticks > 150) {
        window.clearInterval(timer);
        setWaitingForLogin(false);
        return;
      }
      void (async () => {
        const res = await getSession(session.configured);
        if (cancelled) return;
        if (res.ok && res.data.configured && res.data.valid) {
          setWaitingForLogin(false);
          setSession(res.data);
          setSessionError(null);
        }
      })();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [waitingForLogin, sessionReady, session.configured]);

  useEffect(() => {
    if (!remoteSession) {
      setRemoteTypeValue("");
      return;
    }
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
    document.body.style.overscrollBehavior = "none";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setRemoteSession(null);
        void cancelRemoteLogin(remoteSession.sessionId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [remoteSession]);

  useEffect(() => {
    if (!remoteSession) {
      setRemoteTypeValue("");
      return;
    }
    let cancelled = false;
    const timer = window.setInterval(() => {
      void (async () => {
        if (remoteSession.target === "maya") {
          const res = await pollRemoteMaya(remoteSession.sessionId);
          if (cancelled) return;
          if (!res.ok) {
            if (res.error.code === "UNAUTHORIZED") {
              setAuth({ authRequired: true, authenticated: false });
              setRemoteSession(null);
            }
            return;
          }
          if (res.data.status === "connected" && res.data.timetable) {
            setRemoteSession(null);
            setMaya(res.data.timetable);
            setMayaError(null);
          } else if (res.data.status === "expired") {
            setRemoteSession(null);
            setMayaError("Remote browser session timed out. Click Sync from MAYA to try again.");
          }
          return;
        }

        const res = await pollRemoteLogin(remoteSession.sessionId);
        if (cancelled) return;
        if (!res.ok) {
          if (res.error.code === "UNAUTHORIZED") {
            setAuth({ authRequired: true, authenticated: false });
            setRemoteSession(null);
          }
          return;
        }
        if (res.data.status === "connected" && res.data.session) {
          setRemoteSession(null);
          setSession(res.data.session);
          setSessionError(null);
        } else if (res.data.status === "expired") {
          setRemoteSession(null);
          setSessionError("Remote browser session timed out. Click Sign in to try again.");
        }
      })();
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [remoteSession]);

  const navChipLabel = locked
    ? "LOCKED"
    : !session.configured
      ? "NO COOKIE"
      : session.valid
        ? "READY"
        : "EXPIRED";

  const navChipClass = locked || !session.configured
    ? styles.statusChipMuted
    : session.valid
      ? styles.statusChipReady
      : styles.statusChipWarn;

  const sessionCardMeta = session.checkedAt
    ? `Verified ${new Date(session.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : session.configured && session.valid
      ? "Connected"
      : "Sign in to SPeCTRUM";

  return (
    <div ref={shellRef} className={styles.appShell}>
      <header className={styles.navbar}>
        <div className={styles.scrollProgress} aria-hidden="true" />
        <div className={styles.navInner}>
          <button
            type="button"
            onClick={() => navigate("overview")}
            className={styles.brandButton}
          >
            <BrandMark size={18} />
            <span className={styles.brandName}>
              SPeCTRUM<span className={styles.brandSuffix}> Attendance</span>
            </span>
          </button>

          <nav className={styles.navLinks} aria-label="Primary">
            <button
              type="button"
              onClick={() => navigate("overview")}
              className={`${styles.navLink} ${view === "overview" ? styles.navLinkActive : ""}`}
              aria-current={view === "overview" ? "page" : undefined}
            >
              Overview
            </button>
            <button
              type="button"
              onClick={() => navigate("dashboard")}
              className={`${styles.navLink} ${view === "dashboard" ? styles.navLinkActive : ""}`}
              aria-current={view === "dashboard" ? "page" : undefined}
            >
              Dashboard
            </button>
          </nav>

          <div className={styles.navRight}>
            {auth.authRequired && auth.authenticated && view === "dashboard" && (
              <button
                type="button"
                onClick={() => void handleLock()}
                className={styles.buttonGhost}
              >
                Lock
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate("dashboard")}
              className={`${styles.statusChip} ${navChipClass}`}
              title="Open attendance dashboard"
            >
              {navChipLabel}
            </button>
          </div>
        </div>
      </header>

      <main className={view === "overview" ? styles.mainLandingFull : styles.mainDashboard}>
        {view === "overview" ? (
          <LandingPage
            sessionReady={sessionReady}
            courseCount={courses.length}
            onOpenDashboard={() => navigate("dashboard")}
          />
        ) : !authLoaded ? (
          <div className={styles.emptyState}>
            <p className={styles.metaText}>Loading desk</p>
          </div>
        ) : locked ? (
          <div className={styles.authGate}>
            <section className={styles.panel} aria-labelledby="unlock-heading">
              <h1 id="unlock-heading" className={styles.pageTitle}>
                Unlock desk
              </h1>
              <p className={styles.helperText}>
                Enter your <code>APP_ACCESS_SECRET</code> to access your saved SPeCTRUM session and Discord alerts.
              </p>
              <form onSubmit={(e) => void handleUnlock(e)} className={styles.stackForm}>
                <label htmlFor="desk-secret-input" className={styles.fieldLabel}>
                  Access secret
                </label>
                <input
                  id="desk-secret-input"
                  type="password"
                  autoComplete="current-password"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="Enter access secret"
                  value={secretInput}
                  onChange={(e) => setSecretInput(e.target.value)}
                  disabled={authBusy}
                  className={styles.input}
                />
                <button
                  type="submit"
                  disabled={authBusy || !secretInput}
                  className={styles.buttonPrimary}
                >
                  {authBusy ? "Unlocking" : "Unlock"}
                </button>
              </form>
              {authError && (
                <p role="alert" className={styles.errorBanner}>
                  <IconAlert size={16} className={styles.inlineIcon} />
                  <span>{authError}</span>
                </p>
              )}
            </section>
          </div>
        ) : !sessionLoaded ? (
          authError ? (
            <p role="alert" className={styles.errorBanner}>
              <IconAlert size={16} className={styles.inlineIcon} />
              <span>{authError}</span>
            </p>
          ) : (
            <div className={styles.emptyState}>
              <p className={styles.metaText}>Checking SPeCTRUM session</p>
            </div>
          )
        ) : !sessionReady ? (
          <div className={styles.authGate}>
            <section className={styles.panel} aria-labelledby="connect-spectrum-heading">
              <h1 id="connect-spectrum-heading" className={styles.pageTitle}>
                {session.configured && !session.valid ? "Reconnect SPeCTRUM" : "Sign in to SPeCTRUM"}
              </h1>
              <p className={styles.helperText}>
                {remoteLoginAvailable
                  ? "Sign in with Microsoft 365 & MFA inside the built-in browser window — no extension or popup blockers."
                  : "Sign in to SPeCTRUM in your browser to connect your session. With the companion extension installed, it syncs automatically when you return to this tab."}
              </p>
              <div className={styles.connectActions}>
                {remoteLoginAvailable ? (
                  <button
                    type="button"
                    disabled={remoteBusy || Boolean(remoteSession)}
                    onClick={() => void handleStartRemoteLogin("spectrum")}
                    className={styles.buttonPrimary}
                  >
                    {remoteBusy ? "Starting browser..." : "Sign in to SPeCTRUM"}
                  </button>
                ) : (
                  <a
                    href="https://spectrum.um.edu.my/my/"
                    target="_blank"
                    rel="noreferrer"
                    onClick={handleStartLogin}
                    className={styles.buttonPrimary}
                  >
                    {waitingForLogin ? "Waiting for sign-in..." : "Sign in to SPeCTRUM"}
                  </a>
                )}
                <button
                  type="button"
                  disabled={sessionBusy}
                  onClick={() => void handleCheckConnection()}
                  className={styles.buttonSecondary}
                >
                  {sessionBusy ? "Checking" : "Check connection"}
                </button>
              </div>
              {waitingForLogin && !remoteLoginAvailable && (
                <p role="status" className={styles.metaText}>
                  Sign in to SPeCTRUM in the new tab, then return here — this page unlocks automatically once synced.
                </p>
              )}
              {sessionError && (
                <p role="alert" className={styles.errorBanner}>
                  <IconAlert size={16} className={styles.inlineIcon} />
                  <span>{sessionError}</span>
                </p>
              )}
            </section>
          </div>
        ) : (
          <div className={styles.dashboard}>
            <div className={`${styles.dashboardHeader} ${styles.dashboardHeaderRow}`}>
              <h1 className={styles.pageTitle}>Study desk</h1>
              <div className={styles.tabBar} role="tablist" aria-label="Dashboard sections">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "attendance"}
                  onClick={() => setActiveTab("attendance")}
                  className={`${styles.tabButton} ${activeTab === "attendance" ? styles.tabButtonActive : ""}`}
                >
                  <span>Attendance</span>
                  {results.length > 0 && <span className={styles.tabCount}>{openSessionCount}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "timetable"}
                  onClick={() => setActiveTab("timetable")}
                  className={`${styles.tabButton} ${activeTab === "timetable" ? styles.tabButtonActive : ""}`}
                >
                  <span>Timetable</span>
                  {maya.slots.length > 0 && <span className={styles.tabCount}>{maya.slots.length}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "updates"}
                  onClick={() => setActiveTab("updates")}
                  className={`${styles.tabButton} ${activeTab === "updates" ? styles.tabButtonActive : ""}`}
                >
                  <span>Updates</span>
                  {updates.length > 0 && <span className={styles.tabCount}>{updates.length}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "tasks"}
                  onClick={() => setActiveTab("tasks")}
                  className={`${styles.tabButton} ${activeTab === "tasks" ? styles.tabButtonActive : ""}`}
                >
                  <span>Homework</span>
                  {tasksLoaded && <span className={styles.tabCount}>{tasks.length}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "courses"}
                  onClick={() => setActiveTab("courses")}
                  className={`${styles.tabButton} ${activeTab === "courses" ? styles.tabButtonActive : ""}`}
                >
                  <span>Courses</span>
                  <span className={styles.tabCount}>{uniqueCourseCount}</span>
                </button>
              </div>
            </div>

            <div className={`${styles.summaryRow} ${styles.grid12}`} aria-label="Attendance summary">
              <div className={`${styles.statCard} ${styles.colSpan4} ${styles.enterHero}`}>
                <span className={styles.statLabel}>Session</span>
                <span className={styles.statValue}>
                  {!session.configured ? "Not set" : session.valid ? "Valid" : "Expired"}
                </span>
                <span className={styles.statMeta}>{sessionCardMeta}</span>
              </div>
              <div
                className={`${styles.statCard} ${styles.colSpan4} ${styles.enterHero}`}
                style={{ animationDelay: "50ms" }}
              >
                <span className={styles.statLabel}>Tracked courses</span>
                <span className={styles.statValue}>{courses.length}</span>
                <span className={styles.statMeta}>
                  {courses.filter((c) => c.source === "manual").length} manual, {courses.filter((c) => c.source === "synced").length} synced
                </span>
              </div>
              <div
                className={`${styles.statCard} ${styles.colSpan4} ${styles.enterHero}`}
                style={{ animationDelay: "100ms" }}
              >
                <span className={styles.statLabel}>Open sessions</span>
                <span className={styles.statValue}>
                  {results.length === 0 ? "—" : openSessionCount}
                </span>
                <span className={styles.statMeta}>
                  {lastCheckedAt
                    ? `Refreshed ${new Date(lastCheckedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                    : "Not refreshed yet"}
                </span>
              </div>
            </div>

            {activeTab === "attendance" ? (
              <div className={`${styles.workspaceGrid} ${styles.grid12} ${sessionReady ? styles.mobilePrimaryFirst : ""}`}>
                <aside className={`${styles.sideRail} ${styles.colSpan4}`}>
                  <SessionBar
                    status={session}
                    needsAttention={!sessionReady && Boolean(sessionError)}
                    busy={sessionBusy}
                    error={sessionError}
                    onVerify={handleVerifySession}
                    onClear={handleClearSession}
                  />

                  <CourseSyncPanel
                    courses={courses}
                    warnings={syncWarnings}
                    mayaCourseCount={mayaCourseCount}
                    filteredOut={filteredOutCourses}
                    busy={coursesBusy}
                    sessionReady={sessionReady}
                    error={coursesError}
                    onSync={handleSyncCourses}
                    onSaveCourses={handleSaveCourses}
                    onRestoreCourse={handleRestoreCourse}
                  />

                  <AutoAttendPanel
                    config={autoAttend}
                    busy={autoAttendBusy}
                    sessionReady={sessionReady}
                    courseCount={courses.length}
                    error={autoAttendError}
                    notice={autoAttendNotice}
                    lastSummary={autoAttendSummary}
                    onToggle={handleToggleAutoAttend}
                    onRunNow={handleRunAutoAttend}
                  />

                  <WebhookPanel
                    status={webhook}
                    busy={webhookBusy}
                    error={webhookError}
                    notice={webhookNotice}
                    lastSummary={notifySummary}
                    onSave={handleSaveWebhook}
                    onTest={handleTestWebhook}
                    onClear={handleClearWebhook}
                    onCheckNotify={handleCheckAndNotify}
                  />
                </aside>

                <div className={`${styles.primaryColumn} ${styles.colSpan8}`}>
                  <AttendanceList
                    courses={courses}
                    results={results}
                    lastCheckedAt={lastCheckedAt}
                    busy={attendanceBusy}
                    sessionReady={sessionReady}
                    error={attendanceError}
                    onRefresh={handleRefreshAttendance}
                    onSubmit={handleSubmitAttendance}
                  />
                </div>
              </div>
            ) : activeTab === "timetable" ? (
              <TimetablePanel
                timetable={maya}
                busy={mayaBusy}
                sessionReady={sessionReady}
                courseCount={courses.length}
                error={mayaError}
                notice={mayaNotice}
                onSaveSlots={handleSaveMayaSlots}
                onClear={handleClearMaya}
                onSyncFromSpectrum={handleSyncTimetableFromSpectrum}
              />
            ) : activeTab === "updates" ? (
              <UpdatesPanel
                updates={updates}
                baselineComplete={updatesBaselineComplete}
                lastCheckedAt={updatesLastCheckedAt}
                busy={updatesBusy}
                sessionReady={sessionReady}
                courseCount={courses.length}
                error={updatesError}
                notice={updatesNotice}
                onCheck={() => handleCheckUpdates(false)}
                onRescan={() => handleCheckUpdates(true)}
              />
            ) : activeTab === "tasks" ? (
              <TasksPanel
                tasks={tasks}
                fetchedAt={tasksFetchedAt}
                busy={tasksBusy}
                sessionReady={sessionReady}
                error={tasksError}
                onRefresh={handleRefreshTasks}
              />
            ) : (
              <CoursesHub
                courses={courses}
                results={results}
                tasks={tasks}
                tasksLoaded={tasksLoaded}
                onViewAttendance={() => setActiveTab("attendance")}
              />
            )}
          </div>
        )}
      </main>

      {remoteSession && (
        <div className={styles.remoteModalBackdrop} role="dialog" aria-modal="true" aria-labelledby="remote-login-title">
          <div className={styles.remoteModal}>
            <div className={styles.remoteModalHeader}>
              <div className={styles.remoteModalTitleRow}>
                <h2 id="remote-login-title" className={styles.panelTitle}>
                  {remoteSession.target === "maya" ? "Sync MAYA Timetable" : "Sign in to SPeCTRUM"}
                </h2>
                <span className={styles.remoteModalHint}>
                  {remoteSession.target === "maya"
                    ? "Open your Timetable page — closes automatically"
                    : "Closes automatically once connected"}
                </span>
              </div>
              <button
                type="button"
                autoFocus
                aria-label="Cancel sign-in"
                onClick={() => void handleCancelRemoteLogin()}
                className={styles.buttonSecondary}
              >
                Cancel
              </button>
            </div>
            <iframe
              src={remoteSession.liveViewUrl}
              title={remoteSession.target === "maya" ? "MAYA Remote Sign-In" : "SPeCTRUM Remote Sign-In"}
              allow="clipboard-read; clipboard-write"
              className={styles.remoteIframe}
            />
            <form onSubmit={(e) => void handleRemoteType(e)} className={styles.remoteTypeBar}>
              <button
                type="button"
                aria-pressed={remoteTypeSecret}
                onClick={() => setRemoteTypeSecret((prev) => !prev)}
                className={styles.buttonSecondary}
              >
                {remoteTypeSecret ? "Password" : "Text"}
              </button>
              <input
                type={remoteTypeSecret ? "password" : "text"}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder={
                  remoteTypeSecret
                    ? "Tap field above, then type password"
                    : "Tap field above, then type text"
                }
                value={remoteTypeValue}
                onChange={(e) => setRemoteTypeValue(e.target.value)}
                disabled={remoteTypeBusy}
                className={`${styles.input} ${styles.remoteTypeInput}`}
              />
              <button
                type="submit"
                disabled={remoteTypeBusy || !remoteTypeValue}
                className={styles.buttonPrimary}
              >
                Send
              </button>
            </form>
          </div>
        </div>
      )}

      <footer className={styles.footer}>
        <span>SPeCTRUM Attendance</span>
        <span className={styles.monoMeta}>
          {auth.authRequired ? "Private deployment · Discord alerts & optional auto-attendance" : "Local or private Vercel deployment"}
        </span>
      </footer>
    </div>
  );
}
