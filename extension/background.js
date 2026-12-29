const DEFAULTS = {
  appUrl: "https://spectrum-attendance-nine.vercel.app",
  accessSecret: "",
  autoSync: true,
  lastSyncedValue: "",
  lastSyncedAt: null,
  lastError: null,
  lastMayaSyncedAt: null,
  lastMayaCount: 0
};

async function getConfig() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

async function syncCookieToApp(reason = "manual") {
  const config = await getConfig();
  const appUrl = (config.appUrl || "").trim().replace(/\/+$/, "");
  if (!appUrl) {
    const error = "Set your dashboard URL first.";
    await chrome.storage.local.set({ lastError: error });
    return { ok: false, error };
  }

  let cookie;
  try {
    cookie = await chrome.cookies.get({
      url: "https://spectrum.um.edu.my/",
      name: "MoodleSession"
    });
  } catch (err) {
    const error = err instanceof Error ? err.message : "Could not read MoodleSession cookie.";
    await chrome.storage.local.set({ lastError: error });
    return { ok: false, error };
  }

  if (!cookie || !cookie.value) {
    const error = "Sign in to spectrum.um.edu.my first";
    await chrome.storage.local.set({ lastError: error });
    return { ok: false, error };
  }

  if (reason === "auto" && cookie.value === config.lastSyncedValue) {
    return { ok: true, skipped: true };
  }

  const headers = { "Content-Type": "application/json" };
  if (config.accessSecret) {
    headers.Authorization = `Bearer ${config.accessSecret}`;
  }

  try {
    const res = await fetch(`${appUrl}/api/session`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ moodleSession: cookie.value })
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload || !payload.ok) {
      const error =
        (payload && payload.error && payload.error.message) ||
        `Sync failed (HTTP ${res.status})`;
      await chrome.storage.local.set({ lastError: error });
      return { ok: false, error };
    }

    const lastSyncedAt = new Date().toISOString();
    await chrome.storage.local.set({
      lastSyncedValue: cookie.value,
      lastSyncedAt,
      lastError: null
    });
    return { ok: true, lastSyncedAt };
  } catch (err) {
    const error = err instanceof Error ? err.message : "Could not reach your dashboard.";
    await chrome.storage.local.set({ lastError: error });
    return { ok: false, error };
  }
}

chrome.cookies.onChanged.addListener((changeInfo) => {
  if (
    changeInfo.removed ||
    changeInfo.cookie.name !== "MoodleSession" ||
    !changeInfo.cookie.domain.includes("spectrum.um.edu.my")
  ) {
    return;
  }
  getConfig()
    .then((config) => {
      if (config.autoSync !== false) {
        return syncCookieToApp("auto");
      }
      return undefined;
    })
    .catch(() => undefined);
});

async function syncMayaFromActiveTab() {
  const config = await getConfig();
  const appUrl = (config.appUrl || "").trim().replace(/\/+$/, "");
  if (!appUrl) {
    return { ok: false, error: "Set your dashboard URL first." };
  }

  const tabs = await chrome.tabs.query({ url: "https://maya.um.edu.my/*" });
  const targetTab = tabs.find((t) => t.active) || tabs[0];
  if (!targetTab || !targetTab.id) {
    return { ok: false, error: "Open your MAYA timetable tab first." };
  }

  let extracted;
  try {
    extracted = await chrome.tabs.sendMessage(targetTab.id, { type: "EXTRACT_MAYA_TIMETABLE" });
  } catch {
    return { ok: false, error: "Reload your MAYA tab and try again." };
  }

  if (!extracted || !extracted.ok) {
    return { ok: false, error: (extracted && extracted.error) || "Could not read MAYA timetable." };
  }

  const slots = Array.isArray(extracted.slots) ? extracted.slots : [];
  if (slots.length === 0) {
    return { ok: false, error: "No timetable classes found on the open MAYA page." };
  }

  const headers = { "Content-Type": "application/json" };
  if (config.accessSecret) {
    headers.Authorization = `Bearer ${config.accessSecret}`;
  }

  try {
    const res = await fetch(`${appUrl}/api/maya`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ slots })
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload || !payload.ok) {
      const error =
        (payload && payload.error && payload.error.message) ||
        `MAYA sync failed (HTTP ${res.status})`;
      await chrome.storage.local.set({ lastError: error });
      return { ok: false, error };
    }

    const lastMayaSyncedAt = new Date().toISOString();
    const count = (payload.data && Array.isArray(payload.data.slots) ? payload.data.slots.length : slots.length);
    await chrome.storage.local.set({
      lastMayaSyncedAt,
      lastMayaCount: count,
      lastError: null
    });
    return { ok: true, count, lastMayaSyncedAt };
  } catch (err) {
    const error = err instanceof Error ? err.message : "Could not reach your dashboard.";
    await chrome.storage.local.set({ lastError: error });
    return { ok: false, error };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === "SYNC_NOW") {
    syncCookieToApp("manual").then(sendResponse);
    return true;
  }
  if (message && message.type === "SYNC_MAYA") {
    syncMayaFromActiveTab().then(sendResponse);
    return true;
  }
  if (message && message.type === "PAGE_SYNC") {
    getConfig()
      .then((config) => {
        if (config.autoSync !== false) {
          return syncCookieToApp("page");
        }
        return { ok: true, skipped: true };
      })
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  return false;
});
