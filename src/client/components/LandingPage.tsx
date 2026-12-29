import { IconArrowRight, IconCheck } from "./Icons";
import styles from "../styles.module.css";

interface LandingPageProps {
  sessionReady: boolean;
  courseCount: number;
  onOpenDashboard: () => void;
}

const STEPS = [
  {
    number: "01",
    title: "Paste MoodleSession",
    body: "Sign in to spectrum.um.edu.my normally, copy MoodleSession from DevTools, and save it to your local gitignored data folder."
  },
  {
    number: "02",
    title: "Sync your courses",
    body: "Pull Attendance activity links on demand, or add direct module URLs by hand. Manual entries stay intact across every sync."
  },
  {
    number: "03",
    title: "Submit and verify",
    body: "Each submission fetches a fresh Moodle sesskey before posting, then checks the returned HTML for recorded confirmation."
  }
];

const GUARDRAILS = [
  {
    title: "One-click and password sessions",
    body: "Marks open self-attendance and lecturer password fields without switching across course tabs."
  },
  {
    title: "Secret-gated proxy",
    body: "Binds to 127.0.0.1 locally or requires an HMAC-signed HttpOnly session cookie on Vercel, with encrypted secret storage and strict URL allowlists."
  },
  {
    title: "HTML-verified submissions",
    body: "Reads Moodle banners after every POST so wrong passwords, closed windows, and expired cookies surface cleanly."
  },
  {
    title: "Manual URL fallback",
    body: "If a SPeCTRUM theme update breaks course sync, saved URLs stay untouched and editable inside the dashboard."
  }
];

export function LandingPage({
  sessionReady,
  courseCount,
  onOpenDashboard
}: LandingPageProps) {
  return (
    <div className={styles.landing}>
      <section className={`${styles.hero} ${styles.enter}`} aria-labelledby="hero-heading">
        <div className={styles.heroCopy}>
          <h1 id="hero-heading" className={styles.heroTitle}>
            Mark SPeCTRUM attendance in one desk
          </h1>
          <p className={styles.heroSubtitle}>
            A personal React and Node desk for checking open Universiti Malaya classes, receiving
            Discord webhook alerts, and submitting attendance manually without digging through
            Moodle menus.
          </p>

          <div className={styles.heroActions}>
            <button type="button" onClick={onOpenDashboard} className={styles.buttonAccentLg}>
              <span>Open dashboard</span>
              <IconArrowRight size={16} />
            </button>
            <a href="#how-it-works" className={styles.buttonSecondaryLg}>
              How it works
            </a>
          </div>

          <p className={styles.statusLine}>
            <span className={`${styles.dot} ${sessionReady ? styles.dotPositive : styles.dotMuted}`} />
            <span className={styles.monoText}>
              {sessionReady
                ? `Connected · ${courseCount} tracked ${courseCount === 1 ? "course" : "courses"}`
                : "No session stored yet"}
            </span>
          </p>
        </div>

        <div className={styles.registerWindow} aria-label="Attendance register preview">
          <div className={styles.registerChrome}>
            <span className={styles.monoMeta}>127.0.0.1:3001</span>
            <span className={styles.monoMeta}>Semester register</span>
          </div>

          <div className={styles.registerRow}>
            <div className={styles.registerRowHead}>
              <div>
                <div className={styles.registerCode}>WIA2005</div>
                <div className={styles.registerCourse}>Algorithm Design and Analysis</div>
              </div>
              <span className={styles.registerTag}>Password required</span>
            </div>

            <div className={styles.registerMeta}>Mon 29 Dec · 10:00–12:00 · Week 10 lecture</div>

            <div className={styles.registerOptions} aria-hidden="true">
              <span className={`${styles.registerOption} ${styles.registerOptionActive}`}>Present</span>
              <span className={styles.registerOption}>Late</span>
              <span className={styles.registerOption}>Absent</span>
            </div>

            <div className={styles.registerFormRow}>
              <div className={styles.registerInput} aria-hidden="true">
                Session password
              </div>
              <span className={styles.registerSubmit}>Submit attendance</span>
            </div>
          </div>

          <div className={`${styles.registerRow} ${styles.registerRowQuiet}`}>
            <div className={styles.registerRowHead}>
              <div>
                <div className={styles.registerCode}>WIX2002</div>
                <div className={styles.registerCourse}>Project Management</div>
              </div>
              <span className={styles.registerRecorded}>
                <IconCheck size={16} />
                <span>Self-recorded</span>
              </span>
            </div>
            <div className={styles.registerMeta}>Mon 29 Dec · 08:00–10:00 · Week 10 lecture</div>
          </div>
        </div>
      </section>

      <section id="how-it-works" className={styles.ruledSection} aria-labelledby="how-heading">
        <h2 id="how-heading" className={styles.sectionTitleLg}>
          How it works
        </h2>
        <div className={styles.stepsStrip}>
          {STEPS.map((step) => (
            <div key={step.number} className={styles.stepItem}>
              <span className={styles.stepIndex}>{step.number}</span>
              <h3 className={styles.itemTitle}>{step.title}</h3>
              <p className={styles.itemBody}>{step.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className={styles.editorialSection} aria-labelledby="guardrails-heading">
        <div className={styles.editorialLead}>
          <h2 id="guardrails-heading" className={styles.sectionTitleLg}>
            Built for one desk
          </h2>
          <p className={styles.itemBody}>
            No cloud server, no browser extension, and no third-party storage. Every request stays
            between your desktop and SPeCTRUM.
          </p>
        </div>

        <div className={styles.ruledList}>
          {GUARDRAILS.map((item) => (
            <div key={item.title} className={styles.ruledListRow}>
              <h3 className={styles.itemTitle}>{item.title}</h3>
              <p className={styles.itemBody}>{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className={styles.closingRow} aria-labelledby="closing-heading">
        <h2 id="closing-heading" className={styles.closingTitle}>
          Ready for today&rsquo;s classes
        </h2>
        <button type="button" onClick={onOpenDashboard} className={styles.buttonAccentLg}>
          <span>Open dashboard</span>
          <IconArrowRight size={16} />
        </button>
      </section>
    </div>
  );
}
