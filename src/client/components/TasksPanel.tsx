import { useMemo, useState } from "react";
import type { UpcomingTask } from "../../shared/types";
import { IconAlert, IconExternalLink, IconRefresh } from "./Icons";
import LatticeLoader from "./reactbits/LatticeLoader";
import styles from "../styles.module.css";

interface TasksPanelProps {
  tasks: UpcomingTask[];
  fetchedAt: string | null;
  busy: boolean;
  sessionReady: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
}

function formatCountdown(dueAt: string, overdue: boolean): string {
  const diffMs = Date.parse(dueAt) - Date.now();
  const absHours = Math.max(1, Math.round(Math.abs(diffMs) / 3_600_000));
  const absDays = Math.floor(absHours / 24);
  if (overdue || diffMs < 0) {
    return absDays >= 1 ? `Overdue ${absDays}d` : `Overdue ${absHours}h`;
  }
  return absDays >= 1 ? `Due in ${absDays}d` : `Due in ${absHours}h`;
}

function formatDueDate(dueAt: string): string {
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return dueAt;
  return date.toLocaleString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function TasksPanel({
  tasks,
  fetchedAt,
  busy,
  sessionReady,
  error,
  onRefresh
}: TasksPanelProps) {
  const [courseFilter, setCourseFilter] = useState("all");

  const courseOptions = useMemo(() => {
    const unique = new Set<string>();
    for (const task of tasks) unique.add(task.courseName);
    return [...unique].sort((a, b) => a.localeCompare(b));
  }, [tasks]);

  const filtered = useMemo(() => {
    if (courseFilter === "all") return tasks;
    return tasks.filter((task) => task.courseName === courseFilter);
  }, [tasks, courseFilter]);

  return (
    <section className={styles.panel} aria-labelledby="tasks-heading">
      <div className={styles.panelHeader}>
        <div>
          <h2 id="tasks-heading" className={styles.panelTitle}>
            Upcoming homework
          </h2>
          <p className={styles.panelMeta}>
            {fetchedAt
              ? `Updated ${new Date(fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
              : "From SPeCTRUM timeline"}
          </p>
        </div>

        <div className={styles.headerActions}>
          {courseOptions.length > 1 && (
            <select
              aria-label="Filter by course"
              value={courseFilter}
              onChange={(e) => setCourseFilter(e.target.value)}
              className={styles.selectInput}
            >
              <option value="all">All courses ({tasks.length})</option>
              {courseOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={!sessionReady || busy}
            className={styles.buttonPrimary}
          >
            <IconRefresh size={14} className={busy ? styles.spin : undefined} />
            <span>{busy ? "Loading" : "Refresh"}</span>
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className={styles.errorBanner}>
          <IconAlert size={16} className={styles.inlineIcon} />
          <span>{error}</span>
        </p>
      )}

      {!sessionReady ? (
        <div className={styles.emptyState}>
          <p className={styles.helperText}>
            Save a valid <code>MoodleSession</code> cookie on the Attendance tab to load upcoming homework from SPeCTRUM.
          </p>
        </div>
      ) : busy && tasks.length === 0 ? (
        <div className={styles.emptyState}>
          <LatticeLoader />
          <p className={styles.metaText}>Fetching SPeCTRUM timeline</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className={styles.emptyState}>
          <p className={styles.helperText}>
            {fetchedAt
              ? "No upcoming homework or deadlines found in your SPeCTRUM timeline."
              : "Click Refresh to fetch upcoming assignments and quizzes from SPeCTRUM."}
          </p>
        </div>
      ) : (
        <ul className={styles.taskList}>
          {filtered.map((task) => {
            const isOverdue = task.overdue || Date.parse(task.dueAt) < Date.now();
            return (
              <li key={task.id} className={styles.taskRow}>
                <div className={styles.taskMain}>
                  <div className={styles.taskTitleRow}>
                    <span className={styles.taskName}>{task.name}</span>
                    <span className={styles.quietTag}>{task.activityName}</span>
                  </div>
                  <div className={styles.taskMeta}>
                    <span>{task.courseName}</span>
                    <span aria-hidden="true">·</span>
                    <span className={styles.monoMeta}>{formatDueDate(task.dueAt)}</span>
                  </div>
                </div>
                <div className={styles.taskActions}>
                  <span
                    className={`${styles.quietTag} ${isOverdue ? styles.tagWarn : styles.tagAccent}`}
                  >
                    {formatCountdown(task.dueAt, task.overdue)}
                  </span>
                  <a
                    href={task.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.buttonGhost}
                  >
                    <span>Open</span>
                    <IconExternalLink size={13} />
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
