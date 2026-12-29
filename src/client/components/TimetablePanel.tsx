import { useState, type FormEvent } from "react";
import type { DayOfWeek, MayaTimetable, MayaTimetableSlot } from "../../shared/types";
import { IconAlert, IconCheck, IconPlus, IconTrash } from "./Icons";
import styles from "../styles.module.css";

const DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri"];

function getTodayShort(): DayOfWeek {
  const idx = new Date().getDay(); // 0 = Sun, 1 = Mon...
  return DAYS[(idx + 6) % 7] ?? "Mon";
}

interface TimetablePanelProps {
  timetable: MayaTimetable;
  busy: boolean;
  sessionReady?: boolean;
  courseCount?: number;
  error: string | null;
  notice?: string | null;
  onSaveSlots: (slots: MayaTimetableSlot[]) => Promise<boolean>;
  onClear: () => Promise<void>;
  onSyncFromSpectrum?: () => Promise<void>;
}

export function TimetablePanel({
  timetable,
  busy,
  sessionReady = false,
  courseCount = 0,
  error,
  notice = null,
  onSaveSlots,
  onClear,
  onSyncFromSpectrum
}: TimetablePanelProps) {
  const [courseCode, setCourseCode] = useState("");
  const [occ, setOcc] = useState("");
  const [day, setDay] = useState<DayOfWeek>("Mon");
  const [startTime, setStartTime] = useState("08:00");
  const [endTime, setEndTime] = useState("10:00");
  const [activityType, setActivityType] = useState("");
  const [showWeekend, setShowWeekend] = useState(false);

  const visibleDays = showWeekend ? DAYS : WEEKDAYS;
  const today = getTodayShort();
  const byDay = new Map<DayOfWeek, MayaTimetableSlot[]>();
  for (const d of DAYS) byDay.set(d, []);
  for (const slot of timetable.slots) {
    byDay.get(slot.day)?.push(slot);
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => a.startTime.localeCompare(b.startTime));
  }

  async function handleAddSlot(e: FormEvent) {
    e.preventDefault();
    const code = courseCode.trim().toUpperCase();
    const normOcc = occ.trim().toUpperCase().replace(/^0+(?=\d)/, "");
    if (!code || !normOcc) return;

    const newSlot: MayaTimetableSlot = {
      id: `${code}|${normOcc}|${day}|${startTime}|${endTime}`,
      courseCode: code,
      occ: normOcc,
      day,
      startTime,
      endTime,
      activityType: activityType.trim() || undefined
    };

    const ok = await onSaveSlots([...timetable.slots, newSlot]);
    if (ok) {
      setCourseCode("");
      setOcc("");
      setActivityType("");
    }
  }

  async function handleRemoveSlot(id: string) {
    await onSaveSlots(timetable.slots.filter((s) => s.id !== id));
  }

  return (
    <section className={styles.panel} aria-labelledby="timetable-heading">
      <div className={styles.rowBetween}>
        <div>
          <h2 id="timetable-heading" className={styles.panelTitle}>
            Weekly timetable
          </h2>
          <p className={styles.helperText}>
            {timetable.syncedAt
              ? `Last synced ${new Date(timetable.syncedAt).toLocaleString()} · auto-filters SPeCTRUM courses by course code and OCC.`
              : "Pull recurring class schedules straight from SPeCTRUM Attendance modules, or add slots manually."}
          </p>
        </div>
        <div className={styles.buttonGroup}>
          {onSyncFromSpectrum && (
            <button
              type="button"
              disabled={busy || !sessionReady || courseCount === 0}
              onClick={() => void onSyncFromSpectrum()}
              className={styles.buttonPrimary}
            >
              {busy ? "Syncing..." : "Sync from SPeCTRUM"}
            </button>
          )}
          {timetable.slots.length > 0 && (
            <button
              type="button"
              aria-pressed={showWeekend}
              onClick={() => setShowWeekend((prev) => !prev)}
              className={styles.buttonSmall}
            >
              {showWeekend ? "Hide Sat–Sun" : "Show Sat–Sun"}
            </button>
          )}
          {timetable.slots.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onClear()}
              className={styles.buttonSmall}
            >
              <IconTrash size={16} />
              <span>Clear MAYA</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className={styles.errorBanner}>
          <IconAlert size={16} className={styles.inlineIcon} />
          <span>{error}</span>
        </p>
      )}

      {notice && (
        <p role="status" className={styles.successBanner}>
          <IconCheck size={16} className={styles.inlineIcon} />
          <span>{notice}</span>
        </p>
      )}

      {timetable.slots.length === 0 ? (
        <div className={styles.emptyState}>
          <p className={styles.emptyTitle}>No timetable synced yet</p>
          <p className={styles.metaText}>
            Click <strong>Sync from SPeCTRUM</strong> to extract recurring class times from your tracked Attendance modules, or add your slots below.
          </p>
        </div>
      ) : (
        <div
          className={`${styles.timetableGrid} ${showWeekend ? "" : styles.timetableGridWeekdays}`}
          aria-label="Weekly schedule"
        >
          {visibleDays.map((d) => {
            const slots = byDay.get(d) ?? [];
            const isToday = d === today;
            return (
              <div
                key={d}
                className={`${styles.timetableDay} ${isToday ? styles.timetableDayToday : ""}`}
              >
                <div className={styles.rowBetween}>
                  <span className={styles.timetableDayLabel}>{d}</span>
                  {isToday && <span className={styles.quietTag}>Today</span>}
                </div>
                {slots.length === 0 ? (
                  <p className={styles.metaText}>No classes</p>
                ) : (
                  slots.map((slot) => (
                    <div key={slot.id} className={styles.timetableSlot}>
                      <div className={styles.timetableSlotHead}>
                        <span className={styles.timetableSlotCode}>{slot.courseCode}</span>
                        <span className={`${styles.quietTag} ${styles.tagAccent}`}>
                          OCC {slot.occ}
                        </span>
                      </div>
                      {slot.courseName && (
                        <span className={styles.timetableSlotTitle}>{slot.courseName}</span>
                      )}
                      <span className={styles.monoMeta}>
                        {slot.startTime}–{slot.endTime}
                      </span>
                      {(slot.activityType || slot.location) && (
                        <span className={styles.metaText}>
                          {[slot.activityType, slot.location].filter(Boolean).join(" · ")}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRemoveSlot(slot.id)}
                        className={styles.timetableSlotDelete}
                        aria-label={`Remove ${slot.courseCode} OCC ${slot.occ} on ${slot.day}`}
                        title="Remove slot"
                      >
                        <IconTrash size={14} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}

      <details className={styles.connectDetails}>
        <summary className={styles.connectSummary}>Add timetable slot manually</summary>
        <form onSubmit={(e) => void handleAddSlot(e)} className={styles.timetableForm}>
          <label className={styles.timetableField}>
            <span className={styles.fieldLabel}>Course code</span>
            <input
              type="text"
              placeholder="WIX1002"
              value={courseCode}
              onChange={(e) => setCourseCode(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
          </label>
          <label className={styles.timetableField}>
            <span className={styles.fieldLabel}>OCC</span>
            <input
              type="text"
              placeholder="4"
              value={occ}
              onChange={(e) => setOcc(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
          </label>
          <label className={styles.timetableField}>
            <span className={styles.fieldLabel}>Day</span>
            <select
              value={day}
              onChange={(e) => setDay(e.target.value as DayOfWeek)}
              disabled={busy}
              className={styles.selectInput}
            >
              {DAYS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.timetableField}>
            <span className={styles.fieldLabel}>Start</span>
            <input
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
          </label>
          <label className={styles.timetableField}>
            <span className={styles.fieldLabel}>End</span>
            <input
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
          </label>
          <label className={styles.timetableField}>
            <span className={styles.fieldLabel}>Type (optional)</span>
            <input
              type="text"
              placeholder="Lecture"
              value={activityType}
              onChange={(e) => setActivityType(e.target.value)}
              disabled={busy}
              className={styles.input}
            />
          </label>
          <button
            type="submit"
            disabled={busy || !courseCode.trim() || !occ.trim()}
            className={styles.buttonSecondary}
          >
            <IconPlus size={16} />
            <span>Add slot</span>
          </button>
        </form>
      </details>
    </section>
  );
}
