/* v6.3 feature round - the dashboard side. One additive file:
   - global helpers (undo toasts, CSV downloads, Ctrl+K palette, keyboard shortcuts, unread
     favicon badge, away banner, keep-alive nudge, relative-time titles, danger confirms)
   - the Toolkit page: reporting (funnel, heatmap, cohorts, campaign compare, response times,
     opener ranking, sources, warm-up streaks), automation (goals, saved replies, keyword alerts,
     away mode, 24h queue preview) and maintenance (hygiene, exports, weekly digest, notification
     history, lost reasons, print report).
   No existing page is redesigned: existing views keep their layout, this file only adds controls
   and one new page. Loads after app.js and registers the same lazy way the other view files do. */
(() => {
"use strict";
const reg = () => {
  const M = window.MS;
  if (!M || !M.VIEWS || !M.S) return setTimeout(reg, 60);
  const { h, ico, api, fmt, money, pct, ago, stamp, badge, empty, toast, meter, sparkline, S, guard, copyText, debounced } = M;
  const $ = (s, r = document) => (r || document).querySelector(s);
  const feat = M.feat = {};

  /* ---------------------------------------------------------------- 2: undo toast */
  feat.undoToast = (msg, undoFn, label = "Undo") => {
    const t = h("div", { class: "toast undo", role: "status" }, h("span", { text: msg }));
    const btn = h("button", { class: "undo-btn", type: "button", text: label });
    btn.onclick = async () => { t.remove(); try { await undoFn(); } catch (e) { toast(e.message, "err"); } };
    t.append(btn); $("#toasts").append(t); setTimeout(() => t.remove(), 8000);
  };

  /* ---------------------------------------------------------------- 3: CSV downloads */
  const dl = (name, text) => { const url = URL.createObjectURL(new Blob([text], { type: "text/csv" })); const a = h("a", { href: url, download: name }); a.click(); URL.revokeObjectURL(url); };
  feat.dl = dl;
  feat.csv = (name, head, rows) => dl(name, head.join(",") + "\n" + rows.map((r) => r.map((v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`).join(",")).join("\n"));
  const xlsxDate = (ms) => (ms ? new Date(ms).toLocaleString() : "");
  const EXPORTS = [
    ["leads", "Leads (all campaigns)", ["id", "campaign", "username", "name", "stage", "pipeline", "score", "tags", "niche", "source", "importBatch", "followers", "email", "location", "opportunityValue", "lostReason", "sourceNote", "lastActivityAt", "lastReplyAt", "bookedAt", "foundAt"]],
    ["leads-client", "Leads (this campaign)", null],
    ["appointments", "Appointments", ["id", "campaign", "username", "title", "scheduledAt", "status", "type", "value", "outcome", "notes"]],
    ["opportunities", "Opportunities", ["id", "campaign", "username", "value", "status", "wonReason", "lostReason", "createdAt", "wonAt", "lostAt"]],
    ["accounts", "Senders", ["id", "label", "igUsername", "clientId", "state", "igAge", "warmDone", "warmHolds", "warmMissed", "capOverride", "lastSeenAt", "businessLinked", "igUserId"]],
    ["notifications", "Notifications", ["id", "at", "kind", "priority", "title", "body", "read"]],
    ["dnc", "Do-not-contact list", ["username", "reason", "source", "at", "by"]],
    ["voice", "Voice clips", ["id", "campaign", "name", "step", "bytes", "durationMs", "createdAt"]]
  ];
  const runExport = async (entity) => {
    const key = entity === "leads-client" ? "leads" : entity;
    const qs = entity === "leads-client" && S.clientId ? `?clientId=${S.clientId}` : "";
    const r = await api("GET", `/api/export/${key}${qs}`);
    const conf = EXPORTS.find((e) => e[0] === entity) || EXPORTS.find((e) => e[0] === key);
    const head = conf[2] || Object.keys(r.rows[0] || { empty: "" });
    const rows = r.rows.map((row) => head.map((k) => (typeof row[k] === "number" && /At$/.test(k) ? xlsxDate(row[k]) : row[k])));
    if (!r.rows.length) return toast("Nothing to export yet.", "");
    feat.csv(`${key}-${new Date().toISOString().slice(0, 10)}.csv`, head, rows);
    toast(`${fmt(r.rows.length)} row${r.rows.length === 1 ? "" : "s"} exported.`, "good");
  };
  feat.runExport = runExport;

  /* ---------------------------------------------------------------- 34: relative time with exact on hover */
  feat.relTime = (ms) => h("time", { title: ms ? stamp(ms) : undefined, text: ago(ms) });
  setInterval(() => { for (const t of document.querySelectorAll("time[datetime]")) t.title = stamp(new Date(t.getAttribute("datetime")).getTime()); }, 5000);

  /* ---------------------------------------------------------------- 22: unread badge on the tab title + favicon */
  let lastUnread = -1;
  const favIcon = (n) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#19191d"/><text x="16" y="21.5" font-family="Arial" font-size="13" font-weight="700" fill="#ffffff" text-anchor="middle">MS</text>${n ? `<circle cx="25" cy="7" r="7" fill="#ef4444"/><text x="25" y="10" font-family="Arial" font-size="9" font-weight="700" fill="#fff" text-anchor="middle">${n > 9 ? "9" : n}</text>` : ""}</svg>`;
    let link = document.querySelector("link[rel='icon']");
    if (!link) { link = h("link", { rel: "icon" }); document.head.append(link); }
    link.href = "data:image/svg+xml," + encodeURIComponent(svg);
  };
  setInterval(() => {
    const n = (M.S && M.S.counts && M.S.counts.unread) || 0;
    if (n === lastUnread) return;
    lastUnread = n;
    favIcon(n);
    const base = document.title.replace(/^\(\d+\)\s*/, "").replace(/^Maison One$/, "");
    document.title = n ? `(${n}) ${base || "Maison One"}` : (base || "Maison One");
  }, 8000);

  /* ---------------------------------------------------------------- 24: away banner */
  let awayEl = null;
  const drawAway = (r) => {
    if (r && r.away && r.until) {
      if (!awayEl) { awayEl = h("div", { class: "away-banner", role: "status" }); document.body.append(awayEl); }
      awayEl.replaceChildren(h("span", { text: `Away until ${new Date(r.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} - follow-ups are holding.` }),
        h("button", { type: "button", text: "End now", onclick: guard(null, async () => { await api("PUT", "/api/away", { away: false }); drawAway({ away: false }); }) }));
    } else if (awayEl) { awayEl.remove(); awayEl = null; }
  };
  const authed = () => { const el = document.getElementById("app"); return !!el && !el.hidden; };
  feat.refreshAway = () => { if (!authed()) return; api("GET", "/api/away").then(drawAway).catch(() => {}); };
  feat.refreshAway(); setInterval(() => feat.refreshAway(), 60000);

  /* ---------------------------------------------------------------- 39: keep-alive + signed-out nudge */
  let sessEl = null;
  setInterval(async () => {
    if (!$("#app") || $("#app").hidden) return;
    try { const s = await api("GET", "/api/session"); if (!s.authed) throw new Error("out"); if (sessEl) { sessEl.remove(); sessEl = null; } }
    catch { if (!sessEl) { sessEl = h("div", { class: "sess-banner", text: "You were signed out. Click anywhere and sign in to keep working." }); document.body.append(sessEl); } }
  }, 10 * 60 * 1000);

  /* ---------------------------------------------------------------- 9/28/29: keyboard shortcuts, palette, quick-jump */
  const SHORTCUTS = [
    ["?", "This shortcut sheet"], ["Ctrl+K", "Command palette (search + jump + actions)"],
    ["g then o / l / c / s / a / t / i / w / v", "Go to Home / Leads / Campaigns / Senders / Analytics / Toolkit / Inbox / Workspace / Voice"],
    [">", "Jump to the search box"], ["Escape", "Close drawers, popups and sheets"]
  ];
  const kbdSheet = () => {
    let el = $("#kbdSheet");
    if (el) { el.hidden = false; return; }
    el = h("div", { class: "kbd-sheet", id: "kbdSheet", onclick: (e) => { if (e.target === el) el.hidden = true; } },
      h("div", { class: "kbd-card", role: "dialog", "aria-label": "Keyboard shortcuts" },
        h("h3", { text: "Keyboard shortcuts" }),
        SHORTCUTS.map(([k, d]) => h("div", { class: "kbd-row" }, h("kbd", { text: k }), h("span", { text: d })))));
    document.body.append(el);
  };
  feat.kbdSheet = kbdSheet;
  let gTimer = null;
  document.addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (e.key === "Escape") { const k = $("#kbdSheet"), c = $("#cmdk"); if (k && !k.hidden) k.hidden = true; if (c && !c.hidden) c.hidden = true; return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "?") { e.preventDefault(); kbdSheet(); return; }
    if (e.key === ">") { e.preventDefault(); $("#globalSearch")?.focus(); return; }
    if (e.key.toLowerCase() === "g" && !gTimer) { gTimer = setTimeout(() => { gTimer = null; }, 900); return; }
    if (gTimer) {
      const map = { o: "overview", l: "leads", c: "campaigns", s: "senders", a: "analytics", t: "toolkit", i: "inbox", w: "workspace", v: "voice" };
      const dest = map[e.key.toLowerCase()];
      gTimer = null;
      if (dest) { e.preventDefault(); location.hash = "#/" + dest; }
    }
  });
  /* Ctrl+K palette: pages + quick actions + the same global search the top bar uses */
  let cmdkEl = null, cmdkInput = null, cmdkList = null;
  const ACTIONS = [
    { kind: "Action", title: "Away mode: on for 1 hour", run: async () => { await api("PUT", "/api/away", { away: true, hours: 1 }); feat.refreshAway(); toast("Away for 1 hour: follow-ups hold.", "good"); } },
    { kind: "Action", title: "Away mode: off", run: async () => { await api("PUT", "/api/away", { away: false }); feat.refreshAway(); toast("Away mode off.", "good"); } },
    { kind: "Action", title: "Export leads CSV (all campaigns)", run: () => runExport("leads") },
    { kind: "Action", title: "Export leads CSV (this campaign)", run: () => runExport("leads-client") },
    { kind: "Action", title: "Weekly digest (opens a printable page)", run: () => feat.weeklyDigest() },
    { kind: "Action", title: "Client view on/off (hides internal panels)", run: () => feat.toggleClientView() },
    { kind: "Action", title: "Keyboard shortcuts", run: () => kbdSheet() }
  ];
  const openCmdk = () => {
    if (!cmdkEl) {
      cmdkEl = h("div", { class: "cmdk", id: "cmdk", onclick: (e) => { if (e.target === cmdkEl) cmdkEl.hidden = true; } },
        h("div", { class: "cmdk-card", role: "dialog", "aria-label": "Command palette" },
          cmdkInput = h("input", { class: "cmdk-input", placeholder: "Search leads, jump to a page, run an action…", "aria-label": "Command palette input" }),
          cmdkList = h("div", { role: "listbox", "aria-label": "Results" })));
      document.body.append(cmdkEl);
      cmdkInput.addEventListener("input", () => fillCmdk(cmdkInput.value));
      cmdkInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { const first = cmdkList.querySelector(".cmdk-item"); if (first) first.click(); } });
    }
    cmdkEl.hidden = false; cmdkInput.value = ""; fillCmdk(""); setTimeout(() => cmdkInput.focus(), 30);
  };
  feat.openCmdk = openCmdk;
  const fillCmdk = async (q) => {
    const term = q.trim().toLowerCase();
    const pages = [...document.querySelectorAll("#nav a")].map((a) => ({ kind: "Page", title: a.textContent.trim(), run: () => { location.hash = a.getAttribute("href"); } }))
      .filter((p) => !term || p.title.toLowerCase().includes(term));
    const actions = ACTIONS.filter((a) => !term || a.title.toLowerCase().includes(term));
    let found = [];
    if (term.length >= 2) {
      try { const r = await api("GET", "/api/search?q=" + encodeURIComponent(term));
        found = (r.results || []).map((x) => ({ kind: x.type || "Lead", title: x.title, sub: x.sub, run: () => { if (x.leadId) M.openLeadId = x.leadId; location.hash = x.to; } })); } catch { /* keep page results */ }
    }
    const items = [...pages.slice(0, 8), ...actions.slice(0, 6), ...found.slice(0, 8)];
    cmdkList.replaceChildren(...(items.length ? items.map((it) => h("button", { class: "cmdk-item", type: "button", role: "option", onclick: () => { cmdkEl.hidden = true; it.run(); } },
      h("span", { class: "kind", text: it.kind }), h("span", { class: "grow" }, h("b", { text: it.title }), it.sub ? h("span", { class: "muted small", text: " - " + it.sub }) : null))) : [h("p", { class: "muted small", style: "padding:.5rem", text: "Nothing matches." })]));
  };
  document.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openCmdk(); } });

  /* ---------------------------------------------------------------- 37: confirm before anything destructive */
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("button.btn.danger, button[class*='danger']");
    if (!btn || btn.dataset.confirmed === "1") return;
    e.preventDefault(); e.stopPropagation();
    if (confirm("This removes or stops something and cannot be undone by the page. Continue?")) { btn.dataset.confirmed = "1"; setTimeout(() => { delete btn.dataset.confirmed; }, 1500); btn.click(); }
  }, true);

  /* ---------------------------------------------------------------- 49: client view + 30: density */
  const prefs = () => { try { return JSON.parse(localStorage.getItem("me_prefs") || "{}"); } catch { return {}; } };
  feat.toggleClientView = () => {
    const p = prefs(), on = p.clientView !== "on";
    p.clientView = on ? "on" : "off";
    try { localStorage.setItem("me_prefs", JSON.stringify(p)); } catch { /* private mode */ }
    document.documentElement.dataset.clientview = on ? "on" : "off";
    toast(on ? "Client view ON: internal alerts and cost panels are hidden." : "Client view OFF: everything visible.", "good");
  };
  feat.applyClientView = () => { document.documentElement.dataset.clientview = prefs().clientView === "on" ? "on" : "off"; };
  feat.applyDensity = () => { document.documentElement.dataset.density = prefs().density || "m"; };
  feat.applyClientView(); feat.applyDensity();
  const denSel = document.getElementById("density");
  if (denSel) { denSel.value = prefs().density || "m"; denSel.addEventListener("change", () => { const p = prefs(); p.density = denSel.value; try { localStorage.setItem("me_prefs", JSON.stringify(p)); } catch { /* private mode */ } feat.applyDensity(); }); }

  /* ---------------------------------------------------------------- 15/21/26: inbox row helpers */
  const hourIn = (tz) => { try { return Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: tz }).format(new Date())); } catch { return null; } };
  feat.outOfWindow = (l) => {
    const c = S.clients.find((x) => String(x.id) === String(l.clientId));
    if (!l.tzGuess || !c) return null;
    const hr = hourIn(l.tzGuess);
    if (hr == null) return null;
    return hr < (c.sendStart ?? 9) || hr >= (c.sendEnd ?? 20) ? `quiet hours for @${l.username} (${l.tzGuess.split("/")[1] || l.tzGuess})` : null;
  };
  feat.slaChip = (l) => {
    if (!l.lastReplyAt || ["booked", "customer", "do_not_contact", "cold"].includes(l.stage)) return null;
    const c = S.clients.find((x) => String(x.id) === String(l.clientId)), limit = (c?.slaMinutes ?? 60) * 60000;
    const mins = Math.round((Date.now() - l.lastReplyAt) / 60000);
    const cls = Date.now() - l.lastReplyAt > limit * 2 ? "late" : Date.now() - l.lastReplyAt > limit ? "soon" : "ok";
    return h("span", { class: "sla-chip " + cls, title: `Their last reply came ${ago(l.lastReplyAt)}. The campaign promises an answer within ${Math.round(limit / 60000)} min.`, text: `waiting ${mins >= 60 ? Math.floor(mins / 60) + "h" : mins + "m"}` });
  };
  const sentiCls = (s) => (/pos|interest|book|good/i.test(s) ? "pos" : /neg|not_|stop|angry|cancel/i.test(s) ? "neg" : "neu");
  feat.sentiDot = (s) => (s ? h("span", { class: "senti-dot " + sentiCls(s), title: "Sentiment: " + s }) : null);

  /* ---------------------------------------------------------------- 44/10: weekly digest + print report */
  feat.weeklyDigest = async () => {
    const r = await api("GET", "/api/digest/weekly");
    const url = URL.createObjectURL(new Blob([r.html], { type: "text/html" }));
    window.open(url, "_blank", "noopener");
    toast(r.file ? `Weekly digest saved on the server as data/reports/${r.file}.` : "Weekly digest ready in a new tab.", "good");
  };
  feat.printReport = async () => {
    const r = await api("GET", `/api/growth-report?${M.q()}`);
    let sheet = $("#printSheet");
    if (!sheet) { sheet = h("div", { id: "printSheet" }); document.body.append(sheet); }
    const rows = r.report ? String(r.report).split("\n").filter((x) => x.trim()) : [];
    sheet.replaceChildren(h("h1", { text: "Maison One report" }), h("p", { text: new Date().toLocaleString() }),
      h("table", null, h("tbody", null, rows.map((line) => h("tr", null, h("td", { text: line }))))));
    document.body.classList.add("print-report");
    window.print();
    setTimeout(() => { document.body.classList.remove("print-report"); }, 800);
  };

  /* ---------------------------------------------------------------- 23: saved replies for typing helpers */
  feat.savedReplies = async () => { try { return (await api("GET", "/api/saved-replies")).replies; } catch { return []; } };

  /* ================================================================ THE TOOLKIT PAGE ================================================================ */
  const TABS = [["report", "Reporting"], ["automation", "Automation"], ["maintenance", "Maintenance"]];
  async function viewToolkit(rootEl) {
    const box = h("div"); rootEl.append(box);
    let tab = location.hash.includes("tab=") ? location.hash.split("tab=")[1].split("&")[0] : "report";
    const skels = () => h("div", { class: "skel-stack" }, [80, 60, 40, 80, 60].map((w) => h("div", { class: "skel w" + w })));
    const card = (title, body, sub) => h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: title }), sub ? h("span", { class: "muted small", text: sub }) : null), body);
    const kpiRow = (items) => h("div", { class: "grid kpis" }, items.map(([label, v, sub]) => M.kpi(label, v, sub)));

    /* ---------------- REPORTING ---------------- */
    const drawFunnel = (f) => card("Lead funnel", f.steps.every((s) => !s.n) ? empty("No leads in range", "Widen the time range in the top bar.")
      : h("div", { class: "funnel-conv" }, f.steps.map((s, i) => h("div", { class: "fc-row" },
        h("span", { text: s.label }), meter(s.n, Math.max(...f.steps.map((x) => x.n)) || 1, i > 3 ? "" : "info"),
        h("span", { class: "fc-num" }, fmt(s.n) + (i && s.conv != null ? ` (${s.conv}% of ${f.steps[i - 1].label.toLowerCase()})` : "")))), `last ${f.days} days`));
    const drawHeat = (hm) => {
      const max = Math.max(1, ...hm.cells.flat());
      const shade = (v) => v === 0 ? "" : v / max > 0.66 ? "l4" : v / max > 0.4 ? "l3" : v / max > 0.15 ? "l2" : "l1";
      const dnames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      return card("When replies arrive", h("div", null,
        h("div", { class: "heatmap" }, h("span", null), ...Array.from({ length: 24 }, (_, hr) => h("span", { class: "hm-lab", style: "text-align:center", text: hr % 3 === 0 ? String(hr) : "" })),
          hm.cells.map((row, d) => [h("span", { class: "hm-lab", text: dnames[d] }), ...row.map((v, hr) => h("span", { class: "hm-cell " + shade(v), title: `${dnames[d]} ${hr}:00 - ${fmt(v)} repl${v === 1 ? "y" : "ies"}` }))])),
        hm.best ? h("p", { class: "muted small", style: "margin-top:.6rem", text: `Best hour in the last ${hm.days} days: ${dnames[hm.best.dow]} around ${hm.best.hour}:00 (${fmt(hm.best.n)} replies).` }) : null), `${fmt(hm.total)} replies, server-local time`);
    };
    /* v6.3 helper: build a table from arrays of cells - keeps the row builders readable */
    const tbl = (heads, rows) => h("div", { class: "table-wrap" }, h("table", null,
      h("thead", null, h("tr", null, heads.map((t, i) => h("th", { class: i ? "r" : "", text: t })))),
      h("tbody", null, rows.map((cells) => h("tr", null, cells.map((c, i) => h("td", { class: i ? "r num" : "", text: c })))))));
    const drawCohorts = (c) => card("Import cohorts", c.cohorts.length
      ? tbl(["Batch", "When", "Leads", "Approved", "Contacted", "Replied", "Booked", "Reply rate"], c.cohorts.map((x) => [x.batch, stamp(x.at), fmt(x.total), fmt(x.approved), fmt(x.contacted), fmt(x.replied), fmt(x.booked), x.contacted ? pct(x.replied, x.contacted) + "%" : "-"]))
      : empty("No imports yet", "Batch rows appear here after your first import."), "one row per import batch");
    const drawCompare = (cmp) => card("Campaign comparison", cmp.campaigns.length
      ? tbl(["Campaign", "Leads", "Sent", "Replies", "Reply rate", "Booked", "Won $", "AI cost", "Cost / booked", "Monthly $"], cmp.campaigns.map((c) => [c.name, fmt(c.leads), fmt(c.sent), fmt(c.replies), c.replyRate != null ? c.replyRate + "%" : "-", fmt(c.booked), money(c.wonRevenue), "$" + c.aiCost.toFixed(2), c.costPerBooked != null ? "$" + c.costPerBooked.toFixed(2) : "-", money(c.monthlyCost)]))
      : empty("No campaigns yet", "Create a campaign first."), `last ${cmp.days} days, whole workspace`);
    const drawResp = (r) => card("Response times", kpiRow([["Answered threads", r.answered, `in the last ${r.days} days`],
      ["Median wait", r.medianMin == null ? "-" : r.medianMin + " min", "half answered faster than this"],
      ["Slowest 10%", r.p90Min == null ? "-" : r.p90Min + " min", "nine in ten answered faster"],
      ["Average", r.avgMin == null ? "-" : r.avgMin + " min", "reply to answer"]]), "how long a lead waits for our answer");
    const drawOpeners = (o) => card("Opener ranking", o.openers.length
      ? tbl(["First message", "Sent", "Replies", "Reply rate"], o.openers.map((x) => [x.opener, fmt(x.sent), fmt(x.replied), x.rate + "%"]))
      : empty("Not enough data yet", "Once an opener text has been sent 3+ times it is ranked here."), "best first messages by reply rate");
    const drawSources = (s) => card("Where leads come from", s.sources.length ? h("div", { class: "stack" }, s.sources.map((x) => h("div", null,
      h("div", { class: "row between small" }, h("b", { text: x.source === "meta_ad_library" ? "Meta Ad Library" : x.source === "ig_organic" ? "Instagram imports" : x.source || "Other" }), h("span", { class: "muted", text: `${fmt(x.total)} leads` })),
      meter(x.replied, Math.max(...s.sources.map((y) => y.total)) || 1, "info"),
      h("div", { class: "row between small muted" },
        h("span", { text: `${fmt(x.contacted)} contacted` }),
        h("span", { text: `${fmt(x.replied)} replied (${pct(x.replied, x.total)}%)` }),
        h("span", { text: `${fmt(x.booked)} booked` })))))
      : empty("No leads yet", "Source rows appear as leads arrive."), "reply rate by source");
    const drawStreaks = (w) => card("Warm-up streaks", w.accounts.length ? h("div", { class: "stack" }, w.accounts.map((a) => {
      const grid = h("div", { class: "streak-grid", role: "img", "aria-label": `Warm-up days for ${a.label}` });
      const days = new Map(a.days);
      for (let i = 34; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000); const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        grid.append(h("span", { class: "streak-cell" + (days.has(key) ? " on" : ""), title: `${key}: ${days.get(key) || 0} warm-up event${days.get(key) === 1 ? "" : "s"}` })); }
      return h("div", { class: "row between" }, h("span", null, h("b", { text: a.label }), h("span", { class: "muted small", text: `  ${fmt(a.warmDone)} days done - ${a.holds} holds - ${a.missed} missed` })), grid);
    })) : empty("No senders yet", "Add sender accounts and their warm-up calendars appear here."), "last 35 days per sender");

    /* ---------------- AUTOMATION ---------------- */
    const drawGoals = async () => {
      const g = await api("GET", "/api/goals");
      const metricLabels = { replies: "Replies", booked: "Booked calls", leads: "Leads sourced", sent: "Messages sent", revenue: "Revenue won ($)" };
      const addForm = (() => {
        const metric = h("select", { "aria-label": "Goal metric" }, g.metrics.map((m) => h("option", { value: m, text: metricLabels[m] })));
        const target = h("input", { type: "number", min: 1, placeholder: "Target", "aria-label": "Goal target", style: "max-width:110px" });
        const period = h("select", { "aria-label": "Goal period" }, [h("option", { value: "month", text: "Per month" }), h("option", { value: "week", text: "Per week" })]);
        const add = h("button", { class: "btn primary sm", type: "button", text: "Add goal" });
        add.onclick = guard(add, async () => { await api("POST", "/api/goals", { metric: metric.value, target: Number(target.value), period: period.value }); draw(); });
        return h("div", { class: "row" }, metric, target, period, add);
      })();
      const rows = g.goals.length ? g.goals.map((x) => h("div", { class: "goal-row" },
        h("div", { class: "goal-top" }, h("b", { text: `${metricLabels[x.metric] || x.metric} - ${fmt(x.current)} / ${fmt(x.target)} ${x.period === "week" ? "this week" : "this month"}` }),
          h("button", { class: "btn sm ghost", type: "button", text: "Remove", onclick: guard(null, async () => { await api("PATCH", `/api/goals/${x.id}`, { active: false }); draw(); }) })),
        meter(x.current, Math.max(x.target, 1), x.pct >= 100 ? "good" : ""), h("span", { class: "muted small", text: `${x.pct}% there` })))
        : h("p", { class: "muted small", text: "No goals yet. Set one and it also shows on Home." });
      return card("Goal tracker", h("div", null, rows, h("div", { style: "height:10px" }), addForm), "workspace-wide, computed from your real data");
    };
    const drawSaved = async () => {
      const list = await feat.savedReplies();
      const name = h("input", { type: "text", maxlength: 30, placeholder: "Shortcut (optional)", "aria-label": "Snippet shortcut", style: "max-width:160px" });
      const body = h("textarea", { rows: 2, maxlength: 500, placeholder: "The snippet text - insert it anywhere you type a message.", "aria-label": "Snippet text" });
      const add = h("button", { class: "btn primary sm", type: "button", text: "Save snippet" });
      add.onclick = guard(add, async () => { await api("POST", "/api/saved-replies", { shortcut: name.value, body: body.value }); draw(); });
      const rows = list.length ? list.map((r) => h("div", { class: "row between", style: "border-bottom:1px solid var(--border);padding:6px 0" },
        h("span", { class: "grow" }, h("b", { class: "mono", text: r.shortcut || "(no shortcut)" }), h("div", { class: "small muted sr-preview", text: r.body })),
        h("span", { class: "row" }, h("button", { class: "btn sm ghost", type: "button", onclick: () => copyText(r.body, "Snippet copied"), text: "Copy" }),
          h("button", { class: "btn sm danger", type: "button", text: "Delete", onclick: guard(null, async () => { await api("DELETE", `/api/saved-replies/${r.id}`); draw(); }) }))))
        : h("p", { class: "muted small", text: "No snippets yet." });
      return card("Saved replies", h("div", null, rows, h("div", { style: "height:10px" }), h("div", { class: "stack sm" }, name, body, h("div", { class: "row" }, add))), "insertable in the Inbox reply box");
    };
    const drawKeywords = async () => {
      const k = await api("GET", "/api/alert-keywords");
      const word = h("input", { type: "text", maxlength: 60, placeholder: "e.g. refund, scam, pricing", "aria-label": "Alert keyword", style: "max-width:220px" });
      const sev = h("select", { "aria-label": "Severity" }, [h("option", { value: "warn", text: "Warn" }), h("option", { value: "bad", text: "Critical" })]);
      const add = h("button", { class: "btn primary sm", type: "button", text: "Add rule" });
      const cur = k.keywords.map((x) => ({ word: x.word, severity: x.severity, active: x.active }));
      add.onclick = guard(add, async () => { if (!word.value.trim()) return; await api("PUT", "/api/alert-keywords", { keywords: [...cur, { word: word.value.trim(), severity: sev.value }] }); draw(); });
      const rows = k.keywords.length ? k.keywords.map((x) => h("div", { class: "row between", style: "border-bottom:1px solid var(--border);padding:6px 0" },
        h("span", null, badge(x.severity === "bad" ? "Critical" : "Warn", x.severity === "bad" ? "bad" : "warn"), " ", h("b", { text: x.word })),
        h("button", { class: "btn sm ghost", type: "button", text: "Remove", onclick: guard(null, async () => { await api("PUT", "/api/alert-keywords", { keywords: cur.filter((y) => y.word !== x.word) }); draw(); }) })))
        : h("p", { class: "muted small", text: "No keyword rules. When a notification mentions a word here, it is raised to that severity so it reaches every channel." });
      return card("Keyword alerts", h("div", null, rows, h("div", { style: "height:10px" }), h("div", { class: "row" }, word, sev, add)), "watch your notifications for words");
    };
    const drawAway = () => card("Away mode", h("div", null,
      h("p", { class: "muted small", text: "While away, non-urgent follow-ups hold (first messages and replies keep their own rules). It expires by itself." }),
      h("div", { class: "row" }, ...[1, 4, 8, 24].map((hrs) => { const b = h("button", { class: "btn sm", type: "button", text: `${hrs}h` });
        b.onclick = guard(b, async () => { await api("PUT", "/api/away", { away: true, hours: hrs }); feat.refreshAway(); toast(`Away until ${new Date(Date.now() + hrs * 3600000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`, "good"); }); return b; }),
        h("button", { class: "btn sm danger", type: "button", text: "End now", onclick: guard(null, async () => { await api("PUT", "/api/away", { away: false }); feat.refreshAway(); }) }))), "scheduler-level pause for nudges");
    const drawPreview = async () => {
      const p = await api("POST", "/api/scheduler/preview", {});
      const row = (x, why) => h("tr", null, h("td", { class: "nowrap", text: x.when }), h("td", null, h("b", { text: x.type }), x.username ? ` @${x.username}` : ""), h("td", { class: "muted small", text: [x.campaign, x.account].filter(Boolean).join(" - ") }), why ? h("td", { class: "small", text: x.why }) : h("td", { class: "small muted", text: x.text || "" }));
      return card("Next 24 hours (dry run)", h("div", null,
        h("p", { class: "muted small", text: `${fmt(p.counts.pending)} pending sends in range - ${fmt(p.counts.wouldSend)} would go out, ${fmt(p.counts.wouldSkip)} would be skipped by the guards.${p.away ? " Away mode is ON." : ""} Nothing is sent by this preview.` }),
        p.wouldSend.length ? h("div", { class: "table-wrap" }, h("table", null, h("thead", null, h("tr", null, ["When", "What", "Where", "Text"].map((t) => h("th", { text: t })))), h("tbody", null, p.wouldSend.map((x) => row(x, false))))) : h("p", { class: "muted small", text: "Nothing would send right now." }),
        p.wouldSkip.length ? [h("h3", { style: "margin-top:1rem", text: "Would be skipped" }), h("div", { class: "table-wrap" }, h("table", null, h("thead", null, h("tr", null, ["When", "What", "Where", "Why"].map((t) => h("th", { text: t })))), h("tbody", null, p.wouldSkip.map((x) => row(x, true)))))] : null), "read-only, always");
    };

    /* ---------------- MAINTENANCE ---------------- */
    const drawHygiene = async () => {
      const d = await api("GET", "/api/hygiene");
      if (!d.issues.length) return card("Data hygiene", h("div", { class: "banner good" }, ico("check"), "Everything is clean. No orphan leads, no stale tasks, no conflicts."), `checked ${stamp(d.checkedAt)}`);
      return card("Data hygiene", h("div", { class: "stack" }, d.issues.map((x) => h("div", { class: `hygiene-row ${x.count > 20 ? "bad" : x.count > 5 ? "warn" : ""}` },
        h("div", { class: "row between" }, h("b", { text: `${x.title} (${fmt(x.count)})` }),
          x.fix ? h("button", { class: "btn sm primary", type: "button", text: "Fix now", onclick: guard(null, async () => { const r = await api("POST", "/api/hygiene/fix", { kind: x.fix }); toast(`${fmt(r.changed)} fixed.`, "good"); draw(); }) }) : null),
        h("p", { class: "small muted", text: x.detail }),
        x.items.length ? h("p", { class: "small mono muted", text: x.items.slice(0, 8).map((i) => i.username || `#${i.id}`).join(", ") + (x.items.length > 8 ? "…" : "") }) : null))), `checked ${stamp(d.checkedAt)}`);
    };
    const drawExports = () => card("Export center", h("div", { class: "stack" },
      h("p", { class: "muted small", text: "Every download is plain CSV from your own database - generated in your browser, nothing leaves this machine." }),
      h("div", { class: "row", style: "flex-wrap:wrap" }, EXPORTS.map(([key, label]) => { const b = h("button", { class: "btn sm", type: "button", text: label }); b.onclick = guard(b, () => runExport(key)); return b; }))));
    const drawDigest = () => card("Weekly digest", h("div", null,
      h("p", { class: "muted small", text: "One printable HTML page with last week's numbers. It opens in a new tab and is also saved on the server under data/reports/. No email, no external service." }),
      h("div", { class: "row" }, (() => { const b = h("button", { class: "btn primary", type: "button" }, ico("file"), "Build this week's digest"); b.onclick = guard(b, feat.weeklyDigest); return b; })(),
        (() => { const b = h("button", { class: "btn", type: "button" }, ico("file"), "Print report"); b.onclick = guard(b, feat.printReport); return b; }))));
    const drawNotifHistory = async () => {
      const state = { kind: "", q: "", read: "" };
      const wrap = h("div");
      const kindSel = h("select", { "aria-label": "Filter by kind" }, [h("option", { value: "", text: "All kinds" })]);
      const q = h("input", { type: "search", placeholder: "Search titles and bodies…", "aria-label": "Search notifications", style: "max-width:200px" });
      const readSel = h("select", { "aria-label": "Read filter" }, [h("option", { value: "", text: "All" }), h("option", { value: "0", text: "Unread" }), h("option", { value: "1", text: "Read" })]);
      const load = async () => {
        const p = new URLSearchParams(); if (state.kind) p.set("kind", state.kind); if (state.q) p.set("q", state.q); if (state.read) p.set("read", state.read);
        const r = await api("GET", "/api/notifications/history?" + p.toString());
        kindSel.replaceChildren(h("option", { value: "", text: "All kinds" }), ...r.kinds.map((k) => h("option", { value: k.kind, text: `${k.kind} (${k.n})`, selected: state.kind === k.kind ? true : null })));
        wrap.replaceChildren(r.notifications.length ? h("div", { class: "table-wrap" }, h("table", null,
          h("thead", null, h("tr", null, ["When", "Kind", "Title", "Detail", ""].map((t) => h("th", { text: t })))),
          h("tbody", null, r.notifications.map((n) => h("tr", null,
            h("td", { class: "nowrap muted small", text: stamp(n.at) }),
            h("td", null, badge(n.priority === "bad" ? "Critical" : n.priority === "warn" ? "Warn" : n.priority === "good" ? "Good" : "Info", n.priority === "bad" ? "bad" : n.priority === "warn" ? "warn" : n.priority === "good" ? "good" : "")),
            h("td", null, h("b", { text: n.title }), n.read ? null : badge("Unread", "accent")),
            h("td", { class: "small muted", text: n.body || "" }),
            n.leadId ? h("td", null, h("button", { class: "btn sm ghost", type: "button", text: "Open lead", onclick: () => { M.openLeadId = n.leadId; location.hash = "#/leads"; } })) : h("td", null, ""))))))
          : empty("Nothing in this filter", "Notifications appear here as the platform raises them."));
      };
      kindSel.onchange = () => { state.kind = kindSel.value; load(); };
      q.oninput = debounced(() => { state.q = q.value.trim(); load(); }, 400);
      readSel.onchange = () => { state.read = readSel.value; load(); };
      await load();
      return card("Notification history", h("div", null, h("div", { class: "sl-toolbar" }, kindSel, readSel, q), wrap), "the full bell archive, searchable");
    };
    const drawLost = async () => {
      const r = await api("GET", "/api/stats/lost-reasons");
      const tally = (rows, label) => rows.length ? h("div", null, h("h3", { text: label }), h("div", { class: "stack sm" }, rows.map((x) => h("div", null,
        h("div", { class: "row between small" }, h("span", { text: x.reason }), h("b", { class: "num", text: fmt(x.n) })), meter(x.n, rows[0].n, "bad"))))) : null;
      return card("Lost reasons", h("div", null,
        h("p", { class: "muted small", text: "Pick a reason when you move a lead to Lost (in the lead drawer). The tally builds from there. Rejection reasons are counted automatically." }),
        tally(r.lost, "Leads marked Lost"), tally(r.rejected, "Rejections (automatic)"),
        !r.lost.length && !r.rejected.length ? empty("Nothing lost yet", "Reasons appear once you tag lost leads or rejections carry a reason.") : null), "why leads die");
    };

    /* ---------------- the page ---------------- */
    const draw = async () => {
      const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "Toolkit areas" }, TABS.map(([k, label]) =>
        h("button", { role: "tab", type: "button", "aria-selected": String(tab === k), onclick: () => { tab = k; location.hash = `#/toolkit?tab=${k}`; draw(); } }, label)));
      $("#pageTitle").textContent = "Toolkit";
      const body = h("div", { class: "stack", style: "margin-top:1rem" }, skels());
      box.replaceChildren(
        h("div", { class: "page-head" }, h("div", null, h("h2", { text: "Toolkit" }), h("p", { text: "The v6.3 power-ups: reporting, automation helpers and maintenance. Everything reads your own database - no external services." })),
          h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: draw }, ico("refresh"), "Refresh"))),
        tabs, body);
      try {
        if (tab === "report") {
          const [f, hm, c, cmp, rt, op, src, wu] = await Promise.all([
            api("GET", `/api/stats/funnel?${M.q()}`), api("GET", `/api/stats/heatmap?${M.q()}`), api("GET", `/api/stats/cohorts${S.clientId ? "?clientId=" + S.clientId : ""}`),
            api("GET", `/api/stats/compare?${M.q()}`), api("GET", `/api/stats/response-times?${M.q()}`), api("GET", `/api/stats/opener-ranking${S.clientId ? "?clientId=" + S.clientId : ""}`),
            api("GET", `/api/stats/sources${S.clientId ? "?clientId=" + S.clientId : ""}`), api("GET", "/api/stats/warmup-streaks")]);
          body.replaceChildren(drawFunnel(f), drawHeat(hm), drawCohorts(c), drawCompare(cmp), drawResp(rt), drawOpeners(op), drawSources(src), drawStreaks(wu));
        } else if (tab === "automation") {
          body.replaceChildren(await drawGoals(), await drawSaved(), await drawKeywords(), drawAway(), await drawPreview());
        } else {
          body.replaceChildren(await drawHygiene(), drawExports(), drawDigest(), await drawNotifHistory(), await drawLost());
        }
      } catch (e) { body.replaceChildren(empty("This section could not load", e.message, h("button", { class: "btn primary", type: "button", onclick: draw, text: "Try again" }))); }
    };
    await draw();
    const reload = debounced(() => draw().catch(() => {}), 1200);
    return { onEvent(e) { if (["lead", "task", "notification"].includes(e.t)) reload(); }, refresh: draw };
  }
  M.VIEWS.toolkit = viewToolkit;

  /* ---------------------------------------------------------------- nav: add the Toolkit entry (additive) */
  const addNav = () => {
    const ul = $("#nav");
    if (!ul || ul.querySelector("a[href='#/toolkit']")) return;
    const after = [...ul.querySelectorAll("li a")].find((a) => a.getAttribute("href") === "#/settings")?.closest("li");
    const li = h("li", null, h("a", { href: "#/toolkit" }, ico("bolt"), h("span", { text: "Toolkit" })));
    (after ? after.parentNode : ul).insertBefore(li, after ? after.nextSibling : null);
  };
  new MutationObserver(addNav).observe(document.body, { childList: true, subtree: true });
  addNav();
};
reg();
})();
