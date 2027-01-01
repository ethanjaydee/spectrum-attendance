import { handleSchedule } from "@vercel/schedules";
import { AppError } from "../../src/server/parser.js";
import {
  runScheduledNotificationCheck,
  runScheduledSessionKeepalive,
  runScheduledUpdatesCheck
} from "../../src/server/server.js";

const STALE_RUN_MS = 50 * 60 * 1000;

export const POST = handleSchedule(async (metadata) => {
  if (Date.now() - metadata.scheduledAt.getTime() > STALE_RUN_MS) {
    console.log(
      `[schedule:${metadata.name}] skipping stale run ${metadata.executionId} for ${metadata.scheduledAt.toISOString()}`
    );
    return;
  }

  const mytHour =
    Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Kuala_Lumpur",
        hour: "numeric",
        hour12: false
      }).format(new Date())
    ) % 24;

  if (mytHour < 7 || mytHour > 19) {
    const keepalive = await runScheduledSessionKeepalive();
    console.log(
      `[schedule:${metadata.name}] keepalive ${metadata.executionId} hour=${mytHour}: ok=${keepalive.ok} refreshed=${keepalive.refreshed}`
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
    } else {
      throw err;
    }
  }

  try {
    const updates = await runScheduledUpdatesCheck();
    console.log(
      `[schedule:${metadata.name}] updates ${metadata.executionId}: courses=${updates.checkedCourses} baseline=${updates.baselineInitialized} newFiles=${updates.newFiles} newAnnouncements=${updates.newAnnouncements} alerts=${updates.alertsSent}`
    );
  } catch (err) {
    console.log(
      `[schedule:${metadata.name}] updates skipped: ${err instanceof Error ? err.message : "error"}`
    );
  }
});
