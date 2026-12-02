// F45 Upcoming Events – live board.
// Reads the published Google Sheet, keeps this studio's events,
// drops anything that ended before today, sorts by date.
(function () {
  "use strict";
  var CFG = window.F45_CONFIG || {};
  var params = new URLSearchParams(location.search);
  var slug = (params.get("studio") || "").toLowerCase();
  var demo = params.has("demo");
  var debug = params.has("debug");
  var studio = (CFG.studios || {})[slug];
  var TZ = studio ? studio.tz : "America/Phoenix";
  var CACHE_KEY = "f45-events-" + slug;
  var MONTHS = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];
  var MONTH_NAMES = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };

  // ---------- scale the 1920x1080 stage to any screen ----------
  function fit() {
    var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    document.getElementById("stage").style.transform = "scale(" + s + ")";
  }
  window.addEventListener("resize", fit);
  fit();

  function notice(msg) {
    var n = document.getElementById("notice");
    n.textContent = msg; n.hidden = !msg;
  }

  // ---------- helpers ----------
  function norm(s) {
    return String(s || "").toLowerCase().replace(/^\s*f45\s*/, "").replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
  }
  function todayISO() {
    // en-CA formats as YYYY-MM-DD
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function iso(y, m, d) { return y + "-" + pad(m + 1) + "-" + pad(d); }

  // Accepts 2026-10-20, 10/20/2026, 10-20-2026, Oct 20, 2026, October 20 2026 (time ignored)
  function parseDate(raw) {
    var s = String(raw || "").trim();
    if (!s) return null;
    var m;
    if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) return iso(+m[1], +m[2] - 1, +m[3]);
    if ((m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/))) return iso(+m[3], +m[1] - 1, +m[2]);
    if ((m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/))) {
      var mi = MONTH_NAMES[m[1].toLowerCase().slice(0, 3)];
      if (mi !== undefined) return iso(+m[3], mi, +m[2]);
    }
    return null;
  }

  // Accepts 6:00 PM, 06:00 PM, 6 PM, 18:00. Returns {label:"6:00 PM", min:1080} or null
  function parseTime(raw) {
    var m = String(raw || "").trim().match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])?\.?m?\.?$/i);
    if (!m) return null;
    var h = +m[1], mi = +(m[2] || 0), ap = m[3] ? m[3].toLowerCase() : null;
    if (h > 23 || mi > 59) return null;
    if (ap === "p" && h < 12) h += 12;
    if (ap === "a" && h === 12) h = 0;
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return { label: h12 + ":" + pad(mi) + " " + (h < 12 ? "AM" : "PM"), min: h * 60 + mi };
  }

  // RFC 4180 CSV parser (handles quotes, commas and line breaks inside cells)
  function parseCSV(text) {
    var rows = [], row = [], cell = "", q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += c;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  // Find columns by header text, so column order in the sheet doesn't matter
  function toEvents(rows) {
    if (!rows.length) return [];
    var h = rows[0].map(function (x) { return String(x).toLowerCase().trim(); });
    function find(test) { for (var i = 0; i < h.length; i++) if (test(h[i])) return i; return -1; }
    var c = {
      studio: find(function (x) { return x.indexOf("studio") === 0; }),
      name:   find(function (x) { return /\bname\b/.test(x) && x.indexOf("studio") < 0; }),
      start:  find(function (x) { return x.indexOf("start date") > -1; }),
      end:    find(function (x) { return x.indexOf("end date") > -1; }),
      time:   find(function (x) { return x.indexOf("time") > -1 && x.indexOf("end") < 0; }),
      detail: find(function (x) { return x.indexOf("detail") > -1; }),
      loc:    find(function (x) { return x === "location"; }),
      addr:   find(function (x) { return x.indexOf("off-site") > -1 || x.indexOf("address") > -1; }),
      hide:   find(function (x) { return x === "hide"; }),
      postTo: find(function (x) { return x.indexOf("post to") === 0; })
    };
    if (c.start < 0) c.start = find(function (x) { return /\bdate\b/.test(x) && !/end|submission/.test(x); });
    if (c.studio < 0 || c.name < 0 || c.start < 0) throw new Error("Sheet is missing a Studio, Event name or Start date column.");
    var out = [];
    for (var r = 1; r < rows.length; r++) {
      var v = rows[r];
      function g(i) { return i > -1 && v[i] != null ? String(v[i]).trim() : ""; }
      var start = parseDate(g(c.start));
      if (!g(c.name) || !start) continue;
      if (g(c.hide)) continue; // anything typed in a "Hide" column removes the event
      var end = parseDate(g(c.end));
      if (!end || end < start) end = start;
      var detail = g(c.detail), addr = g(c.addr), t = parseTime(g(c.time));
      if (/off/i.test(g(c.loc)) && addr && detail.indexOf(addr) < 0) detail = detail ? detail + " · " + addr : addr;
      if (t && detail.indexOf(t.label) < 0) detail = detail ? t.label + " · " + detail : t.label;
      // Admin link: "Post to" (All / AZ only / CO only) overrides the Studio answer
      var target = g(c.postTo);
      var where = target && !/^one\b/i.test(target) ? target : g(c.studio);
      out.push({ studio: where, name: g(c.name), start: start, end: end, detail: detail, min: t ? t.min : -1 });
    }
    return out;
  }

  function forThisStudio(all) {
    var key = norm(studio.name), today = todayISO();
    return all
      .filter(function (e) {
        // "All studios" shows everywhere; a list ("Belmar, Parker") shows at each one listed
        return String(e.studio).split(/[,;\n]+/).some(function (part) {
          var s = norm(part);
          if (/^\s*all\b/i.test(part)) return true;                         // All studios
          if (/^\s*(az|arizona)\b/i.test(part)) return TZ === "America/Phoenix"; // AZ only
          if (/^\s*(co|colorado)\b/i.test(part)) return TZ === "America/Denver";  // CO only
          return s === key || s === norm(slug);
        });
      })
      .filter(function (e) { return e.end >= today; })   // drops off the day after it ends
      .sort(function (a, b) {
        if (a.start !== b.start) return a.start < b.start ? -1 : 1;
        if ((a.min || -1) !== (b.min || -1)) return (a.min || -1) - (b.min || -1);
        return a.name.localeCompare(b.name);
      })
      .slice(0, CFG.maxEvents || 5);
  }

  // ---------- render ----------
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function ticket(name, detail, mon, day) {
    var t = el("div", "ticket"), b = el("div", "body"), s = el("div", "stub");
    b.appendChild(el("div", "name", name));
    if (detail) b.appendChild(el("div", "detail", detail));
    s.appendChild(el("div", "mon", mon));
    s.appendChild(el("div", "day" + (String(day).length > 2 ? " range" : ""), day));
    t.appendChild(b); t.appendChild(s);
    return t;
  }
  function stubFor(e) {
    var sm = +e.start.slice(5, 7) - 1, sd = +e.start.slice(8), em = +e.end.slice(5, 7) - 1, ed = +e.end.slice(8);
    if (e.start === e.end) return [MONTHS[sm], String(sd)];
    if (sm === em) return [MONTHS[sm], sd + "–" + ed];
    return [MONTHS[sm] + "–" + MONTHS[em], sd + "–" + ed];
  }
  // Background photos rotate every 30 seconds with a soft crossfade.
  // The choice is based on the clock, so even if OptiSigns reloads the page
  // each time it comes up in the playlist, members still see a new photo.
  var BGS = ["bg-1.jpg", "bg-2.jpg", "bg-3.jpg", "bg-4.jpg", "bg-5.jpg", "bg-6.jpg"];
  var BG_MS = 30 * 1000, bgShown = -1;
  function rotateBg() {
    var i = Math.floor(Date.now() / BG_MS) % BGS.length;
    if (i === bgShown) return;
    var a = document.getElementById("bgA"), b = document.getElementById("bgB");
    if (!a || !b) return;
    var front = +a.style.opacity === 0 ? b : a, back = front === a ? b : a;
    if (bgShown === -1) { front.src = "./" + BGS[i]; bgShown = i; return; }
    back.onload = function () { back.style.opacity = 1; front.style.opacity = 0; };
    back.src = "./" + BGS[i]; bgShown = i;
    var n = new Image(); n.src = "./" + BGS[(i + 1) % BGS.length]; // preload next
  }
  rotateBg(); setInterval(rotateBg, 1000);

  // Seasonal looks switch on automatically by month (studio time zone).
  // Preview with ?theme=irish, ?theme=july, ?theme=pink or ?theme=holiday
  var THEMES = {
    "03": { cls: "irish",
            badge: '<svg viewBox="0 0 60 64" aria-hidden="true" style="width:50px;height:54px"><g fill="#1E9E4F"><circle cx="30" cy="14" r="11"/><circle cx="16" cy="30" r="11"/><circle cx="44" cy="30" r="11"/><circle cx="30" cy="27" r="9"/></g><path d="M30 34c2 10 6 18 14 26" stroke="#1E9E4F" stroke-width="5" fill="none" stroke-linecap="round"/></svg><span>Feeling lucky<br>this March</span>' },
    "07": { cls: "july",
            badge: '<svg viewBox="0 0 60 58" aria-hidden="true" style="width:52px;height:50px"><polygon points="30,2 37,21 58,22 41,35 47,56 30,44 13,56 19,35 2,22 23,21" fill="#D6001C" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg><span>Happy<br>Independence Day</span>' },
    "10": { cls: "pink",
            badge: '<svg viewBox="0 0 44 62" aria-hidden="true"><path d="M22 4c-7 0-11 5-11 11 0 5 3 10 7 15L4 56l7 3 11-20 11 20 7-3-14-26c4-5 7-10 7-15 0-6-4-11-11-11zm0 7c3 0 5 2 5 4 0 3-2 6-5 10-3-4-5-7-5-10 0-2 2-4 5-4z" fill="#E8458B"/></svg><span>Breast Cancer<br>Awareness Month</span>' },
    "12": { cls: "holiday",
            badge: '<svg viewBox="0 0 60 60" aria-hidden="true" style="width:52px;height:52px"><g stroke="#DCE9F8" stroke-width="4" stroke-linecap="round" fill="none"><path d="M30 4v52M7.5 17l45 26M7.5 43l45-26"/><path d="M23 9l7 6 7-6M23 51l7-6 7 6M6 26l9-3-2-9M54 34l-9 3 2 9M6 34l9 3-2 9M54 26l-9-3 2-9"/></g></svg><span>Happy Holidays<br>from our F45 family</span>' }
  };
  function applyTheme() {
    var q = (location.search.match(/[?&]theme=([a-z]+)/) || [])[1], key = todayISO().slice(5, 7), t = null;
    for (var k in THEMES) if (THEMES[k].cls === q) t = THEMES[k];
    if (!t && !q) t = THEMES[key] || null;
    var stage = document.getElementById("stage"), aware = document.getElementById("aware");
    for (var k2 in THEMES) stage.classList.remove(THEMES[k2].cls);
    if (t) { stage.classList.add(t.cls); if (aware) aware.innerHTML = t.badge; }
  }
  var eventCount = 0, haveData = false;
  function render(events, real) {
    if (real) haveData = true;
    eventCount = events.length;
    if (typeof applyPromo === "function") applyPromo();
    var now = new Date();
    document.getElementById("month").textContent =
      new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "long" }).format(now);
    document.getElementById("studio").textContent = "F45 " + studio.name;
    applyTheme();
    var list = document.getElementById("list");
    list.innerHTML = "";
    if (!events.length) {
      var m = MONTHS[+todayISO().slice(5, 7) - 1];
      var t = ticket("New events coming soon", "Stay tuned for what's next", m, "Soon");
      t.className += " empty";
      list.appendChild(t);
      return;
    }
    events.forEach(function (e) {
      var st = stubFor(e);
      list.appendChild(ticket(e.name, e.detail, st[0], st[1]));
    });
  }

  // ---------- data ----------
  var lastAll = null;
  function save(all) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(all)); } catch (e) {} }
  function load() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch (e) { return null; } }

  function demoEvents() {
    function add(days) { var d = new Date(Date.now() + days * 864e5); return iso(d.getFullYear(), d.getMonth(), d.getDate()); }
    var n = studio.name;
    return [
      { studio: n, name: "Ended yesterday (hidden)", start: add(-1), end: add(-1), detail: "Should not appear" },
      { studio: n, name: "Deka Mile", start: add(4), end: add(4), detail: "7:00 AM · Sign up at the front desk" },
      { studio: n, name: "Bring a Friend Week", start: add(1), end: add(7), detail: "Every class · Friends train free" },
      { studio: n, name: "Booty Building Clinic", start: add(10), end: add(10), detail: "9:30 AM · 45 min · All levels" },
      { studio: n, name: "Halloween Costume Workout", start: add(14), end: add(14), detail: "Costumes encouraged · Prizes" },
      { studio: n, name: "Community Run Club", start: add(18), end: add(18), detail: "6:00 AM · Meet in the lot" },
      { studio: n, name: "Sixth event (over the limit)", start: add(25), end: add(25), detail: "Should not appear" }
    ];
  }

  function refresh() {
    if (demo) { render(forThisStudio(demoEvents()), true); notice("Demo mode – sample events, not your sheet."); return; }
    var url = CFG.eventsCsvUrl;
    fetch(url + (url.indexOf("?") > -1 ? "&" : "?") + "cb=" + Date.now(), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("Sheet returned " + r.status); return r.text(); })
      .then(function (text) {
        lastAll = toEvents(parseCSV(text));
        save(lastAll);
        render(forThisStudio(lastAll), true);
        if (debug) notice("Loaded " + lastAll.length + " rows at " + new Date().toLocaleTimeString());
      })
      .catch(function (err) {
        // Keep showing the last good list rather than going blank
        if (lastAll) render(forThisStudio(lastAll), true);
        if (debug) notice("Could not load the sheet: " + err.message);
      });
  }

  // ---------- promo takeover ----------
  // When promos.json lists a promo that is live today for this studio, a full-screen
  // slide covers the events board. Once the end date passes, the cover lifts on its own
  // and the board shows again. Preview a date with &promodate=2026-11-18
  function promoApplies(p) {
    var list = p.studios && p.studios.length ? p.studios : ["all"];
    return list.some(function (s) {
      s = String(s).toLowerCase().trim();
      if (s === "all") return true;
      if (s === "az") return TZ === "America/Phoenix";
      if (s === "co") return TZ === "America/Denver";
      return s === slug;
    });
  }
  // Optional "rotation" in promos.json, e.g. {"slotSeconds":20,"eventsEvery":4}, brings the
  // events board back one slot in every four (3 promo, 1 events). It runs off the clock, so it
  // works whether or not OptiSigns reloads the page each time the slide comes up.
  // Leave "rotation" out and the promo covers the board the whole time it is live.
  var promoShown = "", promoLive = false, promoReady = false, promoRot = null;
  // In every group of N slots exactly one shows events, but which one is shuffled group by group.
  // That keeps the 3-to-1 balance without locking onto the playlist's loop length (a fixed
  // position would hit the same spot every time when the loop is a multiple of the cycle).
  function mix(n) {
    n = (n ^ 61) ^ (n >>> 16); n = (n + (n << 3)) | 0; n = n ^ (n >>> 4);
    n = Math.imul(n, 0x27d4eb2d); n = n ^ (n >>> 15); return n >>> 0;
  }
  function promoTurn() {
    if (!promoRot || !(promoRot.eventsEvery > 1)) return true;
    var n = promoRot.eventsEvery;
    var slot = Math.floor(Date.now() / ((promoRot.slotSeconds || 20) * 1000));
    return slot % n !== mix(Math.floor(slot / n)) % n;
  }
  // No upcoming events for this studio? The board steps aside instead of showing "coming soon":
  //   1st choice: the live promo, full time (no events turns)
  //   2nd choice: the studio's Welcome slide ("welcome" in promos.json)
  // Preview with &noevents (pretends the sheet is empty).
  var welcomeShown = "", welcomeReady = false;
  function applyPromo() {
    var empty = haveData && (eventCount === 0 || params.has("noevents"));
    var promoOn = promoLive && promoReady && (empty || promoTurn());
    var welcomeOn = !promoOn && empty && welcomeReady;
    document.getElementById("promo").className = promoOn ? "on" : "";
    document.getElementById("welcome").className = welcomeOn ? "on" : "";
  }
  function checkPromo() {
    var day = params.get("promodate") || todayISO();
    fetch("./promos.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("promos " + r.status); return r.json(); })
      .then(function (cfg) {
        var live = (cfg.promos || [])
          .filter(function (p) { return p.start <= day && day <= p.end && promoApplies(p); })
          .sort(function (a, b) { return a.start < b.start ? 1 : -1; })[0];
        promoRot = cfg.rotation || null;
        var w = (cfg.welcome || {})[slug] || "";
        if (w !== welcomeShown) {
          var wimg = document.getElementById("welcomeImg");
          welcomeShown = w; welcomeReady = false;
          if (w) { wimg.onload = function () { welcomeReady = true; applyPromo(); }; wimg.src = /^https?:/.test(w) ? w : "./" + w; }
        }
        promoLive = !!live;
        if (live && promoShown !== live.image) {
          var img = document.getElementById("promoImg");
          promoReady = false; promoShown = live.image;
          img.onload = function () { promoReady = true; applyPromo(); };
          img.src = "./" + live.image;
        } else if (!live) { promoShown = ""; promoReady = false; }
        applyPromo();
      })
      .catch(function () { /* if promos.json can't be read, leave the screen as it is */ });
  }
  setInterval(applyPromo, 1000);

  // ---------- start ----------
  if (!studio) {
    var keys = Object.keys(CFG.studios || {});
    document.getElementById("list").innerHTML = "";
    notice('Add ?studio= to the link. Options: ' + keys.join(", "));
    return;
  }
  if (!demo && !CFG.eventsCsvUrl) {
    notice("No sheet connected yet. Paste the CSV link into js/config.js, or add &demo to the link to preview.");
  }
  checkPromo(); setInterval(checkPromo, 5 * 60000);
  lastAll = load();
  if (lastAll) render(forThisStudio(lastAll), true); else render([]);
  if (demo || CFG.eventsCsvUrl) refresh();
  setInterval(function () { if (demo || CFG.eventsCsvUrl) refresh(); }, (CFG.refreshMinutes || 5) * 60000);
  // Re-check the date every 10 minutes so past events drop off right after midnight even if the sheet is unreachable
  setInterval(function () { if (lastAll && !demo) render(forThisStudio(lastAll), true); }, 10 * 60000);
  // Check for site updates every 10 minutes. When version.txt changes,
  // reload with a fresh URL so the TV can't keep serving a cached copy.
  var loadedVersion = null;
  function checkVersion() {
    fetch("./version.txt?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) { return r.ok ? r.text() : null; })
      .then(function (v) {
        if (!v) return; v = v.trim();
        if (loadedVersion === null) { loadedVersion = v; return; }
        if (v !== loadedVersion) {
          var u = new URL(location.href); u.searchParams.set("v", v); location.replace(u.toString());
        }
      }).catch(function () {});
  }
  checkVersion(); setInterval(checkVersion, 10 * 60000);
  // Safety net: fresh reload every 6 hours regardless
  setTimeout(function () { var u = new URL(location.href); u.searchParams.set("v", Date.now()); location.replace(u.toString()); }, 6 * 3600000);
})();
