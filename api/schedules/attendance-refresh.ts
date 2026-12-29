import { handleSchedule } from "@vercel/schedules";
import { AppError } from "../../src/server/parser.js";
import { runScheduledNotificationCheck } from "../../src/server/server.js";

const STALE_RUN_MS = 50 * 60 * 1000;

export const POST = handleSchedule(async (metadata) => {
  if (Date.now() - metadata.scheduledAt.getTime() > STALE_RUN_MS) {
    console.log(
      `[schedule:${metadata.name}] skipping stale run ${metadata.executionId} for ${metadata.scheduledAt.toISOString()}`
    );
    return;
  }

  try {
    const summary = await runScheduledNotificationCheck();
    console.log(
      `[schedule:${metadata.name}] run ${metadata.executionId}: courses=${summary.checkedCourses} open=${summary.openSessionsFound} autoSubmitted=${summary.autoSubmitted} autoFailed=${summary.autoFailed} skippedPassword=${summary.skippedPassword} alerts=${summary.alertsSent} expiredAlert=${summary.expiredAlertSent}`
    );
  } catch (err) {
    if (err instanceof AppError && err.code === "VALIDATION_ERROR") {
      console.log(`[schedule:${metadata.name}] skipped: ${err.message}`);
      return;
    }
    throw err;
  }
});
