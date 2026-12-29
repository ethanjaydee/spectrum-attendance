import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, runScheduledNotificationCheck } from "../src/server/server.js";
import { createSpectrumClient } from "../src/server/spectrumClient.js";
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

  beforeEach(async () => {
    delete process.env.VERCEL;
    delete process.env.APP_ACCESS_SECRET;
    delete process.env.CRON_SECRET;
    delete process.env.APP_ORIGIN;
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spectrum-test-"));
    fetchMock = vi.fn<typeof fetch>();
    webhookFetchMock = vi.fn<typeof fetch>();
    const client = createSpectrumClient(fetchMock);
    server = createServer({ dataDir: tmpDir, spectrumClient: client, webhookFetch: webhookFetchMock });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    delete process.env.VERCEL;
    delete process.env.APP_ACCESS_SECRET;
    delete process.env.CRON_SECRET;
    delete process.env.APP_ORIGIN;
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

  it("validates and persists weekly timetable slots", async () => {
    const emptyRes = await fetch(`${baseUrl}/api/timetable`);
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ ok: true, data: [] });

    const invalidTime = await fetch(`${baseUrl}/api/timetable`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slots: [{ day: "Mon", startTime: "12:00", endTime: "10:00", courseName: "WIX1001" }]
      })
    });
    expect(invalidTime.status).toBe(400);

    const invalidUrl = await fetch(`${baseUrl}/api/timetable`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slots: [
          {
            day: "Mon",
            startTime: "09:00",
            endTime: "11:00",
            courseName: "WIX1001",
            courseUrl: "https://evil.example/course/view.php?id=1"
          }
        ]
      })
    });
    expect(invalidUrl.status).toBe(400);

    const saveRes = await fetch(`${baseUrl}/api/timetable`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slots: [
          {
            id: "s1",
            day: "Tue",
            startTime: "10:00",
            endTime: "12:00",
            courseName: "WIX1001",
            location: "DK1",
            courseUrl: "https://spectrum.um.edu.my/course/view.php?id=10"
          }
        ]
      })
    });
    expect(saveRes.status).toBe(200);
    expect(await saveRes.json()).toMatchObject({
      ok: true,
      data: [{ id: "s1", day: "Tue", startTime: "10:00", endTime: "12:00", courseName: "WIX1001", location: "DK1" }]
    });

    const getRes = await fetch(`${baseUrl}/api/timetable`);
    expect(await getRes.json()).toMatchObject({
      ok: true,
      data: [{ id: "s1", courseName: "WIX1001" }]
    });
  });

  it("syncs weekly timetable from SPeCTRUM calendar while preserving manual slots", async () => {
    const store = createStore(tmpDir);
    await store.writeSession("valid-token");
    await store.writeTimetable([
      {
        id: "manual-1",
        day: "Fri",
        startTime: "14:00",
        endTime: "16:00",
        courseName: "Custom Lab",
        source: "manual"
      }
    ]);

    const dashHtml = await readFixture("dashboard.html");
    const ts = Math.floor(Date.UTC(2026, 11, 2, 1, 0) / 1000); // Wed 09:00 MYT
    fetchMock
      .mockResolvedValueOnce(new Response(dashHtml, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              error: false,
              data: {
                weeks: [
                  {
                    days: [
                      {
                        events: [
                          {
                            id: 50,
                            name: "Lecture OCC 4",
                            modulename: "attendance",
                            timestart: ts,
                            timeduration: 7200,
                            course: { id: 99, fullname: "WIX1003" }
                          }
                        ]
                      }
                    ]
                  }
                ]
              }
            }
          ]),
          { status: 200 }
        )
      );

    const res = await fetch(`${baseUrl}/api/timetable/sync`, { method: "POST" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; data: Array<{ courseName: string; day: string; source?: string }> };
    expect(body.data.some((s) => s.courseName === "Custom Lab" && s.source === "manual")).toBe(true);
    expect(body.data.some((s) => s.courseName === "WIX1003" && s.day === "Wed" && s.source === "synced")).toBe(true);
  });
});
