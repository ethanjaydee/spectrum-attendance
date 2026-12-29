import { useMemo } from "react";
import type { CourseAttendanceResult, CourseEntry, UpcomingTask } from "../../shared/types";
import { IconArrowRight, IconExternalLink } from "./Icons";
import styles from "../styles.module.css";

interface CoursesHubProps {
  courses: CourseEntry[];
  results: CourseAttendanceResult[];
  tasks: UpcomingTask[];
  tasksLoaded: boolean;
  onViewAttendance: () => void;
}

interface GroupedCourse {
  key: string;
  courseName: string;
  courseUrl?: string;
  attendanceLinks: number;
  sources: Set<"synced" | "manual">;
  openCount: number;
  taskCount: number;
}

export function CoursesHub({
  courses,
  results,
  tasks,
  tasksLoaded,
  onViewAttendance
}: CoursesHubProps) {
  const groupedCourses = useMemo(() => {
    const map = new Map<string, GroupedCourse>();
    const openByAttendanceUrl = new Map<string, number>();
    for (const r of results) {
      openByAttendanceUrl.set(r.course.attendanceUrl, r.openSessions.length);
    }

    for (const entry of courses) {
      const key = entry.courseUrl ?? entry.courseName.toLowerCase();
      let group = map.get(key);
      if (!group) {
        group = {
          key,
          courseName: entry.courseName,
          courseUrl: entry.courseUrl,
          attendanceLinks: 0,
          sources: new Set(),
          openCount: 0,
          taskCount: 0
        };
        map.set(key, group);
      }
      group.attendanceLinks += 1;
      group.sources.add(entry.source);
      group.openCount += openByAttendanceUrl.get(entry.attendanceUrl) ?? 0;
    }

    if (tasksLoaded) {
      for (const task of tasks) {
        const matchKey =
          (task.courseUrl && map.has(task.courseUrl) ? task.courseUrl : undefined) ??
          [...map.values()].find(
            (g) => g.courseName.toLowerCase() === task.courseName.toLowerCase()
          )?.key;
        if (matchKey) {
          const group = map.get(matchKey);
          if (group) group.taskCount += 1;
        }
      }
    }

    return [...map.values()].sort((a, b) => a.courseName.localeCompare(b.courseName));
  }, [courses, results, tasks, tasksLoaded]);

  return (
    <section className={styles.panel} aria-labelledby="courses-hub-heading">
      <div className={styles.panelHeader}>
        <div>
          <h2 id="courses-hub-heading" className={styles.panelTitle}>
            Courses hub
          </h2>
          <p className={styles.panelMeta}>
            {groupedCourses.length} unique {groupedCourses.length === 1 ? "course" : "courses"} across {courses.length} attendance {courses.length === 1 ? "link" : "links"}
          </p>
        </div>
        <button type="button" onClick={onViewAttendance} className={styles.buttonGhost}>
          <span>View attendance</span>
          <IconArrowRight size={14} />
        </button>
      </div>

      {groupedCourses.length === 0 ? (
        <div className={styles.emptyState}>
          <p className={styles.helperText}>
            No courses tracked yet. Sync your SPeCTRUM courses from the Attendance tab first.
          </p>
        </div>
      ) : (
        <div className={styles.coursesHubGrid}>
          {groupedCourses.map((course) => {
            const sourceLabel =
              course.sources.size === 2
                ? "Synced + manual"
                : course.sources.has("manual")
                  ? "Manual"
                  : "Synced";
            return (
              <article key={course.key} className={styles.courseHubCard}>
                <div className={styles.rowBetween}>
                  <h3 className={styles.courseHubTitle}>{course.courseName}</h3>
                  <span className={styles.quietTag}>{sourceLabel}</span>
                </div>

                <div className={styles.courseHubMetaRow}>
                  <span className={styles.monoMeta}>
                    {course.attendanceLinks} attendance {course.attendanceLinks === 1 ? "link" : "links"}
                  </span>
                  {results.length > 0 && (
                    <span
                      className={`${styles.quietTag} ${course.openCount > 0 ? styles.tagAccent : ""}`}
                    >
                      {course.openCount} open
                    </span>
                  )}
                  {tasksLoaded && (
                    <span className={styles.quietTag}>
                      {course.taskCount} {course.taskCount === 1 ? "task" : "tasks"}
                    </span>
                  )}
                </div>

                <div className={styles.courseHubActions}>
                  {course.courseUrl && (
                    <a
                      href={course.courseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.buttonGhost}
                    >
                      <span>Open course</span>
                      <IconExternalLink size={13} />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={onViewAttendance}
                    className={styles.buttonGhost}
                  >
                    <span>Attendance</span>
                    <IconArrowRight size={13} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
