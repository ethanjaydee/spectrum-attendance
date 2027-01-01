import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AppError,
  dedupeOverlappingSlots,
  extractCourseCode,
  extractCourseTitle,
  extractOccTokens,
  extractSesskey,
  filterCoursesByMaya,
  filterTasksByOccMap,
  parseAttendanceSchedule,
  parseAttendanceTable,
  parseCourseAttendanceLinks,
  parseCourseMaterials,
  parseEmbeddedAnnouncements,
  parseEnrolledCourses,
  parseFolderFiles,
  parseForumDiscussions,
  parseMobileLaunchToken,
  parseSubmissionForm,
  parseSubmissionResult,
  parseUpcomingTasks
} from "../src/server/parser.js";

const fixturesDir = path.resolve(process.cwd(), "tests/fixtures");
const readFixture = (name: string) => fs.readFileSync(path.join(fixturesDir, name), "utf8");

describe("parser", () => {
  it("extracts sesskey from authenticated dashboard HTML", () => {
    const result = extractSesskey(readFixture("dashboard.html"));
    expect(result).toEqual({ sesskey: "abc123XYZ", authenticated: true });
  });

  it("marks login HTML as unauthenticated", () => {
    const loginHtml = '<form id="login" action="/login/index.php"><input name="password" /></form>';
    expect(extractSesskey(loginHtml)).toEqual({ sesskey: "", authenticated: false });
  });

  it("parses enrolled courses from dashboard HTML", () => {
    const courses = parseEnrolledCourses(readFixture("dashboard.html"));
    expect(courses).toEqual([
      {
        courseName: "WIA2005 Algorithm Design and Analysis",
        courseUrl: "https://spectrum.um.edu.my/course/view.php?id=9876"
      },
      {
        courseName: "WIX2002 Project Management",
        courseUrl: "https://spectrum.um.edu.my/course/view.php?id=5432"
      }
    ]);
  });

  it("parses enrolled courses from Moodle AJAX JSON", () => {
    const ajaxJson = JSON.stringify([
      {
        error: false,
        data: {
          courses: [
            {
              id: 42,
              fullname: "WIA1002 Data Structure",
              viewurl: "https://spectrum.um.edu.my/course/view.php?id=42"
            }
          ]
        }
      }
    ]);
    expect(parseEnrolledCourses(ajaxJson)).toEqual([
      {
        courseName: "WIA1002 Data Structure",
        courseUrl: "https://spectrum.um.edu.my/course/view.php?id=42"
      }
    ]);
  });

  it("extracts attendance activity links from course HTML", () => {
    const links = parseCourseAttendanceLinks(readFixture("course-page.html"), {
      courseName: "WIA2005 Algorithm Design and Analysis",
      courseUrl: "https://spectrum.um.edu.my/course/view.php?id=9876"
    });
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({
      id: "mod-123456",
      courseName: "WIA2005 Algorithm Design and Analysis — Lecture Attendance",
      attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456",
      source: "synced"
    });
    expect(links[1]).toMatchObject({
      id: "mod-123457",
      courseName: "WIA2005 Algorithm Design and Analysis",
      attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=123457",
      source: "synced"
    });
  });

  it("finds open sessions and returns empty array when none are open", () => {
    const baseUrl = "https://spectrum.um.edu.my/mod/attendance/view.php?id=123456";
    const open = parseAttendanceTable(readFixture("attendance-open.html"), baseUrl);
    expect(open).toEqual([
      {
        sessionId: "777",
        submitUrl: "https://spectrum.um.edu.my/mod/attendance/attendance.php?sessid=777&sesskey=abc123XYZ",
        description: "Week 10 Lecture",
        dateLabel: "Mon 29 Dec 2026 10:00AM - 12:00PM"
      }
    ]);
    expect(parseAttendanceTable(readFixture("attendance-empty.html"), baseUrl)).toEqual([]);
  });

  it("parses password-protected submission form and hidden Moodle fields", () => {
    const submitUrl = "https://spectrum.um.edu.my/mod/attendance/attendance.php?sessid=777";
    const form = parseSubmissionForm(readFixture("submit-form-password.html"), submitUrl);
    expect(form.requiresPassword).toBe(true);
    expect(form.actionUrl).toBe("https://spectrum.um.edu.my/mod/attendance/attendance.php");
    expect(form.hiddenFields).toMatchObject({
      sessid: "777",
      sesskey: "liveKey999",
      _qf__mod_attendance_form_studentattendance: "1",
      submitbutton: "Save changes"
    });
    expect(form.statusOptions).toEqual([
      { id: "101", label: "Present" },
      { id: "102", label: "Late" },
      { id: "103", label: "Absent" }
    ]);
  });

  it("parses one-click form without password field and throws PARSE_ERROR on invalid HTML", () => {
    const oneClickHtml = readFixture("submit-form-password.html").replace(
      /<input[^>]*name="studentpassword"[^>]*>/,
      ""
    );
    const form = parseSubmissionForm(oneClickHtml, "https://spectrum.um.edu.my/mod/attendance/attendance.php?sessid=777");
    expect(form.requiresPassword).toBe(false);

    expect(() =>
      parseSubmissionForm("<html><body>Nothing here</body></html>", "https://spectrum.um.edu.my/mod/attendance/attendance.php")
    ).toThrow(AppError);
  });

  it("distinguishes confirmed submission from HTTP 200 password rejection", () => {
    expect(parseSubmissionResult(readFixture("submit-success.html"))).toEqual({
      submitted: true,
      recordedStatus: "Your attendance in this session has been recorded."
    });
    expect(parseSubmissionResult(readFixture("submit-error-password.html"))).toEqual({
      submitted: false,
      errorMessage: "Incorrect password. Please try again."
    });
  });

  it("parses upcoming timeline events, sanitizes external URLs, and sorts by dueAt", () => {
    const futureTs = Math.floor(Date.now() / 1000) + 2 * 86400;
    const earlierTs = Math.floor(Date.now() / 1000) + 3600;
    const ajaxJson = JSON.stringify([
      {
        error: false,
        data: {
          events: [
            {
              id: 2,
              name: "Final Report",
              modulename: "assign",
              timesort: futureTs,
              url: "https://evil.example/phish",
              course: { id: 10, fullname: "WIX1001" }
            },
            {
              id: 1,
              name: "Quiz 3",
              modulename: "quiz",
              timesort: earlierTs,
              action: { url: "https://spectrum.um.edu.my/mod/quiz/view.php?id=55" },
              course: { id: 11, fullname: "WIX1002" }
            },
            {
              id: 1,
              name: "Quiz 3 duplicate",
              modulename: "quiz",
              timesort: earlierTs,
              course: { id: 11, fullname: "WIX1002" }
            }
          ]
        }
      }
    ]);

    const tasks = parseUpcomingTasks(ajaxJson);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({
      id: "1",
      name: "Quiz 3",
      courseName: "WIX1002",
      activityName: "quiz",
      url: "https://spectrum.um.edu.my/mod/quiz/view.php?id=55"
    });
    expect(tasks[1]).toMatchObject({
      id: "2",
      name: "Final Report",
      courseName: "WIX1001",
      activityName: "assign",
      url: "https://spectrum.um.edu.my/course/view.php?id=10"
    });
  });

  it("extracts UM course codes and OCC tokens including multi-OCC labels", () => {
    expect(extractCourseCode("WIX1002 FUNDAMENTALS OF PROGRAMMING — Attendance OCC4")).toBe("WIX1002");
    expect(extractCourseCode("No code here")).toBeNull();

    expect(extractOccTokens("Attendance OCC4 (Tuesday 11am - 2pm)")).toEqual(["4"]);
    expect(extractOccTokens("Attendance OCC 07- Dr Adeleh")).toEqual(["7"]);
    expect(extractOccTokens("Tutorial Attendance OCC 1 & 1M 15:00 - 16:00")).toEqual(["1", "1M"]);
    expect(extractOccTokens("Occurrence: 05")).toEqual(["5"]);
    expect(extractOccTokens("Lecture Attendance")).toEqual([]);
  });

  it("filters SPeCTRUM courses by MAYA course code and OCC while keeping shared lectures", () => {
    const courses = [
      {
        id: "1",
        courseName: "WIX1002 FUNDAMENTALS OF PROGRAMMING — Lecture Attendance",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=1",
        source: "synced" as const
      },
      {
        id: "2",
        courseName: "WIX1002 FUNDAMENTALS OF PROGRAMMING — Attendance OCC4 (Dr Atif)",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=2",
        source: "synced" as const
      },
      {
        id: "3",
        courseName: "WIX1002 FUNDAMENTALS OF PROGRAMMING — Attendance OCC 7- Dr Adeleh",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=3",
        source: "synced" as const
      },
      {
        id: "4",
        courseName: "WIA1007 INTRODUCTION TO DATA SCIENCE — Tutorial Attendance OCC 1 & 1M",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=4",
        source: "synced" as const
      },
      {
        id: "5",
        courseName: "WIX9999 UNREGISTERED COURSE — Attendance",
        attendanceUrl: "https://spectrum.um.edu.my/mod/attendance/view.php?id=5",
        source: "synced" as const
      }
    ];

    const slots = [
      { id: "a", courseCode: "WIX1002", occ: "4", day: "Tue" as const, startTime: "08:00", endTime: "11:00" },
      { id: "b", courseCode: "WIA1007", occ: "1M", day: "Wed" as const, startTime: "12:00", endTime: "14:00" }
    ];

    const { kept, filteredOut } = filterCoursesByMaya(courses, slots);
    expect(kept.map((c) => c.id)).toEqual(["1", "2", "4"]);
    expect(filteredOut.map((c) => c.id)).toEqual(["3", "5"]);

    const unfiltered = filterCoursesByMaya(courses, []);
    expect(unfiltered.kept).toHaveLength(5);
    expect(unfiltered.filteredOut).toHaveLength(0);
  });

  it("parses Moodle Mobile launch tokens from deep-link redirects", () => {
    const encoded = Buffer.from("sig123:::MOB_TOK_ABC:::PRIV_TOK_XYZ", "utf8").toString("base64");
    expect(parseMobileLaunchToken(`moodlemobile://token=${encoded}`)).toEqual({
      mobileToken: "MOB_TOK_ABC",
      privateToken: "PRIV_TOK_XYZ"
    });
    expect(parseMobileLaunchToken("https://spectrum.um.edu.my/my/")).toBeNull();
  });

  it("parses recurring weekly timetable slots from attendance view=5 HTML", () => {
    const html = `
      <table>
        <tr><td>Tue 6 Jan 2026</td><td>8:00AM - 11:00AM</td><td>Lecture</td></tr>
        <tr><td>Tue 13 Jan 2026</td><td>8:00AM - 11:00AM</td><td>Lecture</td></tr>
        <tr><td>Thu 8 Jan 2026</td><td>14:00 - 16:00</td><td>Tutorial</td></tr>
      </table>
    `;
    const slots = parseAttendanceSchedule(html, "WIX1002 FUNDAMENTALS — Attendance OCC4");
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatchObject({
      courseCode: "WIX1002",
      occ: "4",
      day: "Tue",
      startTime: "08:00",
      endTime: "11:00",
      activityType: "Lecture"
    });
    expect(slots[1]).toMatchObject({
      courseCode: "WIX1002",
      occ: "4",
      day: "Thu",
      startTime: "14:00",
      endTime: "16:00",
      activityType: "Tutorial"
    });
  });

  it("parses date-only attendance rows and falls back to course title day/time", () => {
    const dateOnlyHtml = `
      <table>
        <tr><td>29 Dec 2026</td><td>08:00 - 11:00</td><td>Lecture</td></tr>
        <tr><td>22/12/2026</td><td>14:00 - 16:00</td><td>Lab</td></tr>
        <tr><td>Week 21 - 27</td><td>No time here</td><td>Ignore</td></tr>
      </table>
    `;
    const fromDates = parseAttendanceSchedule(dateOnlyHtml, "WIX1002 — Attendance OCC4");
    expect(fromDates).toHaveLength(2);
    expect(fromDates[0]).toMatchObject({ day: "Tue", startTime: "08:00", endTime: "11:00" });
    expect(fromDates[1]).toMatchObject({ day: "Tue", startTime: "14:00", endTime: "16:00" });

    const fromTitleAmPm = parseAttendanceSchedule(
      "<table></table>",
      "WIX1002 FUNDAMENTALS — Attendance OCC4 (Tuesday 11am - 2pm) Dr Atif"
    );
    expect(fromTitleAmPm).toEqual([
      expect.objectContaining({ courseCode: "WIX1002", occ: "4", day: "Tue", startTime: "11:00", endTime: "14:00" })
    ]);

    const fromTitleNoMeridiem = parseAttendanceSchedule(
      "<table></table>",
      "WIX1002 FUNDAMENTALS — Attendance k ( L) Monday 12:00 - 02:00"
    );
    expect(fromTitleNoMeridiem).toEqual([
      expect.objectContaining({ courseCode: "WIX1002", day: "Mon", startTime: "12:00", endTime: "14:00" })
    ]);
  });

  it("extracts Group/OCC variants, formats course titles, parses Friday title, and dedupes overlaps", () => {
    expect(extractOccTokens("OCC/Group 6 Attendance")).toEqual(["6"]);
    expect(extractOccTokens("Attendance Group 48 - Dr. Amirah Shazana")).toEqual(["48"]);
    expect(extractOccTokens("Attendance Tutorial (Occ 5,Occ6)")).toEqual(["5", "6"]);
    expect(extractOccTokens("Attendance (Tutorials, OCC 4, 7, 10, 14)")).toEqual(["4", "7", "10", "14"]);

    expect(extractCourseTitle("WIX1002 FUNDAMENTALS OF PROGRAMMING — Attendance OCC4")).toBe(
      "Fundamentals of Programming"
    );
    expect(extractCourseTitle("WIX1001 COMPUTING MATHEMATICS I — Attendance")).toBe(
      "Computing Mathematics I"
    );

    const gulFriday = parseAttendanceSchedule(
      "<table></table>",
      "GUL1001 EMBRACE@UMLEADER — OCC/Group 6 Attendance | 2026/2027 Sem 1 (Time/ Day: 8 - 10 am/ Friday, Venue: DK5)"
    );
    expect(gulFriday).toEqual([
      expect.objectContaining({
        courseCode: "GUL1001",
        courseName: "EMBRACE@UMLEADER",
        occ: "6",
        day: "Fri",
        startTime: "08:00",
        endTime: "10:00"
      })
    ]);

    const htmlWithOutlier = `
      <table>
        <tr><td>Tue 6 Jan 2026</td><td>17:00 - 19:00</td><td>Lecture</td></tr>
        <tr><td>Tue 13 Jan 2026</td><td>17:00 - 19:00</td><td>Lecture</td></tr>
        <tr><td>Tue 20 Jan 2026</td><td>17:00 - 22:00</td><td>Extended</td></tr>
      </table>
    `;
    const recurring = parseAttendanceSchedule(htmlWithOutlier, "WIX1002 FUNDAMENTALS OF PROGRAMMING — OCC4");
    expect(recurring).toHaveLength(1);
    expect(recurring[0]).toMatchObject({ day: "Tue", startTime: "17:00", endTime: "19:00" });

    const deduped = dedupeOverlappingSlots([
      { id: "a", courseCode: "WIX1002", occ: "4", day: "Tue", startTime: "17:00", endTime: "22:00" },
      { id: "b", courseCode: "WIX1002", occ: "4", day: "Tue", startTime: "17:00", endTime: "19:00" }
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]).toMatchObject({ startTime: "17:00", endTime: "19:00" });
  });

  it("parses course materials, folder files, forum topics, and EN/MY embedded announcements", () => {
    const courseHtml = `
      <ul>
        <li class="section" id="section-1">
          <h3 class="sectionname">Pengumuman Penting</h3>
          <p><strong>Class Moved Online</strong></p>
          <p>Please join via Teams link at 10am.</p>
          <a href="https://spectrum.um.edu.my/mod/resource/view.php?id=101"><span class="instancename">Week 1 Slides<span class="accesshide"> File</span></span></a>
          <a href="https://spectrum.um.edu.my/mod/folder/view.php?id=202"><span class="instancename">Lab Files</span></a>
          <a href="https://spectrum.um.edu.my/mod/forum/view.php?id=303"><span class="instancename">Announcements</span></a>
          <a href="https://spectrum.um.edu.my/mod/forum/view.php?id=304"><span class="instancename">General Chat</span></a>
          <a href="https://spectrum.um.edu.my/mod/resource/view.php?id=105&action=edit">Ignore Action</a>
          <a href="https://spectrum.um.edu.my/course/section.php?id=77#top">Section 2</a>
          <a href="https://spectrum.um.edu.my/course/view.php?id=151&amp;section=3">Section 3</a>
        </li>
      </ul>
    `;
    const materials = parseCourseMaterials(courseHtml, "https://spectrum.um.edu.my/course/view.php?id=151");
    expect(materials.resources.map((r) => r.title)).toEqual(["Week 1 Slides", "Lab Files"]);
    expect(materials.folderUrls).toEqual(["https://spectrum.um.edu.my/mod/folder/view.php?id=202"]);
    expect(materials.forumUrls).toEqual(["https://spectrum.um.edu.my/mod/forum/view.php?id=303"]);
    expect(materials.sectionUrls).toEqual([
      "https://spectrum.um.edu.my/course/section.php?id=77",
      "https://spectrum.um.edu.my/course/view.php?id=151&section=3"
    ]);

    const embedded = parseEmbeddedAnnouncements(courseHtml, "https://spectrum.um.edu.my/course/view.php?id=151");
    expect(embedded).toHaveLength(1);
    expect(embedded[0]).toMatchObject({
      title: "Class Moved Online",
      body: "Please join via Teams link at 10am.",
      sectionTitle: "Pengumuman Penting"
    });
    expect(embedded[0]?.id.startsWith("embedded-announcement:")).toBe(true);

    const folderHtml = `
      <a href="https://spectrum.um.edu.my/pluginfile.php/12/mod_folder/content/0/lab1.pdf">lab1.pdf</a>
      <a href="https://evil.example/pluginfile.php/12/bad.pdf">bad.pdf</a>
    `;
    expect(parseFolderFiles(folderHtml, "https://spectrum.um.edu.my/mod/folder/view.php?id=202")).toEqual([
      {
        title: "lab1.pdf",
        url: "https://spectrum.um.edu.my/pluginfile.php/12/mod_folder/content/0/lab1.pdf"
      }
    ]);

    const forumHtml = `
      <h1>Announcements</h1>
      <a href="https://spectrum.um.edu.my/mod/forum/discuss.php?d=555&amp;parent=1">Midterm Date</a>
      <a href="https://spectrum.um.edu.my/mod/forum/discuss.php?d=555">Midterm Date duplicate</a>
    `;
    const forum = parseForumDiscussions(forumHtml, "https://spectrum.um.edu.my/mod/forum/view.php?id=303");
    expect(forum.isAnnouncement).toBe(true);
    expect(forum.topics).toEqual([
      { title: "Midterm Date", url: "https://spectrum.um.edu.my/mod/forum/discuss.php?d=555" }
    ]);
  });

  it("extracts section-level Text & Media labels and section summaries across all sections", () => {
    const html = `
      <ul>
        <li class="section" id="section-10">
          <h3 class="sectionname">Week 10</h3>
          <div class="summarytext">
            <p>Week 10 slides and recorded lecture instructions are posted below.</p>
          </div>
          <ul class="section">
            <li class="activity modtype_label" id="module-9876">
              <div class="contentwithoutlink">
                <span class="accesshide">Hidden label text</span>
                <button>Mark as done</button>
                <p>Dear Students,</p>
                <p>For lecture hall 2, the lecture session will be held in Asynchronous mode on 30th December 2026.</p>
                <p>Password Attendance: kalau9</p>
              </div>
            </li>
            <li class="activity modtype_label" id="module-short">
              <div class="contentwithoutlink">
                <p>Slides</p>
              </div>
            </li>
          </ul>
        </li>
      </ul>
    `;

    const fromCourse = parseEmbeddedAnnouncements(
      html,
      "https://spectrum.um.edu.my/course/view.php?id=151"
    );
    expect(fromCourse).toHaveLength(2);

    const labelItem = fromCourse.find((item) => item.id.startsWith("section-label:module-9876:"));
    expect(labelItem).toBeDefined();
    expect(labelItem?.sectionTitle).toBe("Week 10");
    expect(labelItem?.title).toBe(
      "For lecture hall 2, the lecture session will be held in Asynchronous mode on 30th December 2026."
    );
    expect(labelItem?.body).toContain("Password Attendance: kalau9");
    expect(labelItem?.body).not.toContain("Hidden label text");
    expect(labelItem?.body).not.toContain("Mark as done");
    expect(labelItem?.url).toBe("https://spectrum.um.edu.my/course/view.php?id=151#module-9876");

    const summaryItem = fromCourse.find((item) => item.id.startsWith("section-summary:"));
    expect(summaryItem).toBeDefined();
    expect(summaryItem?.title).toBe(
      "Week 10 slides and recorded lecture instructions are posted below."
    );

    const fromSection = parseEmbeddedAnnouncements(
      html,
      "https://spectrum.um.edu.my/course/section.php?id=77"
    );
    const sectionLabelItem = fromSection.find((item) =>
      item.id.startsWith("section-label:module-9876:")
    );
    expect(sectionLabelItem?.id).toBe(labelItem?.id);
  });

  it("filters upcoming homework tasks by OCC while keeping course-wide assignments", () => {
    const occMap = new Map<string, Set<string>>([
      ["WIX1002", new Set(["4"])],
      ["GUL1001", new Set(["6"])]
    ]);
    const tasks = [
      { id: "1", name: "Final Project Submission", courseName: "WIX1002 FUNDAMENTALS", activityName: "assign", dueAt: "2026-12-30T10:00:00Z", overdue: false, url: "https://spectrum.um.edu.my/mod/assign/view.php?id=1" },
      { id: "2", name: "Lab 5 (OCC 4 & 5)", courseName: "WIX1002 FUNDAMENTALS", activityName: "assign", dueAt: "2026-12-30T10:00:00Z", overdue: false, url: "https://spectrum.um.edu.my/mod/assign/view.php?id=2" },
      { id: "3", name: "Lab 5 OCC 7", courseName: "WIX1002 FUNDAMENTALS", activityName: "assign", dueAt: "2026-12-30T10:00:00Z", overdue: false, url: "https://spectrum.um.edu.my/mod/assign/view.php?id=3" },
      { id: "4", name: "Reflection Group 48", courseName: "GUL1001 EMBRACE@UMLEADER", activityName: "assign", dueAt: "2026-12-30T10:00:00Z", overdue: false, url: "https://spectrum.um.edu.my/mod/assign/view.php?id=4" },
      { id: "5", name: "Reflection OCC/Group 6", courseName: "GUL1001 EMBRACE@UMLEADER", activityName: "assign", dueAt: "2026-12-30T10:00:00Z", overdue: false, url: "https://spectrum.um.edu.my/mod/assign/view.php?id=5" }
    ];
    const filtered = filterTasksByOccMap(tasks, occMap);
    expect(filtered.map((t) => t.id)).toEqual(["1", "2", "5"]);
  });

  it("parses URL-encoded base64 moodlemobile launch tokens including privateToken", () => {
    const rawPayload = "sitehash:::mobile-tok-123:::priv+tok/456=";
    const encoded = encodeURIComponent(Buffer.from(rawPayload, "utf8").toString("base64"));
    expect(encoded).toContain("%");
    const parsed = parseMobileLaunchToken(`moodlemobile://token=${encoded}`);
    expect(parsed).toEqual({
      mobileToken: "mobile-tok-123",
      privateToken: "priv+tok/456="
    });
  });
});
