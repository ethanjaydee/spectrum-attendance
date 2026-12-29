import { useEffect, useState, type FormEvent } from "react";
import type {
  AttendanceStatusOption,
  CourseAttendanceResult,
  CourseEntry,
  OpenSession
} from "../../shared/types";
import { IconAlert, IconCheck, IconExternalLink, IconRefresh } from "./Icons";
import LatticeLoader from "./reactbits/LatticeLoader";
import styles from "../styles.module.css";

interface SubmitOutcome {
  ok: boolean;
  message: string;
}

function pickPresentStatusId(options: AttendanceStatusOption[]): string {
  const present = options.find((opt) => /\bpresent\b/i.test(opt.label));
  return present?.id ?? options[0]?.id ?? "";
}

interface SessionFormProps {
  session: OpenSession;
  submitting: boolean;
  outcome: SubmitOutcome | null;
  onSubmitSession: (submitUrl: string, statusId: string, password?: string) => Promise<void>;
}

function SessionForm({ session, submitting, outcome, onSubmitSession }: SessionFormProps) {
  const [selectedStatus, setSelectedStatus] = useState(() =>
    pickPresentStatusId(session.statusOptions)
  );
  const [password, setPassword] = useState("");

  const selectedLabel = session.statusOptions.find((opt) => opt.id === selectedStatus)?.label ?? "";
  const isOneClickPresent = !session.requiresPassword && /\bpresent\b/i.test(selectedLabel);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedStatus) return;
    await onSubmitSession(
      session.submitUrl,
      selectedStatus,
      session.requiresPassword ? password : undefined
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className={styles.sessionBox}>
      <div className={styles.rowBetween}>
        <div>
          <div className={styles.sessionDate}>{session.dateLabel}</div>
          <div className={styles.metaText}>{session.description}</div>
        </div>
        <span className={styles.quietTag}>
          {session.requiresPassword ? "Password required" : "Open"}
        </span>
      </div>

      <fieldset className={styles.radioGroup} disabled={submitting || outcome?.ok === true}>
        <legend className={styles.fieldLabel}>Status</legend>
        <div className={styles.radioRow}>
          {session.statusOptions.map((opt) => {
            const active = selectedStatus === opt.id;
            return (
              <label
                key={opt.id}
                className={`${styles.radioOption} ${active ? styles.radioOptionActive : ""}`}
              >
                <input
                  type="radio"
                  name={`status-${session.submitUrl}`}
                  value={opt.id}
                  checked={active}
                  onChange={() => setSelectedStatus(opt.id)}
                />
                <span>{opt.label}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {session.requiresPassword && (
        <div className={styles.stackForm}>
          <label htmlFor={`pwd-${session.sessionId}`} className={styles.fieldLabel}>
            Session password
          </label>
          <input
            id={`pwd-${session.sessionId}`}
            type="text"
            autoComplete="off"
            placeholder="Password shown in class"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting || outcome?.ok === true}
            className={styles.input}
          />
        </div>
      )}

      <div className={styles.buttonGroup}>
        <button
          type="submit"
          disabled={
            submitting ||
            outcome?.ok === true ||
            !selectedStatus ||
            (session.requiresPassword && !password.trim())
          }
          className={outcome?.ok ? styles.buttonSuccess : styles.buttonPrimary}
        >
          {outcome?.ok ? (
            <>
              <IconCheck size={16} />
              <span>Submitted</span>
            </>
          ) : submitting ? (
            "Submitting"
          ) : isOneClickPresent ? (
            "Mark Present"
          ) : (
            "Submit attendance"
          )}
        </button>

        {submitting && (
          <div className={styles.inlineLoader} role="status">
            <LatticeLoader
              status="working"
              pattern="spin"
              label="Sending to SPeCTRUM"
              color="#1D3B6E"
              cellSize={5}
              gap={2}
              showTimer
            />
          </div>
        )}
      </div>

      {outcome && (
        <p
          role={outcome.ok ? "status" : "alert"}
          className={outcome.ok ? styles.successBanner : styles.errorBanner}
        >
          {outcome.ok ? (
            <IconCheck size={16} className={styles.inlineIcon} />
          ) : (
            <IconAlert size={16} className={styles.inlineIcon} />
          )}
          <span>{outcome.message}</span>
        </p>
      )}
    </form>
  );
}

interface AttendanceListProps {
  courses: CourseEntry[];
  results: CourseAttendanceResult[];
  lastCheckedAt: string | null;
  busy: boolean;
  sessionReady: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onSubmit: (submitUrl: string, statusId: string, password?: string) => Promise<SubmitOutcome>;
}

export function AttendanceList({
  courses,
  results,
  lastCheckedAt,
  busy,
  sessionReady,
  error,
  onRefresh,
  onSubmit
}: AttendanceListProps) {
  const [outcomes, setOutcomes] = useState<Record<string, SubmitOutcome>>({});
  const [submittingUrls, setSubmittingUrls] = useState<Record<string, boolean>>({});
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    setOutcomes({});
    setSubmittingUrls({});
  }, [lastCheckedAt]);

  async function handleSubmitSession(
    submitUrl: string,
    statusId: string,
    password?: string
  ): Promise<SubmitOutcome> {
    setSubmittingUrls((prev) => ({ ...prev, [submitUrl]: true }));
    setOutcomes((prev) => {
      const next = { ...prev };
      delete next[submitUrl];
      return next;
    });
    const result = await onSubmit(submitUrl, statusId, password);
    setOutcomes((prev) => ({ ...prev, [submitUrl]: result }));
    setSubmittingUrls((prev) => ({ ...prev, [submitUrl]: false }));
    return result;
  }

  const openOneClickSessions = results
    .flatMap((item) => item.openSessions)
    .filter((session) => !session.requiresPassword && !outcomes[session.submitUrl]?.ok);

  async function handleMarkAllOpen() {
    if (openOneClickSessions.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    for (const session of openOneClickSessions) {
      const statusId = pickPresentStatusId(session.statusOptions);
      if (!statusId) continue;
      const result = await handleSubmitSession(session.submitUrl, statusId);
      if (!result.ok && /session expired|moodleSession|unlock/i.test(result.message)) {
        break;
      }
    }
    setBulkBusy(false);
  }

  const courseCount = courses.length;

  return (
    <section className={styles.panel} aria-labelledby="attendance-heading">
      <div className={styles.rowBetween}>
        <div>
          <h2 id="attendance-heading" className={styles.panelTitle}>
            Open sessions
          </h2>
          <p className={styles.helperText}>
            {lastCheckedAt
              ? `Last refreshed ${new Date(lastCheckedAt).toLocaleString()}`
              : "Scans tracked courses for active Submit attendance links"}
          </p>
        </div>
        <div className={styles.buttonGroup}>
          {openOneClickSessions.length > 0 && (
            <button
              type="button"
              disabled={busy || bulkBusy || !sessionReady}
              onClick={() => void handleMarkAllOpen()}
              className={styles.buttonSecondary}
            >
              <IconCheck size={16} />
              <span>
                {bulkBusy ? "Submitting" : `Mark all open (${openOneClickSessions.length})`}
              </span>
            </button>
          )}
          <button
            type="button"
            disabled={busy || bulkBusy || !sessionReady || courseCount === 0}
            onClick={() => void onRefresh()}
            className={styles.buttonPrimary}
          >
            <IconRefresh size={16} className={busy ? styles.spinIcon : undefined} />
            <span>{busy ? "Checking" : "Refresh attendance"}</span>
          </button>
        </div>
      </div>

      {bulkBusy && (
        <div className={styles.loaderInlineBox} role="status">
          <LatticeLoader
            status="working"
            pattern="spin"
            label="Submitting open sessions"
            color="#1D3B6E"
            cellSize={5}
            gap={2}
            showTimer
          />
        </div>
      )}

      {busy && results.length > 0 && (
        <div className={styles.loaderInlineBox} role="status">
          <LatticeLoader
            status="working"
            pattern="orbit"
            label="Checking SPeCTRUM attendance"
            color="#1D3B6E"
            cellSize={5}
            gap={2}
            showTimer
          />
        </div>
      )}

      {error && (
        <p role="alert" className={styles.errorBanner}>
          <IconAlert size={16} className={styles.inlineIcon} />
          <span>{error}</span>
        </p>
      )}

      {!sessionReady ? (
        <div className={styles.emptyState}>
          <p className={styles.emptyTitle}>No active session</p>
          <p className={styles.metaText}>
            Paste a valid MoodleSession cookie in the Session panel to check classes
          </p>
        </div>
      ) : courseCount === 0 ? (
        <div className={styles.emptyState}>
          <p className={styles.emptyTitle}>No courses tracked yet</p>
          <p className={styles.metaText}>
            Sync courses from SPeCTRUM or add an attendance URL manually
          </p>
        </div>
      ) : busy && results.length === 0 ? (
        <div className={styles.loaderCard} role="status">
          <LatticeLoader
            status="working"
            pattern="orbit"
            label="Checking SPeCTRUM attendance"
            color="#1D3B6E"
            cellSize={6}
            gap={2}
            showTimer
          />
          <p className={styles.metaText}>
            Scanning {courseCount} tracked {courseCount === 1 ? "course" : "courses"}
          </p>
        </div>
      ) : results.length === 0 ? (
        <div className={styles.trackedOverview}>
          <div className={styles.trackedOverviewBar}>
            <span className={styles.monoMeta}>
              {courseCount} TRACKED {courseCount === 1 ? "COURSE" : "COURSES"}
            </span>
            <span className={styles.metaText}>Run Refresh attendance to scan live windows</span>
          </div>
          <div className={styles.trackedPreviewGrid}>
            {courses.map((course) => (
              <a
                key={course.attendanceUrl}
                href={course.attendanceUrl}
                target="_blank"
                rel="noreferrer"
                className={styles.trackedPreviewCard}
              >
                <span className={styles.trackedPreviewTitle}>{course.courseName}</span>
                <span className={styles.trackedPreviewMeta}>
                  <span className={styles.monoMeta}>{course.source}</span>
                  <span className={styles.trackedPreviewLink}>
                    SPeCTRUM <IconExternalLink size={14} />
                  </span>
                </span>
              </a>
            ))}
          </div>
        </div>
      ) : (
        <div className={styles.resultList}>
          {results.map((item) => (
            <article key={item.course.attendanceUrl} className={styles.courseRowCard}>
              <div className={styles.rowBetween}>
                <h3 className={styles.courseTitle}>{item.course.courseName}</h3>
                <a
                  href={item.course.attendanceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={styles.metaLink}
                >
                  <span>Open in SPeCTRUM</span>
                  <IconExternalLink size={16} />
                </a>
              </div>

              {item.warning && (
                <p role="alert" className={styles.warningBanner}>
                  <IconAlert size={16} className={styles.inlineIcon} />
                  <span>{item.warning}</span>
                </p>
              )}

              {item.openSessions.length === 0 ? (
                <p className={styles.metaText}>No open session right now</p>
              ) : (
                item.openSessions.map((session) => (
                  <SessionForm
                    key={session.submitUrl}
                    session={session}
                    submitting={Boolean(submittingUrls[session.submitUrl])}
                    outcome={outcomes[session.submitUrl] ?? null}
                    onSubmitSession={async (submitUrl, statusId, password) => {
                      await handleSubmitSession(submitUrl, statusId, password);
                    }}
                  />
                ))
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
