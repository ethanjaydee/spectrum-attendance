const DEFAULTS = {
  appUrl: "https://spectrum-attendance-nine.vercel.app",
  accessSecret: "",
  autoSync: true,
  lastSyncedAt: null,
  lastError: null
};

const appUrlEl = document.getElementById("appUrl");
const accessSecretEl = document.getElementById("accessSecret");
const autoSyncEl = document.getElementById("autoSync");
const saveBtn = document.getElementById("saveBtn");
const syncBtn = document.getElementById("syncBtn");
const syncMayaBtn = document.getElementById("syncMayaBtn");
const statusEl = document.getElementById("status");

function setStatus(text, kind = "") {
  statusEl.textContent = text;
  statusEl.className = kind;
}

async function loadState() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const cfg = { ...DEFAULTS, ...stored };
  appUrlEl.value = cfg.appUrl;
  accessSecretEl.value = cfg.accessSecret;
  autoSyncEl.checked = cfg.autoSync !== false;

  if (cfg.lastError) {
    setStatus(cfg.lastError, "err");
  } else if (cfg.lastSyncedAt) {
    setStatus(`Last synced ${new Date(cfg.lastSyncedAt).toLocaleString()}`, "ok");
  } else {
    setStatus("Not synced yet.");
  }
}

saveBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({
    appUrl: appUrlEl.value.trim().replace(/\/+$/, ""),
    accessSecret: accessSecretEl.value.trim(),
    autoSync: autoSyncEl.checked
  });
  setStatus("Settings saved.", "ok");
});

syncBtn.addEventListener("click", async () => {
  syncBtn.disabled = true;
  setStatus("Syncing cookie...");
  await chrome.storage.local.set({
    appUrl: appUrlEl.value.trim().replace(/\/+$/, ""),
    accessSecret: accessSecretEl.value.trim(),
    autoSync: autoSyncEl.checked
  });

  chrome.runtime.sendMessage({ type: "SYNC_NOW" }, (res) => {
    syncBtn.disabled = false;
    if (chrome.runtime.lastError) {
      setStatus(chrome.runtime.lastError.message, "err");
      return;
    }
    if (res && res.ok) {
      const ts = res.lastSyncedAt ? new Date(res.lastSyncedAt).toLocaleString() : "just now";
      setStatus(`Synced (${ts})`, "ok");
    } else {
      setStatus((res && res.error) || "Sync failed.", "err");
    }
  });
});

syncMayaBtn.addEventListener("click", async () => {
  syncMayaBtn.disabled = true;
  setStatus("Reading MAYA timetable...");
  await chrome.storage.local.set({
    appUrl: appUrlEl.value.trim().replace(/\/+$/, ""),
    accessSecret: accessSecretEl.value.trim(),
    autoSync: autoSyncEl.checked
  });

  chrome.runtime.sendMessage({ type: "SYNC_MAYA" }, (res) => {
    syncMayaBtn.disabled = false;
    if (chrome.runtime.lastError) {
      setStatus(chrome.runtime.lastError.message, "err");
      return;
    }
    if (res && res.ok) {
      setStatus(`Synced ${res.count} MAYA slot(s).`, "ok");
    } else {
      setStatus((res && res.error) || "MAYA sync failed.", "err");
    }
  });
});

void loadState();
