import { AppError } from "./parser.js";

const STEEL_API_ORIGIN = "https://api.steel.dev";
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const HTTP_TIMEOUT_MS = 10_000;
const CDP_TIMEOUT_MS = 10_000;
const REMOTE_SESSION_TIMEOUT_MS = 300_000;

const MAYA_EXTRACT_EXPR = `(() => {
  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const padTime = (t) => { const [h, m] = t.split(":"); return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0"); };
  const normOcc = (r) => String(r || "").trim().toUpperCase().replace(/^0+(?=\\d)/, "");
  const headers = [];
  for (const el of document.querySelectorAll("th, div, span, td")) {
    if (el.children.length > 3) continue;
    const text = (el.textContent || "").replace(/\\s+/g, " ").trim();
    const m = /\\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\\b/i.exec(text);
    if (!m || text.length > 24) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const day = m[1].charAt(0).toUpperCase() + m[1].slice(1, 3).toLowerCase();
    if (!DAYS.includes(day)) continue;
    headers.push({ day, centerX: rect.left + rect.width / 2, top: rect.top });
  }
  const byDay = new Map();
  for (const h of headers) {
    const prev = byDay.get(h.day);
    if (!prev || h.top < prev.top) byDay.set(h.day, h);
  }
  const dayHeaders = [...byDay.values()];
  const matchDay = (rect, text) => {
    if (dayHeaders.length >= 2) {
      const cx = rect.left + rect.width / 2;
      let best = dayHeaders[0];
      let bestDist = Math.abs(cx - best.centerX);
      for (const h of dayHeaders.slice(1)) {
        const d = Math.abs(cx - h.centerX);
        if (d < bestDist) { best = h; bestDist = d; }
      }
      if (best) return best.day;
    }
    const dm = /\\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?\\b/i.exec(text);
    return dm ? dm[1].charAt(0).toUpperCase() + dm[1].slice(1, 3).toLowerCase() : "Mon";
  };
  const codeRe = /Code:\\s*([A-Z]{2,4}\\d{4})/i;
  const occRe = /Occ(?:urrence)?\\s*[:#-]?\\s*([0-9]+[A-Za-z]?)/i;
  const timeRe = /(\\d{1,2}:\\d{2})\\s*[-–]\\s*(\\d{1,2}:\\d{2})/;
  const candidates = [];
  for (const el of document.querySelectorAll("div, td, li, article, section")) {
    const text = (el.textContent || "").replace(/\\s+/g, " ").trim();
    if (text.length > 500 || !codeRe.test(text) || !occRe.test(text)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    candidates.push(el);
  }
  const cards = candidates.filter((el) => !candidates.some((o) => o !== el && el.contains(o)));
  const seen = new Set();
  const slots = [];
  for (const card of cards) {
    const text = (card.textContent || "").replace(/\\s+/g, " ").trim();
    const cm = codeRe.exec(text);
    const om = occRe.exec(text);
    if (!cm || !om) continue;
    const courseCode = cm[1].toUpperCase();
    const occ = normOcc(om[1]);
    const tm = timeRe.exec(text);
    const startTime = tm ? padTime(tm[1]) : "08:00";
    const endTime = tm ? padTime(tm[2]) : "10:00";
    const day = matchDay(card.getBoundingClientRect(), text);
    const typeM = /\\b(Lecture|Tutorial|Lab|Practical|Seminar)\\b/i.exec(text);
    const locM = /(?:Room|Venue|Location)\\s*:\\s*([^,;|\\n]{2,40})/i.exec(text);
    const id = courseCode + "|" + occ + "|" + day + "|" + startTime + "|" + endTime;
    if (seen.has(id)) continue;
    seen.add(id);
    slots.push({
      id, courseCode, occ, day, startTime, endTime,
      activityType: typeM ? typeM[1] : undefined,
      location: locM ? locM[1].trim() : undefined
    });
  }
  return slots;
})()`;

export function validateSteelSessionId(raw: unknown): string {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!SESSION_ID_RE.test(id)) {
    throw new AppError("VALIDATION_ERROR", "Invalid remote login sessionId", 400);
  }
  return id;
}

function appendApiKey(wsUrl: string, apiKey: string): string {
  const parsed = new URL(wsUrl);
  parsed.searchParams.set("apiKey", apiKey);
  return parsed.toString();
}

type CdpSend = (
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string
) => Promise<Record<string, unknown>>;

