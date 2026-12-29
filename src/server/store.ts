import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  AutoAttendConfig,
  AutoAttendRecord,
  CourseEntry,
  CourseUpdateItem,
  MayaTimetable,
  MayaTimetableSlot
} from "../shared/types.js";

export interface StoredSessionAuth {
  moodleSession: string;
  mobileToken?: string;
  privateToken?: string;
  userId?: number;
  updatedAt: string;
}

interface SessionFile {
  version: 1;
  moodleSession: string;
  mobileToken?: string;
  privateToken?: string;
  userId?: number;
  updatedAt: string;
}

interface CoursesFile {
  version: 1;
  courses: CourseEntry[];
}

interface WebhookFile {
  version: 1;
  webhookUrl: string;
  updatedAt: string;
}

export interface NotifyState {
  notifiedKeys: Record<string, number>;
  expiryAlertedAt: number | null;
  lastNotifiedAt: string | null;
}

const NOTIFY_TTL_MS = 24 * 60 * 60 * 1000;
const REDIS_TIMEOUT_MS = 8_000;

export function resolveDataDir(overrideDir?: string): string {
  return overrideDir ?? process.env.SPECTRUM_DATA_DIR ?? path.resolve(process.cwd(), "data");
}

function pruneNotifyState(state: NotifyState): NotifyState {
  const cutoff = Date.now() - NOTIFY_TTL_MS;
  const pruned: Record<string, number> = {};
  for (const [k, ts] of Object.entries(state.notifiedKeys)) {
    if (typeof ts === "number" && ts >= cutoff) {
      pruned[k] = ts;
    }
  }
  return {
    notifiedKeys: pruned,
    expiryAlertedAt: typeof state.expiryAlertedAt === "number" ? state.expiryAlertedAt : null,
    lastNotifiedAt: typeof state.lastNotifiedAt === "string" ? state.lastNotifiedAt : null
  };
}

function deriveEncryptionKey(): Buffer {
  const raw = process.env.SPECTRUM_ENCRYPTION_KEY ?? process.env.APP_ACCESS_SECRET ?? "";
  if (!raw) {
    throw new Error("APP_ACCESS_SECRET or SPECTRUM_ENCRYPTION_KEY is required for encrypted storage");
  }
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

export function encryptSecret(plaintext: string): string {
  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

export function decryptSecret(encoded: string): string | null {
  try {
    const parts = encoded.split(":");
    if (parts.length !== 4 || parts[0] !== "v1" || !parts[1] || !parts[2] || !parts[3]) {
      return null;
    }
    const key = deriveEncryptionKey();
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const data = Buffer.from(parts[3], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), "utf8");
  await fs.rename(tmpPath, filePath);
}

async function redisCommand(
  restUrl: string,
  restToken: string,
  args: string[]
): Promise<unknown> {
  const base = restUrl.replace(/\/+$/, "");
  const res = await fetch(base, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${restToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS)
  });
  if (!res.ok) {
    throw new Error(`Storage request failed with HTTP ${res.status}`);
  }
  const payload = (await res.json()) as { result?: unknown; error?: string };
  if (payload.error) {
    throw new Error("Storage command rejected");
  }
  return payload.result;
}

const DEFAULT_NOTIFY_STATE: NotifyState = {
  notifiedKeys: {},
  expiryAlertedAt: null,
  lastNotifiedAt: null
};

const MAX_AUTO_ATTEND_RECORDS = 20;

const DEFAULT_AUTO_ATTEND: AutoAttendConfig = {
  enabled: false,
  updatedAt: null,
  lastRunAt: null,
  recentRuns: []
};

export interface CourseUpdatesState {
  baselineComplete: boolean;
  seenIds: string[];
  recentUpdates: CourseUpdateItem[];
  lastCheckedAt: string | null;
}

const MAX_SEEN_UPDATE_IDS = 2000;
const MAX_RECENT_UPDATES = 100;

const DEFAULT_UPDATES_STATE: CourseUpdatesState = {
  baselineComplete: false,
  seenIds: [],
  recentUpdates: [],
  lastCheckedAt: null
};

function normalizeUpdatesState(raw: unknown): CourseUpdatesState {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_UPDATES_STATE, seenIds: [], recentUpdates: [] };
  }
  const parsed = raw as Partial<CourseUpdatesState>;
  const seenIds = Array.isArray(parsed.seenIds)
    ? parsed.seenIds.filter((id): id is string => typeof id === "string" && id.length > 0).slice(-MAX_SEEN_UPDATE_IDS)
    : [];
  const recentUpdates = Array.isArray(parsed.recentUpdates)
    ? (parsed.recentUpdates.filter((item) => item && typeof item === "object") as CourseUpdateItem[]).slice(
        0,
        MAX_RECENT_UPDATES
      )
    : [];
  return {
    baselineComplete: Boolean(parsed.baselineComplete),
    seenIds,
    recentUpdates,
    lastCheckedAt: typeof parsed.lastCheckedAt === "string" ? parsed.lastCheckedAt : null
  };
}

