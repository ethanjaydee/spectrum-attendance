import type { CourseUpdateItem, OpenSession } from "../shared/types.js";
import { AppError } from "./parser.js";

const DISCORD_WEBHOOK_HOSTS = new Set(["discord.com", "discordapp.com"]);
const DISCORD_WEBHOOK_PATH = /^\/api\/webhooks\/(\d+)\/([A-Za-z0-9_-]+)$/;
const WEBHOOK_TIMEOUT_MS = 10_000;
const WEBHOOK_MAX_ATTEMPTS = 4;
const DEFAULT_MIN_INTERVAL_MS = 1_000;

let lastWebhookSentAt = 0;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function validateDiscordWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid Discord webhook URL format", 400);
  }
  if (parsed.protocol !== "https:" || !DISCORD_WEBHOOK_HOSTS.has(parsed.hostname)) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Webhook URL must use https://discord.com/api/webhooks/...",
      400
    );
  }
  if (!DISCORD_WEBHOOK_PATH.test(parsed.pathname)) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Webhook URL path must match /api/webhooks/<id>/<token>",
      400
    );
  }
  parsed.search = "";
  parsed.hash = "";
  return parsed;
}

export function maskWebhookUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const match = DISCORD_WEBHOOK_PATH.exec(parsed.pathname);
    if (!match || !match[1] || !match[2]) return "Configured";
    const id = match[1];
    const token = match[2];
    const tail = token.length > 4 ? token.slice(-4) : "****";
    return `https://${parsed.hostname}/api/webhooks/${id}/...${tail}`;
  } catch {
    return "Configured";
  }
}

export interface DiscordWebhookPayload {
  content?: string;
  embeds?: Array<Record<string, unknown>>;
}

export interface SendWebhookOptions {
  sleepImpl?: (ms: number) => Promise<void>;
  minIntervalMs?: number;
}

export async function sendDiscordWebhook(
  webhookUrl: string,
  payload: DiscordWebhookPayload,
  fetchImpl: typeof fetch = fetch,
  opts: SendWebhookOptions = {}
): Promise<void> {
  const url = validateDiscordWebhookUrl(webhookUrl);
  const sleepImpl = opts.sleepImpl ?? defaultSleep;
  const minIntervalMs = opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;

  for (let attempt = 0; attempt < WEBHOOK_MAX_ATTEMPTS; attempt++) {
    const elapsed = Date.now() - lastWebhookSentAt;
    if (minIntervalMs > 0 && lastWebhookSentAt > 0 && elapsed < minIntervalMs) {
      await sleepImpl(minIntervalMs - elapsed);
    }

    let res: Response;
    try {
      res = await fetchImpl(url.href, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        redirect: "manual",
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network error";
      throw new AppError("UPSTREAM_ERROR", `Discord webhook request failed: ${msg}`, 502);
    }

    if (res.status >= 200 && res.status < 300) {
      lastWebhookSentAt = Date.now();
      return;
    }

    if (res.status === 429 && attempt < WEBHOOK_MAX_ATTEMPTS - 1) {
      let retrySec = Number(res.headers.get("retry-after"));
      if (!Number.isFinite(retrySec) || retrySec < 0) {
        try {
          const body = (await res.json()) as { retry_after?: unknown };
          retrySec = Number(body.retry_after);
        } catch {
          retrySec = NaN;
        }
      }
      const delayMs = Number.isFinite(retrySec) && retrySec >= 0
        ? Math.min(10_000, Math.round(retrySec * 1000))
        : Math.min(10_000, 1000 * 2 ** attempt);
      await sleepImpl(delayMs);
      continue;
    }

    throw new AppError("UPSTREAM_ERROR", `Discord webhook returned HTTP ${res.status}`, 502);
  }
}

export function formatOpenSessionsEmbed(
  items: Array<{ courseName: string; attendanceUrl: string; session: OpenSession }>,
  appUrl?: string
): DiscordWebhookPayload {
  const fields = items.slice(0, 10).map((item) => ({
    name: item.courseName,
    value: [
      `${item.session.dateLabel} — ${item.session.description}`,
      item.session.requiresPassword ? "Password required" : "Open self-recording",
      `[Open SPeCTRUM](${item.attendanceUrl})`
    ].join("\n"),
    inline: false
  }));

  const embed: Record<string, unknown> = {
    title:
      items.length === 1
        ? "1 SPeCTRUM attendance session is open"
        : `${items.length} SPeCTRUM attendance sessions are open`,
    color: 0x1d3b6e,
    fields,
    timestamp: new Date().toISOString()
  };

  if (appUrl) {
    embed.description = `Review and submit manually from [SPeCTRUM Attendance](${appUrl}).`;
  } else {
    embed.description = "Open SPeCTRUM to record your attendance before the window closes.";
  }

  return { embeds: [embed] };
}

export function formatAutoSubmittedEmbed(
  items: Array<{
    courseName: string;
    attendanceUrl: string;
    session: OpenSession;
    recordedStatus: string;
  }>,
  appUrl?: string
): DiscordWebhookPayload {
  const fields = items.slice(0, 10).map((item) => ({
    name: item.courseName,
    value: [
      `${item.session.dateLabel} — ${item.session.description}`,
      `Recorded: ${item.recordedStatus}`,
      `[Open SPeCTRUM](${item.attendanceUrl})`
    ].join("\n"),
    inline: false
  }));

  const embed: Record<string, unknown> = {
    title:
      items.length === 1
        ? "Auto-recorded 1 SPeCTRUM attendance session"
        : `Auto-recorded ${items.length} SPeCTRUM attendance sessions`,
    color: 0x15803d,
    fields,
    timestamp: new Date().toISOString()
  };

  if (appUrl) {
    embed.description = `View recent auto-attendance runs in [SPeCTRUM Attendance](${appUrl}).`;
  } else {
    embed.description = "Attendance was automatically submitted on SPeCTRUM.";
  }

  return { embeds: [embed] };
}

export function formatCourseUpdatesEmbed(
  items: CourseUpdateItem[],
  appUrl?: string
): DiscordWebhookPayload {
  const files = items.filter((item) => item.type === "file");
  const announcements = items.filter((item) => item.type === "announcement");
  const embeds: Array<Record<string, unknown>> = [];

  if (files.length > 0) {
    embeds.push({
      title: files.length === 1 ? "1 new SPeCTRUM file" : `${files.length} new SPeCTRUM files`,
      color: 0x57f287,
      fields: files.slice(0, 10).map((item) => ({
        name: item.title.slice(0, 256),
        value: `${item.courseName}\n[Open file](${item.url})`,
        inline: false
      })),
      ...(appUrl ? { description: `View all updates in [SPeCTRUM Attendance](${appUrl}).` } : {}),
      timestamp: new Date().toISOString()
    });
  }

  if (announcements.length > 0) {
    embeds.push({
      title:
        announcements.length === 1
          ? "1 new SPeCTRUM announcement"
          : `${announcements.length} new SPeCTRUM announcements`,
      color: 0x5865f2,
      fields: announcements.slice(0, 10).map((item) => ({
        name: item.title.slice(0, 256),
        value: [
          item.courseName,
          item.description ? item.description.slice(0, 220) : "",
          `[Open announcement](${item.url})`
        ]
          .filter(Boolean)
          .join("\n"),
        inline: false
      })),
      ...(appUrl ? { description: `View all updates in [SPeCTRUM Attendance](${appUrl}).` } : {}),
      timestamp: new Date().toISOString()
    });
  }

  return { embeds };
}
