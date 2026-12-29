const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function padTime(t) {
  const [h, m] = t.split(":");
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function normalizeOcc(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/^0+(?=\d)/, "");
}

function getDayHeaders() {
  const headers = [];
  const all = document.querySelectorAll("th, div, span, td");
  for (const el of all) {
    if (el.children.length > 3) continue;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    const match = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/i.exec(text);
    if (!match || text.length > 24) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const rawDay = match[1];
    const day = rawDay.charAt(0).toUpperCase() + rawDay.slice(1, 3).toLowerCase();
    if (!DAYS.includes(day)) continue;
    headers.push({ day, centerX: rect.left + rect.width / 2, top: rect.top });
  }
  // Keep one header per day closest to the top of the calendar grid
  const byDay = new Map();
  for (const h of headers) {
    const prev = byDay.get(h.day);
    if (!prev || h.top < prev.top) {
      byDay.set(h.day, h);
    }
  }
  return [...byDay.values()];
}

function matchDayByPosition(rect, dayHeaders, text) {
  if (dayHeaders.length >= 2) {
    const centerX = rect.left + rect.width / 2;
    let best = dayHeaders[0];
    let bestDist = Math.abs(centerX - best.centerX);
    for (const h of dayHeaders.slice(1)) {
      const dist = Math.abs(centerX - h.centerX);
      if (dist < bestDist) {
        best = h;
        bestDist = dist;
      }
    }
    if (best) return best.day;
  }
  const dayMatch = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?\b/i.exec(text);
  if (dayMatch) {
    const raw = dayMatch[1];
    return raw.charAt(0).toUpperCase() + raw.slice(1, 3).toLowerCase();
  }
  return "Mon";
}

function extractMayaSlots() {
  const codePattern = /Code:\s*([A-Z]{2,4}\d{4})/i;
  const occPattern = /Occ(?:urrence)?\s*[:#-]?\s*([0-9]+[A-Za-z]?)/i;
  const timePattern = /(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})/;

  const candidates = [];
  const all = document.querySelectorAll("div, td, li, article, section");
  for (const el of all) {
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (text.length > 500 || !codePattern.test(text) || !occPattern.test(text)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    candidates.push(el);
  }

  // Keep only innermost matching elements so wrapper containers aren't duplicated
  const cards = candidates.filter((el) => !candidates.some((other) => other !== el && el.contains(other)));
  const dayHeaders = getDayHeaders();
  const seen = new Set();
  const slots = [];

  for (const card of cards) {
    const text = (card.textContent || "").replace(/\s+/g, " ").trim();
    const codeMatch = codePattern.exec(text);
    const occMatch = occPattern.exec(text);
    if (!codeMatch || !occMatch) continue;

    const courseCode = codeMatch[1].toUpperCase();
    const occ = normalizeOcc(occMatch[1]);
    const timeMatch = timePattern.exec(text);
    const startTime = timeMatch ? padTime(timeMatch[1]) : "08:00";
    const endTime = timeMatch ? padTime(timeMatch[2]) : "10:00";
    const day = matchDayByPosition(card.getBoundingClientRect(), dayHeaders, text);

    const typeMatch = /\b(Lecture|Tutorial|Lab|Practical|Seminar)\b/i.exec(text);
    const locMatch = /(?:Room|Venue|Location)\s*:\s*([^,;|\n]{2,40})/i.exec(text);

    const id = `${courseCode}|${occ}|${day}|${startTime}|${endTime}`;
    if (seen.has(id)) continue;
    seen.add(id);

    slots.push({
      id,
      courseCode,
      occ,
      day,
      startTime,
      endTime,
      activityType: typeMatch ? typeMatch[1] : undefined,
      location: locMatch ? locMatch[1].trim() : undefined
    });
  }

  return slots;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === "EXTRACT_MAYA_TIMETABLE") {
    try {
      const slots = extractMayaSlots();
      sendResponse({ ok: true, slots });
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : "Failed to extract MAYA timetable" });
    }
    return true;
  }
  return false;
});
