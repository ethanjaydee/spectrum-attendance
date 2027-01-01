import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendDiscordWebhook } from "../src/server/discord.js";
import {
  createServer,
  runScheduledNotificationCheck,
  runScheduledSessionKeepalive
} from "../src/server/server.js";
import { createSpectrumClient } from "../src/server/spectrumClient.js";
import { createSteelClient, type SteelClient } from "../src/server/steel.js";
import { createStore } from "../src/server/store.js";

const fixturesDir = path.resolve(process.cwd(), "tests/fixtures");
async function readFixture(name: string): Promise<string> {
  return fs.readFile(path.join(fixturesDir, name), "utf8");
}

describe("local proxy server", () => {
  let tmpDir: string;
  let server: ReturnType<typeof createServer> | null = null;
  let baseUrl: string;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let webhookFetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let steelMock: {
    startSession: ReturnType<typeof vi.fn<SteelClient["startSession"]>>;
    readSpectrumCookie: ReturnType<typeof vi.fn<SteelClient["readSpectrumCookie"]>>;
    typeText: ReturnType<typeof vi.fn<SteelClient["typeText"]>>;
    readMayaSlots: ReturnType<typeof vi.fn<SteelClient["readMayaSlots"]>>;
    releaseSession: ReturnType<typeof vi.fn<SteelClient["releaseSession"]>>;
  };

  beforeEach(async () => {
    delete process.env.VERCEL;
    delete process.env.APP_ACCESS_SECRET;
    delete process.env.CRON_SECRET;
    delete process.env.APP_ORIGIN;
    delete process.env.STEEL_API_KEY;
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spectrum-test-"));
    fetchMock = vi.fn<typeof fetch>();
    webhookFetchMock = vi.fn<typeof fetch>();
    steelMock = {
      startSession: vi.fn<SteelClient["startSession"]>(),
      readSpectrumCookie: vi.fn<SteelClient["readSpectrumCookie"]>(),
      typeText: vi.fn<SteelClient["typeText"]>(),
      readMayaSlots: vi.fn<SteelClient["readMayaSlots"]>(),
      releaseSession: vi.fn<SteelClient["releaseSession"]>().mockResolvedValue(undefined)
    };
    const client = createSpectrumClient(fetchMock);
    server = createServer({
      dataDir: tmpDir,
      spectrumClient: client,
      steelClient: steelMock,
      webhookFetch: webhookFetchMock
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    delete process.env.VERCEL;
    delete process.env.APP_ACCESS_SECRET;
    delete process.env.CRON_SECRET;
    delete process.env.APP_ORIGIN;
    delete process.env.STEEL_API_KEY;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("rejects non-localhost Origin and Host headers with 403", async () => {
    const badOrigin = await fetch(`${baseUrl}/api/session`, {
      headers: { Origin: "https://evil.example" }
    });
    expect(badOrigin.status).toBe(403);

    const badHost = await new Promise<number>((resolve, reject) => {
      import("node:http").then(({ default: http }) => {
        const req = http.request(
          `${baseUrl}/api/session`,
          { headers: { Host: "evil.example" } },
          (res) => resolve(res.statusCode ?? 0)
        );
        req.on("error", reject);
        req.end();
      });
    });
    expect(badHost).toBe(403);
  });

  it("never leaks raw MoodleSession cookie in GET /api/session or errors and deletes cleanly", async () => {
    const secretToken = "SUPER_SECRET_SESSION_TOKEN_98765";
    const dashHtml = await readFixture("dashboard.html");
    fetchMock.mockResolvedValueOnce(new Response(dashHtml, { status: 200 }));

    const putRes = await fetch(`${baseUrl}/api/session`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ moodleSession: secretToken })
    });
    const putText = await putRes.text();
    expect(putRes.status).toBe(200);
    expect(putText).not.toContain(secretToken);

    const getRes = await fetch(`${baseUrl}/api/session`);
    const getText = await getRes.text();
    expect(getText).not.toContain(secretToken);
    expect(JSON.parse(getText)).toMatchObject({ ok: true, data: { configured: true, valid: true } });

    const delRes = await fetch(`${baseUrl}/api/session`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    const store = createStore(tmpDir);
    expect(await store.readSession()).toBeNull();
  });

  it("enforces SPeCTRUM URL allowlist on PUT /api/courses and POST /api/attendance/submit", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");

    const badCourse = await fetch(`${baseUrl}/api/courses`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        courses: [{ id: "x", courseName: "Bad", attendanceUrl: "https://evil.example/mod/attendance/view.php?id=1" }]
      })
    });
    expect(badCourse.status).toBe(400);
    expect(await badCourse.json()).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });

    const badSubmit = await fetch(`${baseUrl}/api/attendance/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        submitUrl: "https://spectrum.um.edu.my/course/view.php?id=1",
        statusId: "101"
      })
    });
    expect(badSubmit.status).toBe(400);
    expect(await badSubmit.json()).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves manual courses during POST /api/courses/sync", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeCourses([
      {
        id: "manual-1",
        courseName: "Manual Course",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=999999",
        source: "manual"
      }
    ]);

    const dashHtml = await readFixture("dashboard.html");
    const courseHtml = await readFixture("course-page.html");
    const emptyAuthHtml =
      '<html><script>var M={};M.cfg={"sesskey":"abc"};</script><div class="usermenu"></div></html>';
    fetchMock
      .mockResolvedValueOnce(new Response(dashHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ error: false, data: { courses: [] } }]), { status: 200 }))
      .mockResolvedValueOnce(new Response(courseHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(emptyAuthHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(emptyAuthHtml, { status: 200 }));

    const syncRes = await fetch(`${baseUrl}/api/courses/sync`, { method: "POST" });
    const payload = (await syncRes.json()) as { ok: true; data: { courses: Array<{ source: string; attendanceUrl: string }> } };
    expect(syncRes.status).toBe(200);
    expect(payload.data.courses.some((c) => c.source === "manual" && c.attendanceUrl.endsWith("id=999999"))).toBe(true);
    expect(payload.data.courses.some((c) => c.source === "synced" && c.attendanceUrl.endsWith("id=123456"))).toBe(true);
  });

  it("merges AJAX enrolled courses and falls back to /mod/attendance/index.php", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    const dashHtml = await readFixture("dashboard.html");
    const courseHtml = await readFixture("course-page.html");
    const emptyAuthHtml =
      '<html><script>var M={};M.cfg={"sesskey":"abc"};</script><div class="usermenu"></div></html>';
    const indexHtml =
      '<html><script>var M={};M.cfg={"sesskey":"abc"};</script><div class="usermenu"></div><a href="https://spectrum.um.edu.my/mod/attendance/view.php?id=888888">Attendance</a></html>';
    const ajaxCourses = JSON.stringify([
      {
        error: false,
        data: {
          courses: [
            {
              id: 7777,
              fullname: "Philosophy and Current Affairs",
              viewurl: "https://spectrum.um.edu.my/course/view.php?id=7777"
            }
          ]
        }
      }
    ]);

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/my/")) return new Response(dashHtml, { status: 200 });
      if (url.includes("/lib/ajax/service.php")) return new Response(ajaxCourses, { status: 200 });
      if (url.includes("/course/view.php?id=9876")) return new Response(courseHtml, { status: 200 });
      if (url.includes("/mod/attendance/index.php?id=7777")) return new Response(indexHtml, { status: 200 });
      return new Response(emptyAuthHtml, { status: 200 });
    });

    const syncRes = await fetch(`${baseUrl}/api/courses/sync`, { method: "POST" });
    const payload = (await syncRes.json()) as {
      ok: true;
      data: { courses: Array<{ courseName: string; attendanceUrl: string }> };
    };
    expect(syncRes.status).toBe(200);
    expect(
      payload.data.courses.some(
        (c) => c.courseName === "Philosophy and Current Affairs" && c.attendanceUrl.endsWith("id=888888")
      )
    ).toBe(true);
    expect(payload.data.courses.some((c) => c.attendanceUrl.endsWith("id=123456"))).toBe(true);
  });

  it("follows allowlisted course redirects and skips non-allowlisted redirects with a warning during sync", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeCourses([
      {
        id: "manual-1",
        courseName: "Manual Course",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=999999",
        source: "manual"
      }
    ]);

    const dashHtml = await readFixture("dashboard.html");
    const courseHtml = await readFixture("course-page.html");
    fetchMock
      .mockResolvedValueOnce(new Response(dashHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ error: false, data: { courses: [] } }]), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 303,
          headers: { location: "https://spectrum.um.edu.my/course/view.php?id=9876&section=0" }
        })
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 303,
          headers: { location: "https://spectrum.um.edu.my/enrol/index.php?id=5432" }
        })
      )
      .mockResolvedValueOnce(new Response(courseHtml, { status: 200 }));

    const syncRes = await fetch(`${baseUrl}/api/courses/sync`, { method: "POST" });
    const payload = (await syncRes.json()) as {
      ok: true;
      data: { courses: Array<{ source: string; attendanceUrl: string }>; warnings: string[] };
    };
    expect(syncRes.status).toBe(200);
    expect(payload.data.courses.some((c) => c.source === "manual" && c.attendanceUrl.endsWith("id=999999"))).toBe(true);
    expect(payload.data.courses.some((c) => c.source === "synced" && c.attendanceUrl.endsWith("id=123456"))).toBe(true);
    expect(payload.data.warnings.some((w) => w.includes("/enrol/index.php"))).toBe(true);
  });

  it("performs fresh GET before POST, handles password errors, and detects login redirects", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    const formHtml = await readFixture("submit-form-password.html");
    const errHtml = await readFixture("submit-error-password.html");
    const okHtml = await readFixture("submit-success.html");
    const submitUrl = "https://spectrum.um.edu.my/mod/attendance/attendance.php?sessid=777";

    // Wrong password (HTTP 200 rejection)
    fetchMock
      .mockResolvedValueOnce(new Response(formHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(errHtml, { status: 200 }));
    const rejectRes = await fetch(`${baseUrl}/api/attendance/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submitUrl, statusId: "101", password: "wrong" })
    });
    expect(rejectRes.status).toBe(422);
    expect(await rejectRes.json()).toMatchObject({
      ok: false,
      error: { code: "SUBMIT_REJECTED", message: "Incorrect password. Please try again." }
    });
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("GET");
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("POST");

    // Success
    fetchMock
      .mockResolvedValueOnce(new Response(formHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(okHtml, { status: 200 }));
    const okRes = await fetch(`${baseUrl}/api/attendance/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submitUrl, statusId: "101", password: "right" })
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({
      ok: true,
      data: { submitted: true }
    });

    // Expired session redirect
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 303,
        headers: { location: "https://spectrum.um.edu.my/login/index.php" }
      })
    );
    const expiredRes = await fetch(`${baseUrl}/api/attendance/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submitUrl, statusId: "101", password: "right" })
    });
    expect(expiredRes.status).toBe(401);
    expect(await expiredRes.json()).toMatchObject({
      ok: false,
      error: { code: "SESSION_EXPIRED" }
    });
  });

  it("validates Discord webhook URLs and never leaks full webhook tokens", async () => {
    const bad = await fetch(`${baseUrl}/api/webhook`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ webhookUrl: "https://evil.example/api/webhooks/123/abc" })
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });

    const secretWebhookToken = "SECRET_DISCORD_TOKEN_VALUE_XYZ1234";
    const webhookUrl = `https://discord.com/api/webhooks/1234567890/${secretWebhookToken}`;
    const saveRes = await fetch(`${baseUrl}/api/webhook`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ webhookUrl })
    });
    const saveText = await saveRes.text();
    expect(saveRes.status).toBe(200);
    expect(saveText).not.toContain(secretWebhookToken);
    expect(saveText).toContain("...1234");

    const getRes = await fetch(`${baseUrl}/api/webhook`);
    const getText = await getRes.text();
    expect(getText).not.toContain(secretWebhookToken);
  });

  it("enforces APP_ACCESS_SECRET auth and fails closed on Vercel without a secret", async () => {
    process.env.VERCEL = "1";
    delete process.env.APP_ACCESS_SECRET;

    const misconfigured = await fetch(`${baseUrl}/api/courses`);
    expect(misconfigured.status).toBe(503);

    process.env.APP_ACCESS_SECRET = "super-long-test-access-secret-12345";

    const unauth = await fetch(`${baseUrl}/api/courses`);
    expect(unauth.status).toBe(401);

    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: "wrong-secret" })
    });
    expect(badLogin.status).toBe(401);

    const okLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: process.env.APP_ACCESS_SECRET })
    });
    expect(okLogin.status).toBe(200);
    const setCookie = okLogin.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Secure");

    const cookiePair = setCookie.split(";")[0] ?? "";
    const authed = await fetch(`${baseUrl}/api/courses`, {
      headers: { Cookie: cookiePair }
    });
    expect(authed.status).toBe(200);
  });

  it("protects /api/cron/notify with CRON_SECRET and deduplicates open and expired Discord alerts", async () => {
    process.env.CRON_SECRET = "super-long-cron-secret-value-9999";
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeWebhookUrl("https://discord.com/api/webhooks/1234567890/tokenABC123");
    await store.writeCourses([
      {
        id: "mod-123456",
        courseName: "WIA2005 Algorithm Design",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
        source: "manual"
      }
    ]);

    const denied = await fetch(`${baseUrl}/api/cron/notify`);
    expect(denied.status).toBe(401);

    const openHtml = await readFixture("attendance-open.html");
    const formHtml = await readFixture("submit-form-password.html");
    fetchMock
      .mockResolvedValueOnce(new Response(openHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(formHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(openHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(formHtml, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(null, { status: 303, headers: { location: "https://spectrum.um.edu.my/login/index.php" } })
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 303, headers: { location: "https://spectrum.um.edu.my/login/index.php" } })
      );
    webhookFetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    // First run sends 1 open session alert
    const first = await fetch(`${baseUrl}/api/cron/notify`, {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      ok: true,
      data: { openSessionsFound: 1, alertsSent: 1, expiredAlertSent: false }
    });
    expect(webhookFetchMock).toHaveBeenCalledTimes(1);

    // Second run deduplicates the same session
    const second = await fetch(`${baseUrl}/api/cron/notify`, {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }
    });
    expect(await second.json()).toMatchObject({
      ok: true,
      data: { openSessionsFound: 1, alertsSent: 0, expiredAlertSent: false }
    });
    expect(webhookFetchMock).toHaveBeenCalledTimes(1);

    // Third run detects expired cookie and sends 1 expiry alert
    const third = await fetch(`${baseUrl}/api/cron/notify`, {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }
    });
    expect(await third.json()).toMatchObject({
      ok: true,
      data: { expiredAlertSent: true }
    });
    expect(webhookFetchMock).toHaveBeenCalledTimes(2);

    // Fourth run suppresses duplicate expiry alert during cooldown
    const fourth = await fetch(`${baseUrl}/api/cron/notify`, {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }
    });
    expect(await fourth.json()).toMatchObject({
      ok: true,
      data: { expiredAlertSent: false }
    });
    expect(webhookFetchMock).toHaveBeenCalledTimes(2);
  });

  it("runs scheduled notification check directly and sends a Discord alert", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeWebhookUrl("https://discord.com/api/webhooks/1234567890/TOKEN_SCHED_9999");
    await store.writeCourses([
      {
        id: "c1",
        courseName: "WIX1001",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
        source: "synced"
      }
    ]);

    const openHtml = await readFixture("attendance-open.html");
    const formHtml = await readFixture("submit-form-password.html");
    fetchMock
      .mockResolvedValueOnce(new Response(openHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(formHtml, { status: 200 }));
    webhookFetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const summary = await runScheduledNotificationCheck({
      dataDir: tmpDir,
      spectrumClient: createSpectrumClient(fetchMock),
      webhookFetch: webhookFetchMock
    });

    expect(summary).toMatchObject({
      checkedCourses: 1,
      openSessionsFound: 1,
      alertsSent: 1,
      expiredAlertSent: false
    });
    expect(webhookFetchMock).toHaveBeenCalledTimes(1);
  });

  it("fetches upcoming tasks from SPeCTRUM timeline AJAX", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");

    const dashHtml = await readFixture("dashboard.html");
    const dueTs = Math.floor(Date.now() / 1000) + 86400;
    fetchMock
      .mockResolvedValueOnce(new Response(dashHtml, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              error: false,
              data: {
                events: [
                  {
                    id: 99,
                    name: "Lab 4 Submission",
                    modulename: "assign",
                    timesort: dueTs,
                    url: "https://spectrum.um.edu.my/mod/assign/view.php?id=888",
                    course: { id: 123, fullname: "WIX1003" }
                  }
                ]
              }
            }
          ]),
          { status: 200 }
        )
      );

    const res = await fetch(`${baseUrl}/api/tasks`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      data: {
        tasks: [
          {
            id: "99",
            name: "Lab 4 Submission",
            courseName: "WIX1003",
            url: "https://spectrum.um.edu.my/mod/assign/view.php?id=888"
          }
        ]
      }
    });
  });

  it("manages GET/PUT /api/auto-attend with validation and persistence", async () => {
    const initial = await fetch(`${baseUrl}/api/auto-attend`);
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({
      ok: true,
      data: { enabled: false, updatedAt: null, lastRunAt: null, recentRuns: [] }
    });

    const bad = await fetch(`${baseUrl}/api/auto-attend`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: "yes" })
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });

    const saved = await fetch(`${baseUrl}/api/auto-attend`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true })
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { ok: true; data: { enabled: boolean; updatedAt: string } };
    expect(body.data.enabled).toBe(true);
    expect(typeof body.data.updatedAt).toBe("string");

    const reload = await fetch(`${baseUrl}/api/auto-attend`);
    expect(await reload.json()).toMatchObject({ ok: true, data: { enabled: true } });
  });

  it("auto-submits passwordless sessions during scheduled check and sends Discord confirmation", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeWebhookUrl("https://discord.com/api/webhooks/1234567890/TOKEN_AUTO_1234");
    await store.writeAutoAttend({ enabled: true, updatedAt: new Date().toISOString(), lastRunAt: null, recentRuns: [] });
    await store.writeCourses([
      {
        id: "mod-123456",
        courseName: "WIA2005 Algorithm Design",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
        source: "manual"
      }
    ]);

    const openHtml = await readFixture("attendance-open.html");
    const passwordlessFormHtml = (await readFixture("submit-form-password.html")).replace(
      /<input[^>]*name="studentpassword"[^>]*>/i,
      ""
    );
    const okHtml = await readFixture("submit-success.html");

    fetchMock
      .mockResolvedValueOnce(new Response(openHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(passwordlessFormHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(passwordlessFormHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(okHtml, { status: 200 }));
    webhookFetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const summary = await runScheduledNotificationCheck({
      dataDir: tmpDir,
      spectrumClient: createSpectrumClient(fetchMock),
      webhookFetch: webhookFetchMock
    });

    expect(summary).toMatchObject({
      checkedCourses: 1,
      openSessionsFound: 1,
      autoSubmitted: 1,
      autoFailed: 0,
      skippedPassword: 0,
      alertsSent: 0,
      expiredAlertSent: false
    });
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === "POST")).toBe(true);
    expect(webhookFetchMock).toHaveBeenCalledTimes(1);
    const webhookBody = JSON.parse(String(webhookFetchMock.mock.calls[0]?.[1]?.body)) as {
      embeds: Array<{ title: string; color: number }>;
    };
    expect(webhookBody.embeds[0]?.title).toContain("Auto-recorded 1");
    expect(webhookBody.embeds[0]?.color).toBe(0x15803d);

    const updated = await store.readAutoAttend();
    expect(updated.lastRunAt).not.toBeNull();
    expect(updated.recentRuns[0]).toMatchObject({
      courseName: "WIA2005 Algorithm Design",
      status: "submitted"
    });
  });

  it("skips password-protected sessions without posting and alerts on Discord", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeWebhookUrl("https://discord.com/api/webhooks/1234567890/TOKEN_PWD_1234");
    await store.writeAutoAttend({ enabled: true, updatedAt: new Date().toISOString(), lastRunAt: null, recentRuns: [] });
    await store.writeCourses([
      {
        id: "mod-123456",
        courseName: "WIA2005 Algorithm Design",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
        source: "manual"
      }
    ]);

    const openHtml = await readFixture("attendance-open.html");
    const formHtml = await readFixture("submit-form-password.html");
    fetchMock
      .mockResolvedValueOnce(new Response(openHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(formHtml, { status: 200 }));
    webhookFetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const summary = await runScheduledNotificationCheck({
      dataDir: tmpDir,
      spectrumClient: createSpectrumClient(fetchMock),
      webhookFetch: webhookFetchMock
    });

    expect(summary).toMatchObject({
      checkedCourses: 1,
      openSessionsFound: 1,
      autoSubmitted: 0,
      autoFailed: 0,
      skippedPassword: 1,
      alertsSent: 1,
      expiredAlertSent: false
    });
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === "POST")).toBe(false);
    expect(webhookFetchMock).toHaveBeenCalledTimes(1);

    const updated = await store.readAutoAttend();
    expect(updated.recentRuns[0]).toMatchObject({ status: "skipped_password" });
  });

  it("runs scheduled auto-attend even when no Discord webhook is configured", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeAutoAttend({ enabled: true, updatedAt: new Date().toISOString(), lastRunAt: null, recentRuns: [] });
    await store.writeCourses([
      {
        id: "mod-123456",
        courseName: "WIA2005 Algorithm Design",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
        source: "manual"
      }
    ]);

    const openHtml = await readFixture("attendance-open.html");
    const passwordlessFormHtml = (await readFixture("submit-form-password.html")).replace(
      /<input[^>]*name="studentpassword"[^>]*>/i,
      ""
    );
    const okHtml = await readFixture("submit-success.html");
    fetchMock
      .mockResolvedValueOnce(new Response(openHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(passwordlessFormHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(passwordlessFormHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(okHtml, { status: 200 }));

    const summary = await runScheduledNotificationCheck({
      dataDir: tmpDir,
      spectrumClient: createSpectrumClient(fetchMock),
      webhookFetch: webhookFetchMock
    });

    expect(summary).toMatchObject({
      checkedCourses: 1,
      openSessionsFound: 1,
      autoSubmitted: 1,
      alertsSent: 0
    });
    expect(webhookFetchMock).not.toHaveBeenCalled();
  });

  it("records failed auto-attend submission and alerts on Discord", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeWebhookUrl("https://discord.com/api/webhooks/1234567890/TOKEN_FAIL_1234");
    await store.writeAutoAttend({ enabled: true, updatedAt: new Date().toISOString(), lastRunAt: null, recentRuns: [] });
    await store.writeCourses([
      {
        id: "mod-123456",
        courseName: "WIA2005 Algorithm Design",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
        source: "manual"
      }
    ]);

    const openHtml = await readFixture("attendance-open.html");
    const passwordlessFormHtml = (await readFixture("submit-form-password.html")).replace(
      /<input[^>]*name="studentpassword"[^>]*>/i,
      ""
    );
    const errHtml = await readFixture("submit-error-password.html");
    fetchMock
      .mockResolvedValueOnce(new Response(openHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(passwordlessFormHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(passwordlessFormHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(errHtml, { status: 200 }));
    webhookFetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const summary = await runScheduledNotificationCheck({
      dataDir: tmpDir,
      spectrumClient: createSpectrumClient(fetchMock),
      webhookFetch: webhookFetchMock
    });

    expect(summary).toMatchObject({
      checkedCourses: 1,
      openSessionsFound: 1,
      autoSubmitted: 0,
      autoFailed: 1,
      skippedPassword: 0,
      alertsSent: 1
    });
    expect(webhookFetchMock).toHaveBeenCalledTimes(1);

    const updated = await store.readAutoAttend();
    expect(updated.recentRuns[0]).toMatchObject({ status: "failed" });
  });

  it("handles POST /api/auto-attend/run with missing session and immediate execution when toggle is off", async () => {
    const missing = await fetch(`${baseUrl}/api/auto-attend/run`, { method: "POST" });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ ok: false, error: { code: "SESSION_MISSING" } });

    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeCourses([
      {
        id: "mod-123456",
        courseName: "WIA2005 Algorithm Design",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
        source: "manual"
      }
    ]);

    const openHtml = await readFixture("attendance-open.html");
    const passwordlessFormHtml = (await readFixture("submit-form-password.html")).replace(
      /<input[^>]*name="studentpassword"[^>]*>/i,
      ""
    );
    const okHtml = await readFixture("submit-success.html");
    fetchMock
      .mockResolvedValueOnce(new Response(openHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(passwordlessFormHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(passwordlessFormHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(okHtml, { status: 200 }));

    const runRes = await fetch(`${baseUrl}/api/auto-attend/run`, { method: "POST" });
    expect(runRes.status).toBe(200);
    expect(await runRes.json()).toMatchObject({
      ok: true,
      data: { checkedCourses: 1, openSessionsFound: 1, autoSubmitted: 1, alertsSent: 0 }
    });
    expect((await store.readAutoAttend()).enabled).toBe(false);
    expect((await store.readAutoAttend()).recentRuns[0]).toMatchObject({ status: "submitted" });
  });

  it("allows chrome-extension Origin on PUT /api/session with valid Bearer secret on Vercel and blocks other routes", async () => {
    process.env.VERCEL = "1";
    process.env.APP_ACCESS_SECRET = "super-long-test-access-secret-12345";
    const dashHtml = await readFixture("dashboard.html");
    fetchMock.mockResolvedValueOnce(new Response(dashHtml, { status: 200 }));

    const blockedCourses = await fetch(`${baseUrl}/api/courses`, {
      headers: {
        Origin: "chrome-extension://testext123",
        Authorization: `Bearer ${process.env.APP_ACCESS_SECRET}`
      }
    });
    expect(blockedCourses.status).toBe(403);

    const wrongToken = await fetch(`${baseUrl}/api/session`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "chrome-extension://testext123",
        Authorization: "Bearer wrong-token"
      },
      body: JSON.stringify({ moodleSession: "ext-session-token" })
    });
    expect(wrongToken.status).toBe(401);

    const okSync = await fetch(`${baseUrl}/api/session`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "chrome-extension://testext123",
        Authorization: `Bearer ${process.env.APP_ACCESS_SECRET}`
      },
      body: JSON.stringify({ moodleSession: "ext-session-token" })
    });
    expect(okSync.status).toBe(200);
    expect(await okSync.json()).toMatchObject({
      ok: true,
      data: { configured: true, valid: true }
    });
    const store = createStore(tmpDir);
    expect(await store.readSession()).toBe("ext-session-token");
  });

  it("allows chrome-extension Origin on PUT /api/session locally while rejecting evil origins", async () => {
    const dashHtml = await readFixture("dashboard.html");
    fetchMock.mockResolvedValueOnce(new Response(dashHtml, { status: 200 }));

    const evilOrigin = await fetch(`${baseUrl}/api/session`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example"
      },
      body: JSON.stringify({ moodleSession: "local-ext-token" })
    });
    expect(evilOrigin.status).toBe(403);

    const okLocal = await fetch(`${baseUrl}/api/session`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "chrome-extension://testext123"
      },
      body: JSON.stringify({ moodleSession: "local-ext-token" })
    });
    expect(okLocal.status).toBe(200);
    const store = createStore(tmpDir);
    expect(await store.readSession()).toBe("local-ext-token");
  });

  it("supports GET/PUT/DELETE /api/maya with extension Bearer auth and validation", async () => {
    const empty = await fetch(`${baseUrl}/api/maya`);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ ok: true, data: { slots: [], syncedAt: null } });

    const invalid = await fetch(`${baseUrl}/api/maya`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slots: [{ courseCode: "BAD", occ: "4", day: "Mon", startTime: "08:00", endTime: "10:00" }]
      })
    });
    expect(invalid.status).toBe(400);

    process.env.VERCEL = "1";
    process.env.APP_ACCESS_SECRET = "super-long-test-access-secret-12345";

    const unauth = await fetch(`${baseUrl}/api/maya`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "chrome-extension://testext123",
        Authorization: "Bearer wrong-secret"
      },
      body: JSON.stringify({ slots: [] })
    });
    expect(unauth.status).toBe(401);

    const saved = await fetch(`${baseUrl}/api/maya`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "chrome-extension://testext123",
        Authorization: `Bearer ${process.env.APP_ACCESS_SECRET}`
      },
      body: JSON.stringify({
        slots: [
          {
            courseCode: "wix1002",
            occ: "04",
            day: "Tue",
            startTime: "08:00",
            endTime: "11:00"
          }
        ]
      })
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      ok: true,
      data: {
        slots: [{ courseCode: "WIX1002", occ: "4", day: "Tue", startTime: "08:00", endTime: "11:00" }]
      }
    });

    delete process.env.VERCEL;
    delete process.env.APP_ACCESS_SECRET;

    const cleared = await fetch(`${baseUrl}/api/maya`, { method: "DELETE" });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ ok: true, data: { slots: [], syncedAt: null } });
  });

  it("filters synced SPeCTRUM courses by MAYA timetable and returns filteredOut", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeMaya({
      slots: [
        { id: "s1", courseCode: "WIX1002", occ: "4", day: "Tue", startTime: "08:00", endTime: "11:00" }
      ],
      syncedAt: new Date().toISOString()
    });

    const dashHtml = await readFixture("dashboard.html");
    const courseHtml = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        <a href="https://spectrum.um.edu.my/mod/attendance/view.php?id=111"><span class="instancename">Attendance OCC4</span></a>
        <a href="https://spectrum.um.edu.my/mod/attendance/view.php?id=222"><span class="instancename">Attendance OCC 7</span></a>
        <a href="https://spectrum.um.edu.my/mod/attendance/view.php?id=333"><span class="instancename">Lecture Attendance</span></a>
      </html>
    `;
    const emptyAuthHtml =
      '<html><script>var M={};M.cfg={"sesskey":"abc"};</script><div class="usermenu"></div></html>';
    const ajaxCourses = JSON.stringify([
      {
        error: false,
        data: {
          courses: [
            {
              id: 501,
              fullname: "WIX1002 FUNDAMENTALS OF PROGRAMMING",
              viewurl: "https://spectrum.um.edu.my/course/view.php?id=501"
            }
          ]
        }
      }
    ]);

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/my/")) return new Response(dashHtml, { status: 200 });
      if (url.includes("/lib/ajax/service.php")) return new Response(ajaxCourses, { status: 200 });
      if (url.includes("/course/view.php?id=501")) return new Response(courseHtml, { status: 200 });
      return new Response(emptyAuthHtml, { status: 200 });
    });

    const syncRes = await fetch(`${baseUrl}/api/courses/sync`, { method: "POST" });
    expect(syncRes.status).toBe(200);
    const payload = (await syncRes.json()) as {
      ok: true;
      data: { courses: Array<{ attendanceUrl: string }>; filteredOut: Array<{ attendanceUrl: string }> };
    };
    const keptUrls = payload.data.courses.map((c) => c.attendanceUrl);
    const filteredUrls = payload.data.filteredOut.map((c) => c.attendanceUrl);
    expect(keptUrls).toContain("https://spectrum.um.edu.my/mod/attendance/view.php?id=111");
    expect(keptUrls).toContain("https://spectrum.um.edu.my/mod/attendance/view.php?id=333");
    expect(filteredUrls).toContain("https://spectrum.um.edu.my/mod/attendance/view.php?id=222");
  });

  it("handles Steel remote-login status, start, poll (pending -> connected), and cancel", async () => {
    const offStatus = await fetch(`${baseUrl}/api/remote-login/status`);
    expect(offStatus.status).toBe(200);
    expect(await offStatus.json()).toMatchObject({ ok: true, data: { available: false } });

    const missingKey = await fetch(`${baseUrl}/api/remote-login/start`, { method: "POST" });
    expect(missingKey.status).toBe(503);

    process.env.STEEL_API_KEY = "steel-test-key";
    const onStatus = await fetch(`${baseUrl}/api/remote-login/status`);
    expect(await onStatus.json()).toMatchObject({ ok: true, data: { available: true } });

    steelMock.startSession.mockResolvedValueOnce({
      sessionId: "sess_12345678",
      liveViewUrl: "https://api.steel.dev/v1/sessions/sess_12345678/player"
    });
    const started = await fetch(`${baseUrl}/api/remote-login/start`, { method: "POST" });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({
      ok: true,
      data: {
        sessionId: "sess_12345678",
        liveViewUrl: "https://api.steel.dev/v1/sessions/sess_12345678/player"
      }
    });

    // Pre-login unauthenticated cookie -> stays pending
    steelMock.readSpectrumCookie.mockResolvedValueOnce({ active: true, moodleSession: "pre-login-cookie" });
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 303, headers: { location: "https://spectrum.um.edu.my/login/index.php" } })
    );
    const pending = await fetch(`${baseUrl}/api/remote-login/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_12345678" })
    });
    expect(pending.status).toBe(200);
    expect(await pending.json()).toMatchObject({ ok: true, data: { status: "pending" } });
    expect(steelMock.releaseSession).not.toHaveBeenCalled();

    // Post-login valid cookie -> saves session and releases remote browser
    const dashHtml = await readFixture("dashboard.html");
    steelMock.readSpectrumCookie.mockResolvedValueOnce({ active: true, moodleSession: "valid-remote-cookie" });
    fetchMock.mockResolvedValueOnce(new Response(dashHtml, { status: 200 }));
    const connected = await fetch(`${baseUrl}/api/remote-login/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_12345678" })
    });
    expect(connected.status).toBe(200);
    expect(await connected.json()).toMatchObject({
      ok: true,
      data: { status: "connected", session: { configured: true, valid: true } }
    });
    expect(steelMock.releaseSession).toHaveBeenCalledWith("steel-test-key", "sess_12345678");
    const store = createStore(tmpDir);
    expect(await store.readSession()).toBe("valid-remote-cookie");

    // Cancel releases session cleanly
    const cancel = await fetch(`${baseUrl}/api/remote-login/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_12345678" })
    });
    expect(cancel.status).toBe(200);
    expect(await cancel.json()).toMatchObject({ ok: true, data: { released: true } });
    expect(steelMock.releaseSession).toHaveBeenCalledTimes(2);
  });

  it("handles Steel remote MAYA start and maya-poll saving slots and releasing session", async () => {
    process.env.STEEL_API_KEY = "steel-test-key";
    steelMock.startSession.mockResolvedValueOnce({
      sessionId: "maya_12345678",
      liveViewUrl: "https://api.steel.dev/v1/sessions/maya_12345678/player"
    });
    const started = await fetch(`${baseUrl}/api/remote-login/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "maya" })
    });
    expect(started.status).toBe(200);
    expect(steelMock.startSession).toHaveBeenCalledWith("steel-test-key", "https://maya.um.edu.my/");

    steelMock.readMayaSlots.mockResolvedValueOnce({ active: true, slots: [] });
    const pending = await fetch(`${baseUrl}/api/remote-login/maya-poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "maya_12345678" })
    });
    expect(await pending.json()).toMatchObject({ ok: true, data: { status: "pending" } });
    expect(steelMock.releaseSession).not.toHaveBeenCalled();

    steelMock.readMayaSlots.mockResolvedValueOnce({
      active: true,
      slots: [
        { courseCode: "wix1002", occ: "04", day: "Tue", startTime: "08:00", endTime: "11:00" }
      ]
    });
    const connected = await fetch(`${baseUrl}/api/remote-login/maya-poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "maya_12345678" })
    });
    expect(connected.status).toBe(200);
    expect(await connected.json()).toMatchObject({
      ok: true,
      data: {
        status: "connected",
        timetable: {
          slots: [{ courseCode: "WIX1002", occ: "4", day: "Tue", startTime: "08:00", endTime: "11:00" }]
        }
      }
    });
    expect(steelMock.releaseSession).toHaveBeenCalledWith("steel-test-key", "maya_12345678");
    const store = createStore(tmpDir);
    expect((await store.readMaya()).slots).toHaveLength(1);
  });

  it("upgrades MoodleSession to a Moodle Mobile token without leaking raw tokens", async () => {
    const dashHtml = await readFixture("dashboard.html");
    const encoded = Buffer.from("sig:::MOBILE_SECRET_TOKEN_1:::PRIVATE_SECRET_TOKEN_2", "utf8").toString(
      "base64"
    );

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/my/")) return new Response(dashHtml, { status: 200 });
      if (url.includes("/admin/tool/mobile/launch.php")) {
        return new Response(null, {
          status: 302,
          headers: { location: `moodlemobile://token=${encoded}` }
        });
      }
      if (url.includes("/webservice/rest/server.php")) {
        return new Response(JSON.stringify({ userid: 4242 }), { status: 200 });
      }
      return new Response("", { status: 404 });
    });

    const putRes = await fetch(`${baseUrl}/api/session`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ moodleSession: "cookie-abc" })
    });
    const text = await putRes.text();
    expect(putRes.status).toBe(200);
    expect(text).not.toContain("MOBILE_SECRET_TOKEN_1");
    expect(text).not.toContain("PRIVATE_SECRET_TOKEN_2");
    expect(JSON.parse(text)).toMatchObject({
      ok: true,
      data: { configured: true, valid: true, mobileTokenConfigured: true }
    });

    const store = createStore(tmpDir);
    const auth = await store.readSessionAuth();
    expect(auth).toMatchObject({
      moodleSession: "cookie-abc",
      mobileToken: "MOBILE_SECRET_TOKEN_1",
      privateToken: "PRIVATE_SECRET_TOKEN_2",
      userId: 4242
    });
  });

  it("auto-refreshes an expired MoodleSession via mobile token during scheduled check", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("expired-cookie", {
      mobileToken: "mob-tok",
      privateToken: "priv-tok",
      userId: 4242
    });
    await store.writeWebhookUrl("https://discord.com/api/webhooks/1234567890/TOKEN_REFRESH_1");
    await store.writeCourses([
      {
        id: "mod-123456",
        courseName: "WIX1002",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
        source: "manual"
      }
    ]);

    const emptyHtml = await readFixture("attendance-empty.html");
    let firstAttendanceHit = true;

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/webservice/rest/server.php")) {
        return new Response(
          JSON.stringify({
            key: "autokey999",
            autologinurl: "https://spectrum.um.edu.my/admin/tool/mobile/autologin.php"
          }),
          { status: 200 }
        );
      }
      if (url.includes("/admin/tool/mobile/autologin.php")) {
        return new Response(null, {
          status: 302,
          headers: { "set-cookie": "MoodleSession=fresh-renewed-cookie; Path=/; HttpOnly" }
        });
      }
      if (url.includes("/mod/attendance/view.php")) {
        const cookieHeader = (init?.headers as Record<string, string> | undefined)?.Cookie ?? "";
        if (firstAttendanceHit || cookieHeader.includes("expired-cookie")) {
          firstAttendanceHit = false;
          return new Response(null, {
            status: 303,
            headers: { location: "https://spectrum.um.edu.my/login/index.php" }
          });
        }
        return new Response(emptyHtml, { status: 200 });
      }
      return new Response("", { status: 404 });
    });

    const summary = await runScheduledNotificationCheck({
      dataDir: tmpDir,
      spectrumClient: createSpectrumClient(fetchMock),
      webhookFetch: webhookFetchMock
    });

    expect(summary).toMatchObject({
      checkedCourses: 1,
      expiredAlertSent: false,
      alertsSent: 0
    });
    expect(webhookFetchMock).not.toHaveBeenCalled();
    expect(await store.readSession()).toBe("fresh-renewed-cookie");
  });

  it("auto-filters OCCs using Moodle groups on sync and extracts weekly timetable on /api/timetable/sync", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token", {
      mobileToken: "mob-tok",
      privateToken: "priv-tok",
      userId: 4242
    });

    const dashHtml = await readFixture("dashboard.html");
    const courseHtml = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        <a href="https://spectrum.um.edu.my/mod/attendance/view.php?id=111"><span class="instancename">Attendance OCC4</span></a>
        <a href="https://spectrum.um.edu.my/mod/attendance/view.php?id=222"><span class="instancename">Attendance OCC 7</span></a>
      </html>
    `;
    const scheduleHtml = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        <table>
          <tr><td>Tue 6 Jan 2026</td><td>08:00 - 11:00</td><td>Lecture</td></tr>
        </table>
      </html>
    `;
    const emptyAuthHtml =
      '<html><script>var M={};M.cfg={"sesskey":"abc"};</script><div class="usermenu"></div></html>';
    const ajaxCourses = JSON.stringify([
      {
        error: false,
        data: {
          courses: [
            {
              id: 501,
              fullname: "WIX1002 FUNDAMENTALS OF PROGRAMMING",
              viewurl: "https://spectrum.um.edu.my/course/view.php?id=501"
            }
          ]
        }
      }
    ]);

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/my/")) return new Response(dashHtml, { status: 200 });
      if (url.includes("/lib/ajax/service.php")) return new Response(ajaxCourses, { status: 200 });
      if (url.includes("/course/view.php?id=501")) return new Response(courseHtml, { status: 200 });
      if (url.includes("/webservice/rest/server.php")) {
        const body = String(init?.body ?? "");
        if (body.includes("core_group_get_course_user_groups") && body.includes("courseid=501")) {
          return new Response(JSON.stringify({ groups: [{ name: "OCC 4" }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ groups: [] }), { status: 200 });
      }
      if (url.includes("/mod/attendance/view.php") && url.includes("view=5")) {
        return new Response(scheduleHtml, { status: 200 });
      }
      return new Response(emptyAuthHtml, { status: 200 });
    });

    const syncRes = await fetch(`${baseUrl}/api/courses/sync`, { method: "POST" });
    expect(syncRes.status).toBe(200);
    const syncPayload = (await syncRes.json()) as {
      ok: true;
      data: {
        courses: Array<{ attendanceUrl: string }>;
        filteredOut: Array<{ attendanceUrl: string }>;
        detectedOccs: Record<string, string[]>;
      };
    };
    expect(syncPayload.data.detectedOccs).toEqual({ WIX1002: ["4"] });
    expect(syncPayload.data.courses.map((c) => c.attendanceUrl)).toContain(
      "https://spectrum.um.edu.my/mod/attendance/view.php?id=111"
    );
    expect(syncPayload.data.filteredOut.map((c) => c.attendanceUrl)).toContain(
      "https://spectrum.um.edu.my/mod/attendance/view.php?id=222"
    );

    const ttRes = await fetch(`${baseUrl}/api/timetable/sync`, { method: "POST" });
    expect(ttRes.status).toBe(200);
    expect(await ttRes.json()).toMatchObject({
      ok: true,
      data: {
        slots: [
          { courseCode: "WIX1002", occ: "4", day: "Tue", startTime: "08:00", endTime: "11:00" }
        ]
      }
    });
  });

  it("retries Discord webhook HTTP 429 using Retry-After", async () => {
    const sleepCalls: number[] = [];
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ retry_after: 0.25 }), { status: 429, headers: { "Retry-After": "0.5" } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await sendDiscordWebhook(
      "https://discord.com/api/webhooks/1234567890/TOKEN_429_RETRY",
      { content: "hello" },
      mockFetch,
      { sleepImpl: async (ms) => { sleepCalls.push(ms); }, minIntervalMs: 0 }
    );

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(sleepCalls).toEqual([500]);
  });

  it("baselines course updates without alerting, then detects new files and announcements", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeWebhookUrl("https://discord.com/api/webhooks/1234567890/TOKEN_UPDATES_1");
    await store.writeCourses([
      {
        id: "mod-111",
        courseName: "WIX1002 FUNDAMENTALS — Attendance OCC4",
        courseUrl: "https://spectrum.um.edu.my/course/view.php?id=151",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=111",
        source: "synced"
      }
    ]);

    const coursePage1 = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        <a href="https://spectrum.um.edu.my/mod/resource/view.php?id=1"><span class="instancename">Week 1 Slides</span></a>
        <a href="https://spectrum.um.edu.my/mod/forum/view.php?id=9"><span class="instancename">Announcements</span></a>
      </html>
    `;
    const forumPage1 = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        <h1>Announcements</h1>
        <a href="https://spectrum.um.edu.my/mod/forum/discuss.php?d=10">Welcome</a>
      </html>
    `;
    const coursePage2 = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        <a href="https://spectrum.um.edu.my/mod/resource/view.php?id=1"><span class="instancename">Week 1 Slides</span></a>
        <a href="https://spectrum.um.edu.my/mod/resource/view.php?id=2"><span class="instancename">Week 2 Notes</span></a>
        <a href="https://spectrum.um.edu.my/mod/forum/view.php?id=9"><span class="instancename">Announcements</span></a>
      </html>
    `;
    const forumPage2 = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        <h1>Announcements</h1>
        <a href="https://spectrum.um.edu.my/mod/forum/discuss.php?d=10">Welcome</a>
        <a href="https://spectrum.um.edu.my/mod/forum/discuss.php?d=11">Quiz Moved to Friday</a>
      </html>
    `;

    let run = 1;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/course/view.php?id=151")) {
        return new Response(run === 1 ? coursePage1 : coursePage2, { status: 200 });
      }
      if (url.includes("/mod/forum/view.php?id=9")) {
        return new Response(run === 1 ? forumPage1 : forumPage2, { status: 200 });
      }
      return new Response("", { status: 404 });
    });
    webhookFetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    // Baseline run sends no Discord alerts
    const first = await fetch(`${baseUrl}/api/updates/check`, { method: "POST" });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      ok: true,
      data: { checkedCourses: 1, baselineInitialized: true, newFiles: 0, newAnnouncements: 0, alertsSent: 0 }
    });
    expect(webhookFetchMock).not.toHaveBeenCalled();

    // Second run detects 1 new file and 1 new announcement and alerts Discord
    run = 2;
    const second = await fetch(`${baseUrl}/api/updates/check`, { method: "POST" });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      ok: true,
      data: { checkedCourses: 1, baselineInitialized: false, newFiles: 1, newAnnouncements: 1, alertsSent: 2 }
    });
    expect(webhookFetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(webhookFetchMock.mock.calls[0]?.[1]?.body)) as {
      embeds: Array<{ title: string; color: number }>;
    };
    expect(body.embeds).toHaveLength(2);
    expect(body.embeds.some((e) => e.color === 0x57f287 && e.title.includes("1 new SPeCTRUM file"))).toBe(true);
    expect(body.embeds.some((e) => e.color === 0x5865f2 && e.title.includes("1 new SPeCTRUM announcement"))).toBe(true);
  });

  it("filters out other-OCC assignments in GET /api/tasks using known OCCs", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeMaya({
      slots: [
        { id: "s1", courseCode: "WIX1002", occ: "4", day: "Tue", startTime: "08:00", endTime: "11:00" }
      ],
      syncedAt: new Date().toISOString()
    });

    const dashHtml = await readFixture("dashboard.html");
    const dueTs = Math.floor(Date.now() / 1000) + 86400;
    fetchMock
      .mockResolvedValueOnce(new Response(dashHtml, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              error: false,
              data: {
                events: [
                  {
                    id: 1,
                    name: "Lab 5 OCC 4",
                    modulename: "assign",
                    timesort: dueTs,
                    url: "https://spectrum.um.edu.my/mod/assign/view.php?id=1",
                    course: { id: 151, fullname: "WIX1002 FUNDAMENTALS" }
                  },
                  {
                    id: 2,
                    name: "Lab 5 OCC 7",
                    modulename: "assign",
                    timesort: dueTs,
                    url: "https://spectrum.um.edu.my/mod/assign/view.php?id=2",
                    course: { id: 151, fullname: "WIX1002 FUNDAMENTALS" }
                  },
                  {
                    id: 3,
                    name: "Final Project",
                    modulename: "assign",
                    timesort: dueTs,
                    url: "https://spectrum.um.edu.my/mod/assign/view.php?id=3",
                    course: { id: 151, fullname: "WIX1002 FUNDAMENTALS" }
                  }
                ]
              }
            }
          ]),
          { status: 200 }
        )
      );

    const res = await fetch(`${baseUrl}/api/tasks`);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { ok: true; data: { tasks: Array<{ id: string }> } };
    expect(payload.data.tasks.map((t) => t.id)).toEqual(["1", "3"]);
  });

  it("crawls linked section pages and captures all 9 tutorial files on updates reset", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeCourses([
      {
        id: "mod-111",
        courseName: "WIX1003 COMPUTER SYSTEMS — Attendance",
        courseUrl: "https://spectrum.um.edu.my/course/view.php?id=152",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=111",
        source: "synced"
      }
    ]);

    const mainCourseHtml = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        <a href="https://spectrum.um.edu.my/course/section.php?id=900">Tutorials</a>
      </html>
    `;
    const tutorialLinks = Array.from({ length: 9 }, (_, i) =>
      `<a href="https://spectrum.um.edu.my/mod/resource/view.php?id=${i + 1}"><span class="instancename">Tutorial ${i + 1}</span></a>`
    ).join("\n");
    const sectionHtml = `
      <html>
        <script>var M={};M.cfg={"sesskey":"abc"};</script>
        <div class="usermenu"></div>
        ${tutorialLinks}
      </html>
    `;

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/course/section.php?id=900")) return new Response(sectionHtml, { status: 200 });
      if (url.includes("/course/view.php?id=152")) return new Response(mainCourseHtml, { status: 200 });
      return new Response("", { status: 404 });
    });

    const res = await fetch(`${baseUrl}/api/updates/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reset: true })
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: true;
      data: { recentUpdates: Array<{ title: string }> };
    };
    expect(payload.data.recentUpdates).toHaveLength(9);
    expect(payload.data.recentUpdates.map((u) => u.title)).toEqual(
      Array.from({ length: 9 }, (_, i) => `Tutorial ${i + 1}`)
    );
  });

  it("sends MoodleMobile User-Agent during mobile session auto-refresh and extracts MoodleSession", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            key: "auto-key-123",
            autologinurl: "https://spectrum.um.edu.my/admin/tool/mobile/autologin.php"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response("", {
          status: 303,
          headers: {
            Location: "https://spectrum.um.edu.my/my/",
            "Set-Cookie": "MoodleSession=fresh-session-xyz; Path=/; Secure; HttpOnly"
          }
        })
      );

    const client = createSpectrumClient(fetchMock);
    const refreshed = await client.refreshMoodleSessionFromMobileToken("mob-tok", "priv-tok", 42);
    expect(refreshed).toBe("fresh-session-xyz");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    const secondHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>;
    expect(firstHeaders?.["User-Agent"]).toBe("MoodleMobile");
    expect(secondHeaders?.["User-Agent"]).toBe("MoodleMobile");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("userid=42");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("key=auto-key-123");
  });

  it("configures Steel sessions for fullscreen desktop and portrait mobile with controls hidden", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "sess_desktop123",
            debugUrl: "https://connect.steel.dev/sessions/sess_desktop123",
            websocketUrl: "wss://connect.steel.dev/ws"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "sess_mobile1234",
            debugUrl: "https://connect.steel.dev/sessions/sess_mobile1234",
            websocketUrl: "wss://connect.steel.dev/ws"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    // Avoid waiting for CDP connect timeout by rejecting open immediately via error listener
    const instantFailWs = class {
      addEventListener(event: string, cb: () => void) {
        if (event === "error") queueMicrotask(cb);
      }
      send() {}
      close() {}
    } as unknown as typeof WebSocket;

    const steel = createSteelClient({ fetchImpl: fetchMock, WebSocketImpl: instantFailWs });
    const desktop = await steel.startSession("steel-key", "https://spectrum.um.edu.my/my/");
    const mobile = await steel.startSession("steel-key", "https://spectrum.um.edu.my/my/", {
      isMobile: true
    });

    const desktopBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const mobileBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(desktopBody.fullscreen).toBe(true);
    expect(desktopBody.deviceConfig).toBeUndefined();
    expect(mobileBody.deviceConfig).toEqual({ device: "mobile" });
    expect(mobileBody.fullscreen).toBeUndefined();

    expect(desktop.liveViewUrl).toContain("interactive=true");
    expect(desktop.liveViewUrl).toContain("showControls=false");
    expect(mobile.liveViewUrl).toContain("interactive=true");
    expect(mobile.liveViewUrl).toContain("showControls=false");
  });

  it("starts Steel on launch.php, captures privateToken on poll, and stays pending on launch.php without token", async () => {
    process.env.STEEL_API_KEY = "steel-test-key";
    steelMock.startSession.mockResolvedValueOnce({
      sessionId: "sess_launch01",
      liveViewUrl: "https://connect.steel.dev/sessions/sess_launch01"
    });

    const started = await fetch(`${baseUrl}/api/remote-login/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "spectrum" })
    });
    expect(started.status).toBe(200);
    const startUrl = steelMock.startSession.mock.calls[0]?.[1] ?? "";
    expect(startUrl).toMatch(
      /^https:\/\/spectrum\.um\.edu\.my\/admin\/tool\/mobile\/launch\.php\?service=moodle_mobile_app&passport=[a-f0-9]{32}&confirmed=1$/
    );

    // Still on launch.php without token link -> stays pending (does not hit /my/)
    steelMock.readSpectrumCookie.mockResolvedValueOnce({
      active: true,
      moodleSession: "fresh-moodle-cookie",
      launchTokenUrl: null,
      pageUrl: "https://spectrum.um.edu.my/admin/tool/mobile/launch.php?service=moodle_mobile_app"
    });
    const pending = await fetch(`${baseUrl}/api/remote-login/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_launch01" })
    });
    expect(pending.status).toBe(200);
    expect(await pending.json()).toMatchObject({ ok: true, data: { status: "pending" } });
    expect(fetchMock).not.toHaveBeenCalled();

    // Token link present -> parses privateToken, fetches userId, saves both, releases session
    const encodedToken = encodeURIComponent(
      Buffer.from("hash:::mob-tok-abc:::priv-tok-xyz", "utf8").toString("base64")
    );
    steelMock.readSpectrumCookie.mockResolvedValueOnce({
      active: true,
      moodleSession: "fresh-moodle-cookie",
      launchTokenUrl: `moodlemobile://token=${encodedToken}`,
      pageUrl: "https://spectrum.um.edu.my/admin/tool/mobile/launch.php?service=moodle_mobile_app&confirmed=1"
    });
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ userid: 99 }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );

    const connected = await fetch(`${baseUrl}/api/remote-login/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_launch01" })
    });
    expect(connected.status).toBe(200);
    expect(await connected.json()).toMatchObject({
      ok: true,
      data: {
        status: "connected",
        session: {
          configured: true,
          valid: true,
          mobileTokenConfigured: true,
          autoRefreshReady: true
        }
      }
    });
    const store = createStore(tmpDir);
    const saved = await store.readSessionAuth();
    expect(saved).toMatchObject({
      moodleSession: "fresh-moodle-cookie",
      mobileToken: "mob-tok-abc",
      privateToken: "priv-tok-xyz",
      userId: 99
    });
    expect(steelMock.releaseSession).toHaveBeenCalledWith("steel-test-key", "sess_launch01");
  });

  it("validates and forwards POST /api/remote-login/type to Steel", async () => {
    process.env.STEEL_API_KEY = "steel-test-key";

    const empty = await fetch(`${baseUrl}/api/remote-login/type`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_12345678", text: "" })
    });
    expect(empty.status).toBe(400);

    steelMock.typeText.mockResolvedValueOnce({ active: true });
    const sent = await fetch(`${baseUrl}/api/remote-login/type`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_12345678", text: "secret-pass", submit: true })
    });
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ ok: true, data: { status: "sent" } });
    expect(steelMock.typeText).toHaveBeenCalledWith("steel-test-key", "sess_12345678", "secret-pass", true);

    steelMock.typeText.mockResolvedValueOnce({ active: false });
    const expired = await fetch(`${baseUrl}/api/remote-login/type`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_12345678", text: "abc" })
    });
    expect(expired.status).toBe(200);
    expect(await expired.json()).toMatchObject({ ok: true, data: { status: "expired" } });
  });

  it("auto-refreshes expired MoodleSession on GET /api/attendance and in runScheduledSessionKeepalive", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("expired-cookie", {
      mobileToken: "mob-1",
      privateToken: "priv-1",
      userId: 7
    });
    await store.writeCourses([
      {
        id: "mod-10",
        courseName: "WIX1002",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=10",
        source: "manual"
      }
    ]);

    const emptyAttHtml = await readFixture("attendance-empty.html");
    fetchMock
      // First /api/attendance call expires
      .mockResolvedValueOnce(
        new Response(null, { status: 303, headers: { location: "https://spectrum.um.edu.my/login/index.php" } })
      )
      // tool_mobile_get_autologin_key
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            key: "key-1",
            autologinurl: "https://spectrum.um.edu.my/admin/tool/mobile/autologin.php"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      // autologin endpoint sets fresh cookie
      .mockResolvedValueOnce(
        new Response(null, {
          status: 303,
          headers: { "Set-Cookie": "MoodleSession=refreshed-cookie-1; Path=/; HttpOnly" }
        })
      )
      // Retried attendance fetch succeeds
      .mockResolvedValueOnce(new Response(emptyAttHtml, { status: 200 }));

    const attRes = await fetch(`${baseUrl}/api/attendance`);
    expect(attRes.status).toBe(200);
    expect(await store.readSession()).toBe("refreshed-cookie-1");

    // Now test runScheduledSessionKeepalive refreshing an expired cookie
    const dashHtml = await readFixture("dashboard.html");
    const keepFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, { status: 303, headers: { location: "https://spectrum.um.edu.my/login/index.php" } })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            key: "key-2",
            autologinurl: "https://spectrum.um.edu.my/admin/tool/mobile/autologin.php"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 303,
          headers: { "Set-Cookie": "MoodleSession=refreshed-cookie-2; Path=/; HttpOnly" }
        })
      )
      .mockResolvedValueOnce(new Response(dashHtml, { status: 200 }));

    const keepalive = await runScheduledSessionKeepalive({
      dataDir: tmpDir,
      spectrumClient: createSpectrumClient(keepFetch)
    });
    expect(keepalive).toEqual({ ok: true, refreshed: true });
    expect(await store.readSession()).toBe("refreshed-cookie-2");
  });
});
