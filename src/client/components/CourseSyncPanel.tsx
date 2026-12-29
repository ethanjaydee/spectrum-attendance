import { useState, type FormEvent } from "react";
import type { CourseEntry } from "../../shared/types";
import { IconAlert, IconPlus, IconSync, IconTrash } from "./Icons";
import LatticeLoader from "./reactbits/LatticeLoader";
import styles from "../styles.module.css";

interface CourseSyncPanelProps {
  courses: CourseEntry[];
  warnings: string[];
  mayaCourseCount?: number;
  filteredOut?: CourseEntry[];
  busy: boolean;
  sessionReady: boolean;
  error: string | null;
  onSync: () => Promise<void>;
  onSaveCourses: (courses: CourseEntry[]) => Promise<boolean>;
  onRestoreCourse?: (course: CourseEntry) => Promise<void>;
}

export function CourseSyncPanel({
  courses,
  warnings,
  mayaCourseCount = 0,
  filteredOut = [],
  busy,
  sessionReady,
  error,
  onSync,
  onSaveCourses,
  onRestoreCourse
}: CourseSyncPanelProps) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");

  async function handleAddManual(e: FormEvent) {
    e.preventDefault();
    const courseName = newName.trim();
    const attendanceUrl = newUrl.trim();
    if (!courseName || !attendanceUrl) return;

    const next: CourseEntry[] = [
      ...courses,
      {
        id: `manual-${Date.now()}`,
        courseName,
        attendanceUrl,
        source: "manual"
      }
    ];
    const ok = await onSaveCourses(next);
    if (ok) {
      setNewName("");
      setNewUrl("");
    }
  }

  async function handleRemove(attendanceUrl: string) {
    const next = courses.filter((c) => c.attendanceUrl !== attendanceUrl);
    await onSaveCourses(next);
  }

  return (
    <section className={styles.panel} aria-labelledby="courses-heading">
      <div className={styles.rowBetween}>
        <h2 id="courses-heading" className={styles.panelTitle}>
          Tracked courses
        </h2>
        <span className={styles.monoMeta}>{courses.length} saved</span>
      </div>

      <p className={styles.helperText}>
        Sync reads Attendance links from SPeCTRUM. Manual URLs stay intact across syncs.
      </p>

      {mayaCourseCount > 0 && (
        <p className={styles.metaText}>
          MAYA filter active: {mayaCourseCount} {mayaCourseCount === 1 ? "course" : "courses"}
        </p>
      )}

      <div className={styles.buttonPair}>
        <button
          type="button"
          disabled={busy || !sessionReady}
          onClick={() => void onSync()}
          className={styles.buttonSecondary}
        >
          <IconSync size={16} className={busy ? styles.spinIcon : undefined} />
          <span>{busy ? "Syncing" : "Sync"}</span>
        </button>
        <button
          type="button"
          onClick={() => setEditorOpen((prev) => !prev)}
          className={styles.buttonSecondary}
          aria-expanded={editorOpen}
        >
          {editorOpen ? "Hide list" : `Manage (${courses.length})`}
        </button>
      </div>

      {busy && (
        <div className={styles.loaderInlineBox} role="status">
          <LatticeLoader
            status="working"
            pattern="ripple"
            label="Syncing from SPeCTRUM"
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

      {warnings.length > 0 && (
        <ul className={styles.warningList} aria-label="Sync warnings">
          {warnings.map((w, idx) => (
            <li key={idx}>{w}</li>
          ))}
        </ul>
      )}

      {filteredOut.length > 0 && onRestoreCourse && (
        <details className={styles.connectDetails}>
          <summary className={styles.connectSummary}>
            Filtered out {filteredOut.length} other-OCC/unregistered {filteredOut.length === 1 ? "link" : "links"}
          </summary>
          <ul className={styles.courseList}>
            {filteredOut.map((course) => (
              <li key={course.attendanceUrl} className={styles.courseListItem}>
                <div className={styles.courseListText}>
                  <span className={styles.courseListName} title={course.courseName}>
                    {course.courseName}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onRestoreCourse(course)}
                  className={styles.buttonSmall}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {editorOpen && (
        <div className={styles.editorBlock}>
          {courses.length === 0 ? (
            <p className={styles.metaText}>No courses saved yet</p>
          ) : (
            <ul className={styles.courseList}>
              {courses.map((course) => (
                <li key={course.attendanceUrl} className={styles.courseListItem}>
                  <div className={styles.courseListText}>
                    <div className={styles.courseListTitleRow}>
                      <span className={styles.courseListName} title={course.courseName}>
                        {course.courseName}
                      </span>
                      <span className={styles.quietTag}>{course.source}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemove(course.attendanceUrl)}
                    className={styles.iconButton}
                    aria-label={`Remove ${course.courseName}`}
                    title="Remove course"
                  >
                    <IconTrash size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={handleAddManual} className={styles.stackForm}>
            <label htmlFor="manual-course-name" className={styles.fieldLabel}>
              Course name
            </label>
            <input
              id="manual-course-name"
              type="text"
              placeholder="WIA2005 Algorithm Design"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
            <label htmlFor="manual-attendance-url" className={styles.fieldLabel}>
              Attendance URL
            </label>
            <input
              id="manual-attendance-url"
              type="url"
              placeholder="https://spectrum.um.edu.my/mod/attendance/view.php?id=..."
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
            <button
              type="submit"
              disabled={busy || !newName.trim() || !newUrl.trim()}
              className={styles.buttonSecondary}
            >
              <IconPlus size={16} />
              <span>Add URL</span>
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
