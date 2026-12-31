import { useEffect, useRef, useState } from "react";
import { IconArrowRight, IconCheck } from "./Icons";
import GradientWaves from "./reactbits/GradientWaves";
import LatticeLoader from "./reactbits/LatticeLoader";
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
    body: "Sign in to spectrum.um.edu.my, copy MoodleSession from DevTools, and save it in the Session panel (stored locally or encrypted in Upstash Redis on Vercel)."
  },
  {
    number: "02",
    title: "Sync your courses",
    body: "Pull Attendance activity links on demand, or add direct module URLs by hand. Manual entries stay intact across every sync."
  },
  {
    number: "03",
    title: "Mark or get alerted",
    body: "Use one-click Mark Present in the desk when class opens, or connect a Discord webhook for alert-only notifications."
  }
];

const GUARDRAILS = [
  {
    title: "One-click and password sessions",
    body: "Pre-selects Present on open sessions and lets you type lecturer passwords right inside each card without juggling tabs."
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
    body: "If a SPeCTRUM theme update breaks course sync, saved URLs stay untouched and editable inside a compact scrollable list."
  }
];

// Self-playing story: class opens -> alert -> pick status -> submit -> recorded
const STEP_MS = [2200, 1100, 1300, 3200];

export function LandingPage({
  sessionReady,
  courseCount,
  onOpenDashboard
}: LandingPageProps) {
  const [step, setStep] = useState(0);
  const [motionOK, setMotionOK] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  const heroRef = useRef<HTMLElement | null>(null);
  const howRef = useRef<HTMLElement | null>(null);
  const guardrailsRef = useRef<HTMLElement | null>(null);
  const closingRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      const ok = !mq.matches;
      setMotionOK(ok);
      if (!ok) {
        setRevealed({ how: true, guardrails: true, closing: true });
      }
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // Scroll-linked subtle parallax on the hero WebGL canvas & demo card
  useEffect(() => {
    const heroEl = heroRef.current;
    if (!heroEl || !motionOK) {
      heroEl?.style.setProperty("--hero-scroll", "0");
      return;
    }

    let raf = 0;
    const update = () => {
      raf = 0;
      const progress = Math.min(1, Math.max(0, window.scrollY / 560));
      heroEl.style.setProperty("--hero-scroll", progress.toFixed(4));
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [motionOK]);

  // Staggered reveal for below-the-fold sections
  useEffect(() => {
    if (!motionOK) return;
    if (typeof IntersectionObserver === "undefined") {
      setRevealed({ how: true, guardrails: true, closing: true });
      return;
    }

    const targets: Array<[string, HTMLElement | null]> = [
      ["how", howRef.current],
      ["guardrails", guardrailsRef.current],
      ["closing", closingRef.current]
    ];

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const key = (entry.target as HTMLElement).dataset.revealKey;
            if (key) {
              setRevealed((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
              observer.unobserve(entry.target);
            }
          }
        }
      },
      { threshold: 0.14, rootMargin: "0px 0px -40px 0px" }
    );

    for (const [key, el] of targets) {
      if (el) {
        el.dataset.revealKey = key;
        observer.observe(el);
      }
    }

    return () => observer.disconnect();
  }, [motionOK]);

  useEffect(() => {
    if (!motionOK) {
      setStep(3);
      return;
    }
    const t = window.setTimeout(() => setStep((s) => (s + 1) % STEP_MS.length), STEP_MS[step]);
    return () => window.clearTimeout(t);
  }, [step, motionOK]);

  return (
    <div className={styles.landing}>
      <section ref={heroRef} className={styles.heroSection} aria-labelledby="hero-heading">
        <div className={styles.heroArt} aria-hidden="true">
          {motionOK && (
            <GradientWaves
              lightMode={true}
              backgroundColor="#F7F7F5"
              horizonColor="#E6ECF5"
              waveColor="#1D3B6E"
              crestColor="#C9D6EA"
              tilt={74}
              height={4}
              amplitude={2.2}
              waveScale={0.85}
              brightness={1.5}
              fogDepth={18}
              sheen={0.35}
              speed={0.22}
              opacity={0.9}
              grain={0}
              intro={true}
              mouseInteraction={true}
              parallaxStrength={0.3}
              mouseStrength={0.3}
              swellOnClick={true}
              quality="medium"
              dpr={1}
            />
          )}
        </div>

        <div className={`${styles.heroInner} ${styles.grid12}`}>
          <div className={`${styles.heroCopy} ${styles.colSpan5}`}>
            <h1 id="hero-heading" className={styles.heroTitle}>
              One desk for SPeCTRUM attendance
            </h1>
            <p className={styles.heroSubtitle}>
              Check open Universiti Malaya classes, trigger one-click submission when you are in
              class, and receive alert-only Discord pings without digging through Moodle menus.
            </p>

            <div className={styles.heroActions}>
              <button type="button" onClick={onOpenDashboard} className={styles.buttonAccentLg}>
                <span>Open dashboard</span>
                <IconArrowRight size={16} className={styles.ctaArrow} />
              </button>
              <a href="#how-it-works" className={styles.buttonSecondaryLg}>
                How it works
              </a>
            </div>

            <div className={styles.heroChips} aria-label="Workspace summary">
              <span className={styles.metaChip}>
                {sessionReady ? `${courseCount} ${courseCount === 1 ? "COURSE" : "COURSES"}` : "UM SPECTRUM"}
              </span>
              <span className={styles.metaChip}>ONE-CLICK PRESENT</span>
              <span className={styles.metaChip}>DISCORD ALERTS</span>
            </div>
          </div>

          <div className={`${styles.demoStage} ${styles.colSpan7} ${styles.heroParallaxCard} ${styles.enterMockup}`}>
            <div className={styles.registerWindow} role="img" aria-label="Animated preview of an attendance register being marked present">
              <div className={styles.registerChrome}>
                <span className={styles.monoMeta}>Semester register</span>
                <span className={styles.demoTag}>
                  <span className={styles.liveDot} />
                  Live preview
                </span>
              </div>

              <div className={styles.registerRow}>
                <div className={styles.registerRowHead}>
                  <div>
                    <div className={styles.registerCode}>WIA2005</div>
                    <div className={styles.registerCourse}>Algorithm Design and Analysis</div>
                  </div>
                  {step === 3 ? (
                    <span key="rec" className={styles.registerRecorded}>
                      <IconCheck size={16} />
                      <span>Present</span>
                    </span>
                  ) : (
                    <span key="open" className={styles.quietTag}>Open</span>
                  )}
                </div>

                <div className={styles.registerMeta}>Mon 29 Dec · 10:00–12:00 · Week 10 lecture</div>

                <div className={styles.registerOptions} aria-hidden="true">
                  {["Present", "Late", "Absent"].map((option) => (
                    <span
                      key={option}
                      className={`${styles.registerOption} ${
                        option === "Present" && step >= 1 ? styles.registerOptionActive : ""
                      }`}
                    >
                      {option}
                    </span>
                  ))}
                </div>

                <div className={styles.registerFormRow} aria-hidden="true">
                  <span
                    className={`${step === 3 ? styles.buttonSuccess : styles.buttonPrimary} ${styles.fakeButton} ${
                      step === 2 ? styles.fakeButtonPressed : ""
                    }`}
                  >
                    {step === 3 ? (
                      <>
                        <IconCheck size={16} />
                        <span>Recorded (Present)</span>
                      </>
                    ) : step === 2 ? (
                      "Submitting"
                    ) : (
                      "Mark Present"
                    )}
                  </span>
                  {step === 2 && (
                    <div className={styles.inlineLoader}>
                      <LatticeLoader
                        status="working"
                        pattern="spin"
                        label="Recording"
                        color="#1D3B6E"
                        cellSize={5}
                        gap={2}
                      />
                    </div>
                  )}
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

              <div className={styles.registerRow}>
                <div className={styles.registerRowHead}>
                  <span className={styles.registerCode}>Semester attendance</span>
                  <span className={styles.registerCode}>{step === 3 ? "94%" : "88%"}</span>
                </div>
                <div className={styles.meterTrack}>
                  <div className={styles.meterFill} style={{ transform: `scaleX(${step === 3 ? 0.94 : 0.88})` }} />
                </div>
              </div>
            </div>

            {step === 0 && (
              <div key="toast" className={styles.demoToast} aria-hidden="true">
                <span className={styles.liveDot} />
                <span>
                  <strong>Discord</strong> · WIA2005 is open now
                </span>
              </div>
            )}
            {step === 3 && (
              <div key="toast2" className={`${styles.demoToast} ${styles.demoToastLow}`} aria-hidden="true">
                <IconCheck size={14} />
                <span>Recorded · verified from Moodle</span>
              </div>
            )}
          </div>
        </div>
      </section>

      <div className={styles.landingBands}>
        <section
          ref={howRef}
          id="how-it-works"
          className={styles.ruledSection}
          aria-labelledby="how-heading"
        >
          <h2 id="how-heading" className={styles.sectionTitleLg}>
            How it works
          </h2>
          <div className={styles.grid12}>
            {STEPS.map((step, index) => (
              <div
                key={step.number}
                className={`${styles.stepItem} ${styles.colSpan4} ${styles.revealItem}`}
                data-visible={revealed.how ? "true" : "false"}
                style={{ transitionDelay: `${index * 60}ms` }}
              >
                <span className={styles.stepIndex}>{step.number}</span>
                <h3 className={styles.itemTitle}>{step.title}</h3>
                <p className={styles.itemBody}>{step.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section
          ref={guardrailsRef}
          className={styles.ruledSection}
          aria-labelledby="guardrails-heading"
        >
          <div className={styles.sectionHeadingRow}>
            <h2 id="guardrails-heading" className={styles.sectionTitleLg}>
              Built for one desk
            </h2>
            <p className={styles.sectionAside}>
              No browser extension, no third-party analytics, and strict origin checks
            </p>
          </div>

          <div className={styles.grid12}>
            {GUARDRAILS.map((item, index) => (
              <article
                key={item.title}
                className={`${styles.guardrailCard} ${styles.colSpan6} ${styles.revealItem}`}
                data-visible={revealed.guardrails ? "true" : "false"}
                style={{ transitionDelay: `${index * 60}ms` }}
              >
                <h3 className={styles.itemTitle}>{item.title}</h3>
                <p className={styles.itemBody}>{item.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section
          ref={closingRef}
          className={`${styles.closingSection} ${styles.grid12} ${styles.revealItem}`}
          data-visible={revealed.closing ? "true" : "false"}
          aria-labelledby="closing-heading"
        >
          <div className={styles.colSpan8}>
            <h2 id="closing-heading" className={styles.closingTitle}>
              Ready for today&rsquo;s classes
            </h2>
          </div>
          <div className={`${styles.colSpan4} ${styles.closingAction}`}>
            <button type="button" onClick={onOpenDashboard} className={styles.buttonAccentLg}>
              <span>Open dashboard</span>
              <IconArrowRight size={16} className={styles.ctaArrow} />
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
