import type { OpenSession } from "../shared/types.js";
import { AppError } from "./parser.js";

const DISCORD_WEBHOOK_HOSTS = new Set(["discord.com", "discordapp.com"]);
const DISCORD_WEBHOOK_PATH = /^\/api\/webhooks\/(\d+)\/([A-Za-z0-9_-]+)$/;
const WEBHOOK_TIMEOUT_MS = 10_000;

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

export async function sendDiscordWebhook(
  webhookUrl: string,
  payload: DiscordWebhookPayload,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const url = validateDiscordWebhookUrl(webhookUrl);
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

  if (res.status < 200 || res.status >= 300) {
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