async function runCdpCommands<T>(
  wsUrl: string,
  WebSocketImpl: typeof WebSocket,
  fn: (send: CdpSend) => Promise<T>
): Promise<T> {
  const ws = new WebSocketImpl(wsUrl);
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  const rejectAll = (err: Error) => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  ws.addEventListener("message", (event) => {
    try {
      const text = typeof event.data === "string" ? event.data : String(event.data);
      const msg = JSON.parse(text) as {
        id?: number;
        result?: Record<string, unknown>;
        error?: { message?: string };
      };
      if (typeof msg.id !== "number") return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || "CDP command failed"));
      } else {
        entry.resolve(msg.result ?? {});
      }
    } catch {
      // ignore non-JSON or malformed CDP frames
    }
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out connecting to remote browser"));
    }, CDP_TIMEOUT_MS);

    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new Error("Failed to connect to remote browser WebSocket"));
      },
      { once: true }
    );
  });

  const send: CdpSend = (method, params, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, CDP_TIMEOUT_MS);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
      const payload: Record<string, unknown> = { id, method };
      if (params) payload.params = params;
      if (sessionId) payload.sessionId = sessionId;
      ws.send(JSON.stringify(payload));
    });

  try {
    return await fn(send);
  } finally {
    rejectAll(new Error("Remote browser WebSocket closed"));
    try {
      ws.close();
    } catch {
      // ignore close errors
    }
  }
}

interface SteelSessionPayload {
  id?: string;
  status?: string;
  debugUrl?: string;
  websocketUrl?: string;
}