const DEFAULT_MAYA: MayaTimetable = {
  slots: [],
  syncedAt: null
};

function normalizeMaya(raw: unknown): MayaTimetable {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_MAYA, slots: [] };
  }
  const parsed = raw as Partial<MayaTimetable>;
  const slots = Array.isArray(parsed.slots)
    ? (parsed.slots.filter((s) => s && typeof s === "object") as MayaTimetableSlot[])
    : [];
  return {
    slots,
    syncedAt: typeof parsed.syncedAt === "string" ? parsed.syncedAt : null
  };
}

function normalizeAutoAttend(raw: unknown): AutoAttendConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_AUTO_ATTEND, recentRuns: [] };
  }
  const parsed = raw as Partial<AutoAttendConfig>;
  const recentRuns = Array.isArray(parsed.recentRuns)
    ? (parsed.recentRuns.filter((r) => r && typeof r === "object") as AutoAttendRecord[]).slice(
        0,
        MAX_AUTO_ATTEND_RECORDS
      )
    : [];
  return {
    enabled: Boolean(parsed.enabled),
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    lastRunAt: typeof parsed.lastRunAt === "string" ? parsed.lastRunAt : null,
    recentRuns
  };
}

export function createStore(overrideDir?: string) {
  const upstashUrl = !overrideDir ? (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL) : undefined;
  const upstashToken = !overrideDir ? (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN) : undefined;
  const useRedis = Boolean(upstashUrl && upstashToken);

  const dataDir = resolveDataDir(overrideDir);
  const sessionPath = path.join(dataDir, "session.json");
  const coursesPath = path.join(dataDir, "courses.json");
  const webhookPath = path.join(dataDir, "webhook.json");
  const notifyPath = path.join(dataDir, "notifications.json");
  const autoAttendPath = path.join(dataDir, "auto-attend.json");
  const mayaPath = path.join(dataDir, "maya.json");
  const updatesPath = path.join(dataDir, "updates.json");

  return {
    dataDir,
    backend: useRedis ? "upstash-redis" : "local-file",

    async readSessionAuth(): Promise<StoredSessionAuth | null> {
      if (useRedis && upstashUrl && upstashToken) {
        const value = await redisCommand(upstashUrl, upstashToken, ["GET", "spectrum:session"]);
        if (typeof value !== "string" || !value) return null;
        const decrypted = decryptSecret(value);
        if (!decrypted) return null;
        if (decrypted.trim().startsWith("{")) {
          try {
            const parsed = JSON.parse(decrypted) as Partial<StoredSessionAuth>;
            if (typeof parsed.moodleSession !== "string" || !parsed.moodleSession) return null;
            return {
              moodleSession: parsed.moodleSession,
              mobileToken: typeof parsed.mobileToken === "string" ? parsed.mobileToken : undefined,
              privateToken: typeof parsed.privateToken === "string" ? parsed.privateToken : undefined,
              userId: typeof parsed.userId === "number" ? parsed.userId : undefined,
              updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : ""
            };
          } catch {
            return null;
          }
        }
        return { moodleSession: decrypted, updatedAt: "" };
      }
      try {
        const raw = await fs.readFile(sessionPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<SessionFile>;
        if (parsed.version !== 1 || typeof parsed.moodleSession !== "string" || !parsed.moodleSession) {
          return null;
        }
        return {
          moodleSession: parsed.moodleSession,
          mobileToken: typeof parsed.mobileToken === "string" ? parsed.mobileToken : undefined,
          privateToken: typeof parsed.privateToken === "string" ? parsed.privateToken : undefined,
          userId: typeof parsed.userId === "number" ? parsed.userId : undefined,
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : ""
        };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw new Error("Failed to read stored session file");
      }
    },

    async readSession(): Promise<string | null> {
      return (await this.readSessionAuth())?.moodleSession ?? null;
    },

    async writeSession(
      moodleSession: string,
      extra?: { mobileToken?: string; privateToken?: string; userId?: number }
    ): Promise<string> {
      const updatedAt = new Date().toISOString();
      const payload: SessionFile = {
        version: 1,
        moodleSession,
        ...(extra?.mobileToken ? { mobileToken: extra.mobileToken } : {}),
        ...(extra?.privateToken ? { privateToken: extra.privateToken } : {}),
        ...(typeof extra?.userId === "number" ? { userId: extra.userId } : {}),
        updatedAt
      };
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, [
          "SET",
          "spectrum:session",
          encryptSecret(JSON.stringify(payload))
        ]);
        return updatedAt;
      }
      await writeJsonAtomic(sessionPath, payload);
      return updatedAt;
    },

    async deleteSession(): Promise<void> {
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["DEL", "spectrum:session"]);
        return;
      }
      try {
        await fs.unlink(sessionPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new Error("Failed to delete stored session file");
        }
      }
    },

    async readCourses(): Promise<CourseEntry[]> {
      if (useRedis && upstashUrl && upstashToken) {
        const value = await redisCommand(upstashUrl, upstashToken, ["GET", "spectrum:courses"]);
        if (typeof value !== "string" || !value) return [];
        const parsed = JSON.parse(value) as Partial<CoursesFile>;
        return parsed.version === 1 && Array.isArray(parsed.courses) ? parsed.courses : [];
      }
      try {
        const raw = await fs.readFile(coursesPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<CoursesFile>;
        if (parsed.version !== 1 || !Array.isArray(parsed.courses)) return [];
        return parsed.courses;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw new Error("Failed to read stored courses file");
      }
    },

    async writeCourses(courses: CourseEntry[]): Promise<void> {
      const payload: CoursesFile = { version: 1, courses };
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["SET", "spectrum:courses", JSON.stringify(payload)]);
        return;
      }
      await writeJsonAtomic(coursesPath, payload);
    },

    async readWebhookUrl(): Promise<string | null> {
      if (useRedis && upstashUrl && upstashToken) {
        const value = await redisCommand(upstashUrl, upstashToken, ["GET", "spectrum:webhook"]);
        if (typeof value !== "string" || !value) return null;
        return decryptSecret(value);
      }
      try {
        const raw = await fs.readFile(webhookPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<WebhookFile>;
        if (parsed.version !== 1 || typeof parsed.webhookUrl !== "string" || !parsed.webhookUrl) {
          return null;
        }
        return parsed.webhookUrl;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw new Error("Failed to read stored webhook file");
      }
    },

    async writeWebhookUrl(webhookUrl: string): Promise<void> {
      const updatedAt = new Date().toISOString();
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["SET", "spectrum:webhook", encryptSecret(webhookUrl)]);
        return;
      }
      const payload: WebhookFile = { version: 1, webhookUrl, updatedAt };
      await writeJsonAtomic(webhookPath, payload);
    },

    async deleteWebhookUrl(): Promise<void> {
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["DEL", "spectrum:webhook"]);
        return;
      }
      try {
        await fs.unlink(webhookPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new Error("Failed to delete stored webhook file");
        }
      }
    },

    async readNotifyState(): Promise<NotifyState> {
      if (useRedis && upstashUrl && upstashToken) {
        const value = await redisCommand(upstashUrl, upstashToken, ["GET", "spectrum:notify"]);
        if (typeof value !== "string" || !value) return { ...DEFAULT_NOTIFY_STATE, notifiedKeys: {} };
        return pruneNotifyState(JSON.parse(value) as NotifyState);
      }
      try {
        const raw = await fs.readFile(notifyPath, "utf8");
        return pruneNotifyState(JSON.parse(raw) as NotifyState);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return { ...DEFAULT_NOTIFY_STATE, notifiedKeys: {} };
        }
        throw new Error("Failed to read notification state file");
      }
    },

    async writeNotifyState(state: NotifyState): Promise<void> {
      const clean = pruneNotifyState(state);
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["SET", "spectrum:notify", JSON.stringify(clean)]);
        return;
      }
      await writeJsonAtomic(notifyPath, clean);
    },

    async readAutoAttend(): Promise<AutoAttendConfig> {
      if (useRedis && upstashUrl && upstashToken) {
        const value = await redisCommand(upstashUrl, upstashToken, ["GET", "spectrum:auto_attend"]);
        if (typeof value !== "string" || !value) return { ...DEFAULT_AUTO_ATTEND, recentRuns: [] };
        return normalizeAutoAttend(JSON.parse(value));
      }
      try {
        const raw = await fs.readFile(autoAttendPath, "utf8");
        return normalizeAutoAttend(JSON.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return { ...DEFAULT_AUTO_ATTEND, recentRuns: [] };
        }
        throw new Error("Failed to read auto-attendance config file");
      }
    },

    async writeAutoAttend(config: AutoAttendConfig): Promise<void> {
      const clean = normalizeAutoAttend(config);
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["SET", "spectrum:auto_attend", JSON.stringify(clean)]);
        return;
      }
      await writeJsonAtomic(autoAttendPath, clean);
    },

    async readMaya(): Promise<MayaTimetable> {
      if (useRedis && upstashUrl && upstashToken) {
        const value = await redisCommand(upstashUrl, upstashToken, ["GET", "spectrum:maya"]);
        if (typeof value !== "string" || !value) return { ...DEFAULT_MAYA, slots: [] };
        return normalizeMaya(JSON.parse(value));
      }
      try {
        const raw = await fs.readFile(mayaPath, "utf8");
        return normalizeMaya(JSON.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return { ...DEFAULT_MAYA, slots: [] };
        }
        throw new Error("Failed to read MAYA timetable file");
      }
    },

    async writeMaya(timetable: MayaTimetable): Promise<void> {
      const clean = normalizeMaya(timetable);
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["SET", "spectrum:maya", JSON.stringify(clean)]);
        return;
      }
      await writeJsonAtomic(mayaPath, clean);
    },

    async deleteMaya(): Promise<void> {
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["DEL", "spectrum:maya"]);
        return;
      }
      try {
        await fs.unlink(mayaPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new Error("Failed to delete MAYA timetable file");
        }
      }
    },

    async readUpdatesState(): Promise<CourseUpdatesState> {
      if (useRedis && upstashUrl && upstashToken) {
        const value = await redisCommand(upstashUrl, upstashToken, ["GET", "spectrum:updates"]);
        if (typeof value !== "string" || !value) {
          return { ...DEFAULT_UPDATES_STATE, seenIds: [], recentUpdates: [] };
        }
        return normalizeUpdatesState(JSON.parse(value));
      }
      try {
        const raw = await fs.readFile(updatesPath, "utf8");
        return normalizeUpdatesState(JSON.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return { ...DEFAULT_UPDATES_STATE, seenIds: [], recentUpdates: [] };
        }
        throw new Error("Failed to read course updates state file");
      }
    },

    async writeUpdatesState(state: CourseUpdatesState): Promise<void> {
      const clean = normalizeUpdatesState(state);
      if (useRedis && upstashUrl && upstashToken) {
        await redisCommand(upstashUrl, upstashToken, ["SET", "spectrum:updates", JSON.stringify(clean)]);
        return;
      }
      await writeJsonAtomic(updatesPath, clean);
    }
  };
}

export type Store = ReturnType<typeof createStore>;
