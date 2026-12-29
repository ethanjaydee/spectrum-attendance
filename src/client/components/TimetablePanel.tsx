import { useMemo, useState, type FormEvent } from "react";
import type { CourseEntry, DayOfWeek, TimetableSlot } from "../../shared/types";
import { IconAlert, IconExternalLink, IconPlus, IconSync, IconTrash } from "./Icons";
import styles from "../styles.module.css";

const DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const DAY_INDEX_MAP: Record<number, DayOfWeek | undefined> = {
  1: "Mon",
  2: "Tue",
  3: "Wed",
  4: "Thu",
  5: "Fri"
};

interface TimetablePanelProps {
  slots: TimetableSlot[];
  courses: CourseEntry[];
  busy: boolean;
  sessionReady: boolean;
  error: string | null;
  onSync: () => Promise<void>;
  onSaveSlots: (nextSlots: TimetableSlot[]) => Promise<boolean>;
}

export function TimetablePanel({
  slots,
  courses,
  busy,
  sessionReady,
  error,
  onSync,
  onSaveSlots
}: TimetablePanelProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [courseName, setCourseName] = useState("");
  const [day, setDay] = useState<DayOfWeek>("Mon");
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("11:00");
  const [location, setLocation] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const todayDay = DAY_INDEX_MAP[new Date().getDay()];

  const courseOptions = useMemo(() => {
    const map = new Map<string, string | undefined>();
    for (const entry of courses) {
      if (!map.has(entry.courseName)) {
        map.set(entry.courseName, entry.courseUrl);
      }
    }
    return [...map.entries()].map(([name, url]) => ({ name, url }));
  }, [courses]);

  const slotsByDay = useMemo(() => {
    const grouped: Record<DayOfWeek, TimetableSlot[]> = {
      Mon: [],
      Tue: [],
      Wed: [],
      Thu: [],
      Fri: []
    };
    for (const slot of slots) {
      grouped[slot.day].push(slot);
    }
    for (const d of DAYS) {
      grouped[d].sort((a, b) => a.startTime.localeCompare(b.startTime));
    }
    return grouped;
  }, [slots]);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    const trimmedName = courseName.trim();
    if (!trimmedName) {
      setLocalError("Enter a course name.");
      return;
    }
    if (!startTime || !endTime || startTime >= endTime) {
      setLocalError("Start time must be earlier than end time.");
      return;
    }
    setLocalError(null);
    const matched = courseOptions.find(
      (opt) => opt.name.toLowerCase() === trimmedName.toLowerCase()
    );
    const newSlot: TimetableSlot = {
      id: `slot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      day,
      startTime,
      endTime,
      courseName: trimmedName,
      location: location.trim() || undefined,
      courseUrl: matched?.url
    };
    const ok = await onSaveSlots([...slots, newSlot]);
    if (ok) {
      setCourseName("");
      setLocation("");
      setFormOpen(false);
    }
  }

  async function handleRemove(id: string) {
    await onSaveSlots(slots.filter((slot) => slot.id !== id));
  }

  const shownError = localError ?? error;

  return (
    <section className={styles.panel} aria-labelledby="timetable-heading">
      <div className={styles.panelHeader}>
        <div>
          <h2 id="timetable-heading" className={styles.panelTitle}>
            Weekly timetable
          </h2>
          <p className={styles.panelMeta}>
            {slots.length === 0
              ? "Add your Mon–Fri classes to keep them alongside attendance"
              : `${slots.length} ${slots.length === 1 ? "class" : "classes"} scheduled`}
          </p>
        </div>

        <div className={styles.headerActions}>
          <button
            type="button"
            onClick={() => void onSync()}
            disabled={!sessionReady || busy}
            className={styles.buttonSecondary}
          >
            <IconSync size={14} className={busy ? styles.spin : undefined} />
            <span>{busy ? "Syncing" : "Sync from SPeCTRUM"}</span>
          </button>
          <button
            type="button"
            onClick={() => setFormOpen((open) => !open)}
            disabled={busy}
            className={formOpen ? styles.buttonGhost : styles.buttonPrimary}
          >
            <IconPlus size={14} />
            <span>{formOpen ? "Close form" : "Add class"}</span>
          </button>
        </div>
      </div>

      {shownError && (
        <p role="alert" className={styles.errorBanner}>
          <IconAlert size={16} className={styles.inlineIcon} />
          <span>{shownError}</span>
        </p>
      )}

      {formOpen && (
        <form onSubmit={(e) => void handleAdd(e)} className={styles.timetableForm}>
          <div className={styles.timetableFormField}>
            <label htmlFor="tt-course" className={styles.fieldLabel}>
              Course
            </label>
            <input
              id="tt-course"
              type="text"
              list="tt-course-suggestions"
              placeholder="e.g. WIX1001"
              value={courseName}
              onChange={(e) => setCourseName(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
            <datalist id="tt-course-suggestions">
              {courseOptions.map((opt) => (
                <option key={opt.name} value={opt.name} />
              ))}
            </datalist>
          </div>

          <div className={styles.timetableFormField}>
            <label htmlFor="tt-day" className={styles.fieldLabel}>
              Day
            </label>
            <select
              id="tt-day"
              value={day}
              onChange={(e) => setDay(e.target.value as DayOfWeek)}
              disabled={busy}
              className={styles.input}
            >
              {DAYS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.timetableFormField}>
            <label htmlFor="tt-start" className={styles.fieldLabel}>
              Start
            </label>
            <input
              id="tt-start"
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
          </div>

          <div className={styles.timetableFormField}>
            <label htmlFor="tt-end" className={styles.fieldLabel}>
              End
            </label>
            <input
              id="tt-end"
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
          </div>

          <div className={styles.timetableFormField}>
            <label htmlFor="tt-room" className={styles.fieldLabel}>
              Room (optional)
            </label>
            <input
              id="tt-room"
              type="text"
              placeholder="e.g. DK1"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
          </div>

          <div className={styles.timetableFormSubmit}>
            <button type="submit" disabled={busy} className={styles.buttonPrimary}>
              {busy ? "Saving" : "Save class"}
            </button>
          </div>
        </form>
      )}

      <div className={styles.timetableGrid} role="list" aria-label="Weekday schedule">
        {DAYS.map((d) => {
          const isToday = d === todayDay;
          const daySlots = slotsByDay[d];
          return (
            <div
              key={d}
              role="listitem"
              className={`${styles.timetableColumn} ${isToday ? styles.timetableColumnToday : ""}`}
            >
              <div className={styles.timetableDayHeader}>
                <span className={styles.timetableDayName}>{d}</span>
                {isToday && <span className={`${styles.quietTag} ${styles.tagAccent}`}>Today</span>}
              </div>

              {daySlots.length === 0 ? (
                <p className={styles.timetableEmpty}>No classes</p>
              ) : (
                <div className={styles.timetableSlots}>
                  {daySlots.map((slot) => (
                    <article key={slot.id} className={styles.timetableSlot}>
                      <div className={styles.timetableSlotTop}>
                        <span className={styles.monoMeta}>
                          {slot.startTime} – {slot.endTime}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleRemove(slot.id)}
                          disabled={busy}
                          aria-label={`Remove ${slot.courseName} on ${slot.day}`}
                          className={styles.iconButton}
                        >
                          <IconTrash size={13} />
                        </button>
                      </div>
                      <div className={styles.timetableSlotTitle}>{slot.courseName}</div>
                      {slot.location && (
                        <div className={styles.metaText}>{slot.location}</div>
                      )}
                      {slot.courseUrl && (
                        <a
                          href={slot.courseUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={styles.timetableCourseLink}
                        >
                          <span>Course page</span>
                          <IconExternalLink size={11} />
                        </a>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