export function createSteelClient(deps: { fetchImpl?: typeof fetch; WebSocketImpl?: typeof WebSocket } = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const WebSocketImpl = deps.WebSocketImpl ?? WebSocket;

  return {
    async startSession(
      apiKey: string,
      initialUrl: string,
      opts?: { isMobile?: boolean }
    ): Promise<{ sessionId: string; liveViewUrl: string }> {
      let res: Response;
      try {
        const sessionBody = opts?.isMobile
          ? { timeout: REMOTE_SESSION_TIMEOUT_MS, deviceConfig: { device: "mobile" } }
          : { timeout: REMOTE_SESSION_TIMEOUT_MS, fullscreen: true };
        res = await fetchImpl(`${STEEL_API_ORIGIN}/v1/sessions`, {
          method: "POST",
          headers: {
            "Steel-Api-Key": apiKey,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(sessionBody),
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network error";
        throw new AppError("UPSTREAM_ERROR", `Steel session creation failed: ${msg}`, 502);
      }

      if (!res.ok) {
        throw new AppError("UPSTREAM_ERROR", `Steel returned HTTP ${res.status}`, 502);
      }

      const data = (await res.json()) as SteelSessionPayload;
      const sessionId = validateSteelSessionId(data.id);
      if (
        typeof data.debugUrl !== "string" ||
        !data.debugUrl.startsWith("https://") ||
        typeof data.websocketUrl !== "string" ||
        !data.websocketUrl
      ) {
        throw new AppError("UPSTREAM_ERROR", "Steel response missing live view or WebSocket URL", 502);
      }

      try {
        await runCdpCommands(appendApiKey(data.websocketUrl, apiKey), WebSocketImpl, async (send) => {
          const targetsRes = await send("Target.getTargets");
          const targetInfos = Array.isArray(targetsRes.targetInfos)
            ? (targetsRes.targetInfos as Array<{ targetId?: string; type?: string }>)
            : [];
          const pageTarget = targetInfos.find((t) => t.type === "page" && t.targetId);
          if (!pageTarget?.targetId) return;
          const attached = await send("Target.attachToTarget", {
            targetId: pageTarget.targetId,
            flatten: true
          });
          const targetSessionId = typeof attached.sessionId === "string" ? attached.sessionId : undefined;
          if (!targetSessionId) return;
          await send("Page.navigate", { url: initialUrl }, targetSessionId);
          if (opts?.isMobile) {
            try {
              const win = await send("Browser.getWindowForTarget", {
                targetId: pageTarget.targetId
              });
              if (typeof win.windowId === "number") {
                await send("Browser.setWindowBounds", {
                  windowId: win.windowId,
                  bounds: { windowState: "fullscreen" }
                });
              }
            } catch {
              // Best-effort fullscreen to hide browser tabs inside portrait mobile window
            }
          }
        });
      } catch {
        // Non-fatal: still return the live browser session so the user can navigate inside it
      }

      const liveUrl = new URL(data.debugUrl);
      liveUrl.searchParams.set("interactive", "true");
      liveUrl.searchParams.set("showControls", "false");

      return { sessionId, liveViewUrl: liveUrl.toString() };
    },

    async readSpectrumCookie(
      apiKey: string,
      rawSessionId: string
    ): Promise<{
      active: boolean;
      moodleSession: string | null;
      launchTokenUrl?: string | null;
      pageUrl?: string | null;
    }> {
      const sessionId = validateSteelSessionId(rawSessionId);
      let res: Response;
      try {
        res = await fetchImpl(`${STEEL_API_ORIGIN}/v1/sessions/${sessionId}`, {
          method: "GET",
          headers: { "Steel-Api-Key": apiKey },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network error";
        throw new AppError("UPSTREAM_ERROR", `Steel session lookup failed: ${msg}`, 502);
      }

      if (res.status === 404) {
        return { active: false, moodleSession: null };
      }
      if (!res.ok) {
        throw new AppError("UPSTREAM_ERROR", `Steel returned HTTP ${res.status}`, 502);
      }

      const data = (await res.json()) as SteelSessionPayload;
      if (data.status === "released" || data.status === "failed" || !data.websocketUrl) {
        return { active: false, moodleSession: null };
      }

      return runCdpCommands(appendApiKey(data.websocketUrl, apiKey), WebSocketImpl, async (send) => {
        const cookiesRes = await send("Storage.getCookies");
        const cookies = Array.isArray(cookiesRes.cookies)
          ? (cookiesRes.cookies as Array<{ name?: string; value?: string; domain?: string }>)
          : [];
        const match = cookies.find(
          (c) =>
            c.name === "MoodleSession" &&
            typeof c.domain === "string" &&
            c.domain.includes("spectrum.um.edu.my") &&
            typeof c.value === "string" &&
            c.value.length > 0
        );
        const moodleSession = match?.value ?? null;
        let launchTokenUrl: string | null = null;
        let pageUrl: string | null = null;
        if (moodleSession) {
          try {
            const targetsRes = await send("Target.getTargets");
            const targetInfos = Array.isArray(targetsRes.targetInfos)
              ? (targetsRes.targetInfos as Array<{ targetId?: string; type?: string }>)
              : [];
            const pageTarget = targetInfos.find((t) => t.type === "page" && t.targetId);
            if (pageTarget?.targetId) {
              const attached = await send("Target.attachToTarget", {
                targetId: pageTarget.targetId,
                flatten: true
              });
              const targetSessionId =
                typeof attached.sessionId === "string" ? attached.sessionId : undefined;
              if (targetSessionId) {
                const evalRes = await send(
                  "Runtime.evaluate",
                  {
                    expression:
                      '(() => ({ pageUrl: location.href, launchTokenUrl: document.querySelector(\'a[href^="moodlemobile://token="]\')?.getAttribute(\'href\') || null }))()',
                    returnByValue: true
                  },
                  targetSessionId
                );
                const val = (evalRes.result as { value?: { pageUrl?: unknown; launchTokenUrl?: unknown } } | undefined)
                  ?.value;
                if (typeof val?.pageUrl === "string") pageUrl = val.pageUrl;
                if (typeof val?.launchTokenUrl === "string") launchTokenUrl = val.launchTokenUrl;
              }
            }
          } catch {
            // Best-effort token extraction; never fail the cookie read
          }
        }

        return { active: true, moodleSession, launchTokenUrl, pageUrl };
      });
    },

    async typeText(
      apiKey: string,
      rawSessionId: string,
      text: string,
      submit = false
    ): Promise<{ active: boolean }> {
      const sessionId = validateSteelSessionId(rawSessionId);
      let res: Response;
      try {
        res = await fetchImpl(`${STEEL_API_ORIGIN}/v1/sessions/${sessionId}`, {
          method: "GET",
          headers: { "Steel-Api-Key": apiKey },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network error";
        throw new AppError("UPSTREAM_ERROR", `Steel session lookup failed: ${msg}`, 502);
      }

      if (res.status === 404) {
        return { active: false };
      }
      if (!res.ok) {
        throw new AppError("UPSTREAM_ERROR", `Steel returned HTTP ${res.status}`, 502);
      }

      const data = (await res.json()) as SteelSessionPayload;
      if (data.status === "released" || data.status === "failed" || !data.websocketUrl) {
        return { active: false };
      }

      await runCdpCommands(appendApiKey(data.websocketUrl, apiKey), WebSocketImpl, async (send) => {
        const targetsRes = await send("Target.getTargets");
        const targetInfos = Array.isArray(targetsRes.targetInfos)
          ? (targetsRes.targetInfos as Array<{ targetId?: string; type?: string }>)
          : [];
        const pageTarget = targetInfos.find((t) => t.type === "page" && t.targetId);
        if (!pageTarget?.targetId) return;
        const attached = await send("Target.attachToTarget", {
          targetId: pageTarget.targetId,
          flatten: true
        });
        const targetSessionId = typeof attached.sessionId === "string" ? attached.sessionId : undefined;
        if (!targetSessionId) return;
        await send("Input.insertText", { text }, targetSessionId);
        if (submit) {
          await send(
            "Input.dispatchKeyEvent",
            {
              type: "keyDown",
              key: "Enter",
              code: "Enter",
              windowsVirtualKeyCode: 13,
              nativeVirtualKeyCode: 13
            },
            targetSessionId
          );
          await send(
            "Input.dispatchKeyEvent",
            {
              type: "keyUp",
              key: "Enter",
              code: "Enter",
              windowsVirtualKeyCode: 13,
              nativeVirtualKeyCode: 13
            },
            targetSessionId
          );
        }
      });

      return { active: true };
    },

    async readMayaSlots(
      apiKey: string,
      rawSessionId: string
    ): Promise<{ active: boolean; slots: unknown[] }> {
      const sessionId = validateSteelSessionId(rawSessionId);
      let res: Response;
      try {
        res = await fetchImpl(`${STEEL_API_ORIGIN}/v1/sessions/${sessionId}`, {
          method: "GET",
          headers: { "Steel-Api-Key": apiKey },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network error";
        throw new AppError("UPSTREAM_ERROR", `Steel session lookup failed: ${msg}`, 502);
      }

      if (res.status === 404) {
        return { active: false, slots: [] };
      }
      if (!res.ok) {
        throw new AppError("UPSTREAM_ERROR", `Steel returned HTTP ${res.status}`, 502);
      }

      const data = (await res.json()) as SteelSessionPayload;
      if (data.status === "released" || data.status === "failed" || !data.websocketUrl) {
        return { active: false, slots: [] };
      }

      const slots = await runCdpCommands(
        appendApiKey(data.websocketUrl, apiKey),
        WebSocketImpl,
        async (send) => {
          const targetsRes = await send("Target.getTargets");
          const targetInfos = Array.isArray(targetsRes.targetInfos)
            ? (targetsRes.targetInfos as Array<{ targetId?: string; type?: string }>)
            : [];
          const pageTarget = targetInfos.find((t) => t.type === "page" && t.targetId);
          if (!pageTarget?.targetId) return [];
          const attached = await send("Target.attachToTarget", {
            targetId: pageTarget.targetId,
            flatten: true
          });
          const targetSessionId = typeof attached.sessionId === "string" ? attached.sessionId : undefined;
          if (!targetSessionId) return [];
          const evalRes = await send(
            "Runtime.evaluate",
            { expression: MAYA_EXTRACT_EXPR, returnByValue: true },
            targetSessionId
          );
          const resultObj = evalRes.result as { value?: unknown } | undefined;
          return Array.isArray(resultObj?.value) ? resultObj.value : [];
        }
      );

      return { active: true, slots };
    },

    async releaseSession(apiKey: string, rawSessionId: string): Promise<void> {
      const sessionId = validateSteelSessionId(rawSessionId);
      try {
        const res = await fetchImpl(`${STEEL_API_ORIGIN}/v1/sessions/${sessionId}/release`, {
          method: "POST",
          headers: { "Steel-Api-Key": apiKey },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
        });
        if (!res.ok && res.status !== 404) {
          throw new AppError("UPSTREAM_ERROR", `Steel release returned HTTP ${res.status}`, 502);
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        const msg = err instanceof Error ? err.message : "Network error";
        throw new AppError("UPSTREAM_ERROR", `Steel release failed: ${msg}`, 502);
      }
    }
  };
}

export type SteelClient = ReturnType<typeof createSteelClient>;
