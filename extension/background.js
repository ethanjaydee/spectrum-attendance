const DEFAULTS = {
  appUrl: "https://spectrum-attendance-nine.vercel.app",
  accessSecret: "",
  autoSync: true,
  lastSyncedValue: "",
  lastSyncedAt: null,
  lastError: null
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === "SYNC_NOW") {
    syncCookieToApp("manual").then(sendResponse);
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
