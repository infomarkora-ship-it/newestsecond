/* v6.3 feature round. One module, all additive: every route here is NEW (no existing route moved,
   renamed or rewritten), the InstantDM code under server/inbound/ is untouched, and the dashboard
   pages keep their layout - the new UI concentrates on the Toolkit page plus small extra controls.

   What lives here:
     - tags, lost reasons and the source note (they used to be per-browser localStorage or nowhere)
     - CSV exports for every table (JSON rows; the dashboard builds the download itself)
     - reporting SQL over tables that already existed: send-time heatmap, funnel, import cohorts,
       campaign comparison, response times, opener ranking, reply SLA, today-vs-average, warm-up streaks
     - goals, saved replies, keyword alert rules, away mode, the 24h queue preview, data hygiene,
       notification history and the weekly HTML digest
   Nothing here requires any external API or key: it is all local SQL over the existing database. */
const path = require("node:path");
const fs = require("node:fs");
const { now, DAY, HOUR, j, lc, str, num, clamp, HttpError } = require("./util");

/* ---------- CSV helpers ---------- */
const csvCell = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
const toCsv = (head, rows) => head.join(",") + "\n" + rows.map((r) => r.map(csvCell).join(",")).join("\n");

const TAG_RE = /^[a-z0-9][a-z0-9 _-]{0,28}$/i;
function cleanTags(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((t) => lc(t).replace(/^#/, "")).filter((t) => TAG_RE.test(t)))].slice(0, 12);
}

function registerFeatures(router, ctx) {
  const { db, leads, bus, growth } = ctx;
  const leadOut = (id) => leads.leadOut(leads.get(id));

  /* ================= tags (in the database now, not per-browser) ================= */
  router.get("/api/tags", ({ query }) => {
    const clientId = num(query.get("clientId")) || null;
    const rows = db.all("SELECT tags FROM leads WHERE tags IS NOT NULL AND tags != '[]'" + (clientId ? " AND client_id = ?" : ""), ...(clientId ? [clientId] : []));
    const counts = new Map();
    for (const r of rows) for (const t of j(r.tags, [])) counts.set(t, (counts.get(t) || 0) + 1);
    return { tags: [...counts.entries()].map(([tag, n]) => ({ tag, n })).sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag)) };
  });
  router.put("/api/leads/:id/tags", ({ params, body }) => {
    const l = leads.must(params.id);
    const tags = cleanTags(body.tags);
    db.run("UPDATE leads SET tags = ?, updated_at = ? WHERE id = ?", JSON.stringify(tags), now(), l.id);
    bus.publish({ t: "lead", id: l.id });
    return { ok: true, tags };
  });
  router.post("/api/leads/bulk-tags", ({ body }) => {
    const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 500).map(Number).filter(Boolean);
    const tag = lc(str(body.tag, 30).replace(/^#/, ""));
    if (!TAG_RE.test(tag)) throw new HttpError(400, "Tags can use letters, numbers, spaces, dashes and underscores (up to 30 characters).");
    if (!ids.length) throw new HttpError(400, "Pick at least one lead.");
    let done = 0;
    for (const id of ids) {
      const l = leads.get(id); if (!l) continue;
      const cur = j(l.tags, []);
      const next = body.op === "remove" ? cur.filter((t) => t !== tag) : (cur.includes(tag) ? cur : [...cur, tag]);
      if (next.length !== cur.length || next.join("|") !== cur.join("|")) { db.run("UPDATE leads SET tags = ?, updated_at = ? WHERE id = ?", JSON.stringify(cleanTags(next)), now(), id); done++; }
    }
    bus.publish({ t: "lead", id: ids[0] });
    return { ok: true, done };
  });

  /* ================= bulk edit (tag / archive / move pipeline / lost reason) ================= */
  router.post("/api/leads/bulk-edit", ({ body }) => {
    const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 500).map(Number).filter(Boolean);
    if (!ids.length) throw new HttpError(400, "Pick at least one lead.");
    const patch = body.patch && typeof body.patch === "object" ? body.patch : {};
    const done = [], failed = [];
    for (const id of ids) {
      try {
        if (patch.stage !== undefined || patch.pipeline !== undefined || patch.lostReason !== undefined || patch.nextAction !== undefined) {
          leads.update(id, { ...(patch.stage !== undefined ? { stage: patch.stage } : {}), ...(patch.pipeline !== undefined ? { pipeline: patch.pipeline } : {}),
            ...(patch.lostReason !== undefined ? { lostReason: patch.lostReason } : {}), ...(patch.nextAction !== undefined ? { nextAction: patch.nextAction } : {}) });
        } else if (patch.noFollowup === true) {
          leads.touch(id, { no_followup: 1, next_follow_at: null });
          leads.cancelTasks(id, ["followup"]);
        } else throw new HttpError(400, "Nothing to change.");
        done.push(id);
      } catch (e) { failed.push({ id, error: e.message }); }
    }
    return { done, failed };
  });

  /* ================= undo (the dashboard's Undo button lands here for rejected leads) ================= */
  router.post("/api/undo/lead-reject", ({ body }) => {
    const id = num(body.id); if (!id) throw new HttpError(400, "Say which lead to bring back.");
    const l = leads.get(id); if (!l) throw new HttpError(404, "Lead not found.");
    if (l.review !== "rejected") throw new HttpError(409, `@${l.username} is not rejected, so there is nothing to undo.`);
    leads.approve(id, {});
    db.run("INSERT INTO undo_log(at, entity, entity_id, payload, undone) VALUES(?,?,?,?,1)", now(), "lead_reject", String(id), JSON.stringify({ username: l.username, was: l.review }));
    bus.publish({ t: "lead", id });
    return { ok: true, lead: leadOut(id) };
  });

  /* ================= duplicate check while pasting an import ================= */
  router.post("/api/leads/dupe-check", ({ body }) => {
    const clientId = num(body.clientId); if (!clientId) throw new HttpError(400, "Say which campaign to check against.");
    const names = [...new Set((Array.isArray(body.usernames) ? body.usernames : []).map((u) => lc(u).replace(/^@/, "")).filter((u) => /^[a-z0-9._]{1,30}$/.test(u)))].slice(0, 5000);
    if (!names.length) return { known: [], unknown: [] };
    const known = new Set(db.all(`SELECT username FROM leads WHERE client_id = ? AND lower(username) IN (${names.map(() => "?").join(",")})`, clientId, ...names).map((r) => lc(r.username)));
    return { known: names.filter((n) => known.has(n)), unknown: names.filter((n) => !known.has(n)) };
  });

  /* ================= why is this lead held? (plain English, one endpoint) ================= */
  router.get("/api/leads/:id/why-held", ({ params }) => {
    const l = leads.must(params.id);
    const reasons = [];
    if (l.gate && l.review === "pending") reasons.push(`Still being qualified (${l.gate}). It moves to Review on its own when the checks finish.`);
    if (l.review === "pending") reasons.push("Waiting in Review: nobody is messaged until you approve it.");
    if (l.review === "rejected") reasons.push(`Rejected${l.review_reason ? `: ${l.review_reason}` : "."} Undo from the toast or approve it again.`);
    if (l.needs_human) reasons.push("Flagged as needing a human: the engine stepped back on this one.");
    if (l.ai_paused) reasons.push(`AI paused${l.ai_paused_reason ? ` (${l.ai_paused_reason})` : ""}. Clear the takeover to resume.`);
    if (l.no_followup) reasons.push("No follow-ups will be sent (sequence stopped for this lead).");
    if (l.snooze_until && l.snooze_until > now()) reasons.push(`Snoozed until ${new Date(l.snooze_until).toLocaleString()}.`);
    if (l.stage === "do_not_contact") reasons.push("Marked do-not-contact: nothing further is sent.");
    if (db.get("SELECT 1 AS x FROM dnc WHERE username = ?", l.username)) reasons.push("On the global do-not-contact list, so every queued task is skipped.");
    if (l.aiPausedReason) reasons.push(l.aiPausedReason);
    const pending = db.get("SELECT COUNT(*) AS n FROM tasks WHERE lead_id = ? AND status = 'pending'", l.id).n;
    if (l.next_follow_at && l.next_follow_at > now()) reasons.push(`Next follow-up is scheduled for ${new Date(l.next_follow_at).toLocaleString()}.`);
    else if (pending) reasons.push(`${pending} queued task${pending === 1 ? "" : "s"} waiting for its sending window.`);
    return { username: l.username, reasons, pending };
  });

  /* ================= CSV export data (JSON rows; the dashboard makes the download) ================= */
  router.get("/api/export/:entity", ({ params, query }) => {
    const clientId = num(query.get("clientId")) || undefined, days = clamp(num(query.get("days"), 30), 1, 365);
    const since = now() - days * DAY;
    switch (params.entity) {
      case "leads": return { entity: "leads", rows: db.all(`SELECT l.*, c.name AS client_name FROM leads l LEFT JOIN clients c ON c.id = l.client_id ${clientId ? "WHERE l.client_id = ?" : ""} ORDER BY l.id DESC LIMIT 10000`, ...(clientId ? [clientId] : []))
        .map((r) => ({ id: r.id, campaign: r.client_name || "", username: r.username, name: r.name, stage: r.stage, pipeline: r.pipeline || "", score: r.score, tags: j(r.tags, []).join(" "), niche: r.detected_niche || r.category || "", source: r.source_type, importBatch: r.import_batch, followers: r.followers, email: r.email, location: r.service_location || r.location || "", opportunityValue: r.opportunity_value, lostReason: r.lost_reason || "", sourceNote: r.source_note || "", lastActivityAt: r.last_activity_at, lastReplyAt: r.last_reply_at, bookedAt: r.booked_at, foundAt: r.found_at })) };
      case "appointments": return { entity: "appointments", rows: db.all(`SELECT a.*, l.username, c.name AS client_name FROM appointments a LEFT JOIN leads l ON l.id = a.lead_id LEFT JOIN clients c ON c.id = a.client_id ${clientId ? "WHERE a.client_id = ?" : ""} ORDER BY a.scheduled_at DESC LIMIT 5000`, ...(clientId ? [clientId] : []))
        .map((r) => ({ id: r.id, campaign: r.client_name || "", username: r.username || "", title: r.title, scheduledAt: r.scheduled_at, status: r.status, type: r.type, value: r.value, outcome: r.outcome, notes: r.notes })) };
      case "opportunities": return { entity: "opportunities", rows: db.all(`SELECT o.*, l.username, c.name AS client_name FROM opportunities o LEFT JOIN leads l ON l.id = o.lead_id LEFT JOIN clients c ON c.id = o.client_id ${clientId ? "WHERE o.client_id = ?" : ""} ORDER BY o.updated_at DESC LIMIT 5000`, ...(clientId ? [clientId] : []))
        .map((r) => ({ id: r.id, campaign: r.client_name || "", username: r.username || "", value: r.value, status: r.status, wonReason: r.won_reason, lostReason: r.lost_reason, createdAt: r.created_at, wonAt: r.won_at, lostAt: r.lost_at })) };
      case "accounts": return { entity: "accounts", rows: db.all("SELECT id, label, ig_username, client_id, state, ig_age, warm_done, warm_holds, warm_missed, daily_cap_override, last_seen_at, instantdm_client_id, ig_user_id FROM accounts WHERE kind = 'sender' ORDER BY id")
        .map((r) => ({ id: r.id, label: r.label, igUsername: r.ig_username, clientId: r.client_id, state: r.state, igAge: r.ig_age, warmDone: r.warm_done, warmHolds: r.warm_holds, warmMissed: r.warm_missed, capOverride: r.daily_cap_override, lastSeenAt: r.last_seen_at, businessLinked: r.instantdm_client_id || "", igUserId: r.ig_user_id || "" })) };
      case "notifications": return { entity: "notifications", rows: db.all(`SELECT * FROM notifications WHERE created_at > ? ORDER BY id DESC LIMIT 5000`, now() - days * DAY)
        .map((r) => ({ id: r.id, at: r.created_at, kind: r.kind, priority: r.priority, title: r.title, body: r.body, read: !!r.read })) };
      case "dnc": return { entity: "dnc", rows: db.all("SELECT * FROM dnc ORDER BY at DESC LIMIT 5000")
        .map((r) => ({ username: r.username, reason: r.reason, source: r.source, at: r.at, by: r.by })) };
      case "voice": return { entity: "voice", rows: db.all(`SELECT v.*, c.name AS client_name FROM voice_clips v LEFT JOIN clients c ON c.id = v.client_id ${clientId ? "WHERE v.client_id = ?" : ""} ORDER BY v.id DESC LIMIT 1000`, ...(clientId ? [clientId] : []))
        .map((r) => ({ id: r.id, campaign: r.client_name || "", name: r.name, step: r.step, bytes: r.bytes, durationMs: r.duration_ms, createdAt: r.created_at })) };
      default: throw new HttpError(404, "Unknown export. Use leads, appointments, opportunities, accounts, notifications, dnc or voice.");
    }
  });

  /* ================= reporting over tables that already existed ================= */

  /* 12: send-time heatmap. Hour x weekday of every inbound reply (server-local time). */
  router.get("/api/stats/heatmap", ({ query }) => {
    const days = clamp(num(query.get("days"), 30), 7, 180), clientId = num(query.get("clientId")) || undefined;
    const rows = db.all(`SELECT m.ts FROM messages m ${clientId ? "JOIN leads l ON l.id = m.lead_id AND l.client_id = ?" : ""} WHERE m.direction = 'in' AND m.ts > ?`, ...(clientId ? [clientId] : []), Math.floor((now() - days * DAY) / 1000));
    const cells = Array.from({ length: 7 }, () => Array(24).fill(0));
    for (const r of rows) { const d = new Date(r.ts * 1000); cells[d.getDay()][d.getHours()]++; }
    const best = (() => { let bi = 1, bj = 0, bv = 0; for (let i = 0; i < 7; i++) for (let jj = 0; jj < 24; jj++) if (cells[i][jj] > bv) { bv = cells[i][jj]; bi = i; bj = jj; } return bv ? { dow: bi, hour: bj, n: bv } : null; })();
    return { days, cells, total: rows.length, best };
  });

  /* 43: the funnel with conversion percentages between every step. */
  router.get("/api/stats/funnel", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined, days = clamp(num(query.get("days"), 90), 7, 730), since = now() - days * DAY;
    const w = clientId ? " AND client_id = ?" : "", p = clientId ? [clientId] : [];
    const one = (sql, ...pp) => db.get(sql, ...pp).n;
    const imported = one(`SELECT COUNT(*) AS n FROM leads WHERE found_at > ?${w}`, since, ...p);
    const approved = one(`SELECT COUNT(*) AS n FROM leads WHERE review = 'approved' AND found_at > ?${w}`, since, ...p);
    const contacted = one(`SELECT COUNT(*) AS n FROM leads WHERE stage != 'new' AND review = 'approved' AND found_at > ?${w}`, since, ...p);
    const replied = one(`SELECT COUNT(*) AS n FROM leads WHERE last_reply_at > 0 AND found_at > ?${w}`, since, ...p);
    const interested = one(`SELECT COUNT(*) AS n FROM leads WHERE pipeline IN ('interested','high_intent','qualified_opportunity','booking_pending') AND found_at > ?${w}`, since, ...p);
    const booked = one(`SELECT COUNT(*) AS n FROM leads WHERE booked_at IS NOT NULL AND found_at > ?${w}`, since, ...p);
    const steps = [["Imported", imported], ["Approved", approved], ["Contacted", contacted], ["Replied", replied], ["Interested", interested], ["Booked", booked]];
    return { days, steps: steps.map(([label, v], i) => ({ label, n: v, conv: i ? (steps[i - 1][1] ? Math.round((v / steps[i - 1][1]) * 100) : null) : null })) };
  });

  /* 42: import cohorts. One row per import batch: how far it got. */
  router.get("/api/stats/cohorts", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const rows = db.all(`SELECT import_batch AS batch, client_id AS clientId, COUNT(*) AS total,
        SUM(CASE WHEN review = 'approved' THEN 1 ELSE 0 END) AS approved,
        SUM(CASE WHEN stage != 'new' AND review = 'approved' THEN 1 ELSE 0 END) AS contacted,
        SUM(CASE WHEN last_reply_at > 0 THEN 1 ELSE 0 END) AS replied,
        SUM(CASE WHEN booked_at IS NOT NULL THEN 1 ELSE 0 END) AS booked,
        SUM(CASE WHEN entity_classification = 'REJECT' THEN 1 ELSE 0 END) AS rejected,
        MIN(found_at) AS at
      FROM leads WHERE import_batch != '' ${clientId ? "AND client_id = ?" : ""} GROUP BY import_batch, client_id ORDER BY at DESC LIMIT 30`, ...(clientId ? [clientId] : []));
    return { cohorts: rows };
  });

  /* 41: campaign comparison. One row per campaign with the numbers that matter. */
  router.get("/api/stats/compare", ({ query }) => {
    const days = clamp(num(query.get("days"), 30), 1, 365), since = now() - days * DAY;
    const price = db.setting("token_price", { input: 0.8, output: 4.0, readMul: 0.1, writeMul: 1.25 });
    const cost = (cid) => { const r = db.get(`SELECT COALESCE(SUM(input_tokens),0) AS i, COALESCE(SUM(output_tokens),0) AS o, COALESCE(SUM(cache_read_tokens),0) AS cr, COALESCE(SUM(cache_write_tokens),0) AS cw FROM ai_usage_ledger WHERE client_id = ? AND at > ?`, cid, since);
      return ((r.i * price.input + r.o * price.output + r.cr * price.input * price.readMul + r.cw * price.input * price.writeMul) / 1_000_000); };
    return { days, campaigns: db.all("SELECT id, name FROM clients ORDER BY name").map((c) => {
      const w = "client_id = ?", p = [c.id];
      const leadsN = db.get(`SELECT COUNT(*) AS n FROM leads WHERE ${w} AND found_at > ?`, ...p, since).n;
      const sent = db.get(`SELECT COUNT(*) AS n FROM tasks WHERE ${w} AND type IN ('dm','followup') AND status = 'done' AND done_at > ?`, ...p, since).n;
      const replies = db.get(`SELECT COUNT(*) AS n FROM leads WHERE ${w} AND last_reply_at > 0`, ...p).n;
      const booked = db.get(`SELECT COUNT(*) AS n FROM leads WHERE ${w} AND booked_at IS NOT NULL AND booked_at > ?`, ...p, since).n;
      const value = db.get(`SELECT COALESCE(SUM(opportunity_value),0) AS v FROM leads WHERE ${w} AND booked_at IS NOT NULL`, ...p).v;
      const won = db.get(`SELECT COALESCE(SUM(value),0) AS v FROM opportunities WHERE ${w} AND status = 'won' AND won_at > ?`, ...p, since).v;
      const monthlyCost = db.get("SELECT monthly_cost FROM clients WHERE id = ?", c.id).monthly_cost || 0;
      return { id: c.id, name: c.name, leads: leadsN, sent, replies, booked, bookedValue: value, wonRevenue: won, aiCost: Math.round(cost(c.id) * 100) / 100, monthlyCost, replyRate: sent ? Math.round((replies / sent) * 1000) / 10 : null, costPerBooked: booked ? Math.round(((monthlyCost + cost(c.id)) / booked) * 100) / 100 : null };
    }) };
  });

  /* 48: response times. How long a reply sat before our answer went out. */
  router.get("/api/stats/response-times", ({ query }) => {
    const days = clamp(num(query.get("days"), 30), 1, 180), clientId = num(query.get("clientId")) || undefined, since = Math.floor((now() - days * DAY) / 1000);
    const msgs = db.all(`SELECT m.lead_id, m.direction, m.ts FROM messages m ${clientId ? "JOIN leads l ON l.id = m.lead_id AND l.client_id = ?" : ""} WHERE m.ts > ? ORDER BY m.lead_id, m.ts`, ...(clientId ? [clientId] : []), since);
    const waits = [];
    let lastIn = null, lastInLead = null;
    for (const m of msgs) {
      if (m.lead_id !== lastInLead) { lastIn = null; lastInLead = m.lead_id; }
      if (m.direction === "in") { if (!lastIn || m.ts > lastIn) lastIn = m.ts; }
      else if (lastIn) { waits.push(m.ts - lastIn); lastIn = null; }
    }
    waits.sort((a, b) => a - b);
    const pick = (q) => (waits.length ? waits[Math.min(waits.length - 1, Math.floor(q * waits.length))] : null);
    const med = pick(0.5), p90 = pick(0.9);
    const fmtMin = (sec) => (sec == null ? null : Math.round((sec / 60) * 10) / 10);
    return { days, answered: waits.length, medianMin: fmtMin(med), p90Min: fmtMin(p90), avgMin: waits.length ? Math.round((waits.reduce((a, b) => a + b, 0) / waits.length / 60) * 10) / 10 : null };
  });

  /* 13: opener ranking. Which first message actually gets answers. */
  router.get("/api/stats/opener-ranking", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const rows = db.all(`SELECT l.id, l.opener, l.stage, l.last_reply_at, (SELECT MIN(ts) FROM messages m WHERE m.lead_id = l.id AND m.direction = 'out') AS first_out
      FROM leads l WHERE l.opener != '' AND l.review = 'approved' ${clientId ? "AND l.client_id = ?" : ""} LIMIT 5000`, ...(clientId ? [clientId] : []));
    const groups = new Map();
    for (const r of rows) {
      const key = String(r.opener || "").slice(0, 120);
      const g = groups.get(key) || { opener: key, sent: 0, replied: 0 };
      if (r.first_out) { g.sent++; if (r.last_reply_at && r.last_reply_at > r.first_out) g.replied++; }
      groups.set(key, g);
    }
    const list = [...groups.values()].filter((g) => g.sent >= 3).sort((a, b) => (b.replied / b.sent) - (a.replied / a.sent) || b.sent - a.sent).slice(0, 12)
      .map((g) => ({ ...g, rate: Math.round((g.replied / g.sent) * 100) }));
    return { openers: list };
  });

  /* 21: reply SLA. Who answered us and has now been waiting longer than the campaign promises. */
  router.get("/api/stats/sla", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const rows = db.all(`SELECT l.id, l.username, l.client_id, l.last_inbound_ts, c.name AS client_name, c.sla_minutes
      FROM leads l LEFT JOIN clients c ON c.id = l.client_id
      WHERE l.last_inbound_ts > 0 AND l.review = 'approved' AND l.stage NOT IN ('do_not_contact','cold','booked','customer') ${clientId ? "AND l.client_id = ?" : ""}`, ...(clientId ? [clientId] : []));
    const outTs = new Map(db.all("SELECT lead_id, MAX(ts) AS t FROM messages WHERE direction = 'out' GROUP BY lead_id").map((r) => [r.lead_id, r.t]));
    const t = now(), breaches = [], waiting = [];
    for (const r of rows) {
      const answered = (outTs.get(r.id) || 0) * 1000 >= r.last_inbound_ts;
      if (answered) continue;
      const mins = Math.round((t - r.last_inbound_ts) / 60000), limit = r.sla_minutes ?? 60;
      waiting.push({ id: r.id, username: r.username, client: r.client_name || "", minutes: mins, limit, breach: mins > limit });
      if (mins > limit) breaches.push(waiting[waiting.length - 1]);
    }
    waiting.sort((a, b) => b.minutes - a.minutes);
    return { waiting: waiting.slice(0, 100), total: waiting.length, breaches: breaches.length, worst: waiting[0] || null };
  });

  /* 11: today against the recent average. */
  router.get("/api/stats/today", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const w = clientId ? " AND client_id = ?" : "", p = clientId ? [clientId] : [];
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    const today = Math.floor(startOfDay.getTime());
    const week = now() - 7 * DAY;
    const sentToday = db.get(`SELECT COUNT(*) AS n FROM tasks WHERE type IN ('dm','followup') AND status = 'done' AND done_at > ?${w}`, today, ...p).n;
    const sentWeek = db.get(`SELECT COUNT(*) AS n FROM tasks WHERE type IN ('dm','followup') AND status = 'done' AND done_at > ? AND done_at <= ?${w}`, week, today, ...p).n;
    const repliesToday = db.get(`SELECT COUNT(*) AS n FROM leads WHERE last_reply_at > 0 AND last_reply_at > ?${w}`, today, ...p).n;
    const repliesWeek = db.get(`SELECT COUNT(*) AS n FROM leads WHERE last_reply_at > 0 AND last_reply_at > ? AND last_reply_at <= ?${w}`, week, today, ...p).n;
    const bookedToday = db.get(`SELECT COUNT(*) AS n FROM leads WHERE booked_at IS NOT NULL AND booked_at > ?${w}`, today, ...p).n;
    const bookedWeek = db.get(`SELECT COUNT(*) AS n FROM leads WHERE booked_at IS NOT NULL AND booked_at > ? AND booked_at <= ?${w}`, week, today, ...p).n;
    const avg = (weekTotal) => Math.round((weekTotal / 7) * 10) / 10;
    return { sentToday, sentAvg: avg(sentWeek), repliesToday, repliesAvg: avg(repliesWeek), bookedToday, bookedAvg: avg(bookedWeek) };
  });

  /* 16: warm-up streaks. Last 35 days per sender from the account event log. */
  router.get("/api/stats/warmup-streaks", () => {
    const since = now() - 35 * DAY;
    const evs = db.all(`SELECT e.account_id, e.at, a.label FROM events e JOIN accounts a ON a.id = e.account_id WHERE e.kind LIKE 'warm%' AND e.at > ? ORDER BY e.at`, since);
    const accs = db.all("SELECT id, label, warm_done, warm_holds, warm_missed FROM accounts WHERE kind = 'sender' AND state != 'killed' ORDER BY id");
    const byAcc = new Map(evs.map((e) => [e.account_id, new Map()]));
    for (const e of evs) { const d = new Date(e.at); const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; byAcc.get(e.account_id).set(key, (byAcc.get(e.account_id).get(key) || 0) + 1); }
    return { accounts: accs.map((a) => ({ id: a.id, label: a.label, warmDone: a.warm_done, holds: a.warm_holds, missed: a.warm_missed, days: byAcc.get(a.id) ? [...byAcc.get(a.id).entries()] : [] })) };
  });

  /* ================= goals (45) ================= */
  const goalProgress = (g) => {
    const clientId = undefined;   // goals are workspace-wide by design
    const start = new Date(); start.setHours(0, 0, 0, 0);
    if (g.period === "week") { const d = start.getDay() || 7; start.setDate(start.getDate() - (d - 1)); }   // Monday
    else start.setDate(1);
    const since = Math.floor(start.getTime());
    const w = clientId ? " AND client_id = ?" : "", p = clientId ? [clientId] : [];
    const cur = { replies: () => db.get(`SELECT COUNT(*) AS n FROM leads WHERE last_reply_at > 0 AND last_reply_at > ?${w}`, since, ...p).n,
      booked: () => db.get(`SELECT COUNT(*) AS n FROM leads WHERE booked_at IS NOT NULL AND booked_at > ?${w}`, since, ...p).n,
      leads: () => db.get(`SELECT COUNT(*) AS n FROM leads WHERE found_at > ?${w}`, Math.floor(start.getTime()), ...p).n,
      sent: () => db.get(`SELECT COUNT(*) AS n FROM tasks WHERE type IN ('dm','followup') AND status = 'done' AND done_at > ?${w}`, since, ...p).n,
      revenue: () => db.get(`SELECT COALESCE(SUM(value),0) AS v FROM opportunities WHERE status = 'won' AND won_at > ?`, since).v }[g.metric];
    return { ...g, current: cur ? cur() : 0, pct: g.target ? clamp(Math.round(((cur ? cur() : 0) / g.target) * 100), 0, 100) : 0, since };
  };
  const GOAL_METRICS = ["replies", "booked", "leads", "sent", "revenue"];
  router.get("/api/goals", () => ({ goals: db.all("SELECT * FROM goals WHERE active = 1 ORDER BY id").map(goalProgress), metrics: GOAL_METRICS }));
  router.post("/api/goals", ({ body }) => {
    const metric = GOAL_METRICS.includes(body.metric) ? body.metric : null;
    if (!metric) throw new HttpError(400, "Metric must be one of: " + GOAL_METRICS.join(", "));
    const target = num(body.target, 0); if (!(target > 0)) throw new HttpError(400, "Give the goal a target above zero.");
    const period = ["week", "month"].includes(body.period) ? body.period : "month";
    const t = now();
    const id = db.run("INSERT INTO goals(metric, target, period, active, created_at, updated_at) VALUES(?,?,?,1,?,?)", metric, target, period, t, t).id;
    return { goal: goalProgress(db.get("SELECT * FROM goals WHERE id = ?", id)) };
  });
  router.patch("/api/goals/:id", ({ params, body }) => {
    const g = db.get("SELECT * FROM goals WHERE id = ? AND active = 1", params.id); if (!g) throw new HttpError(404, "Goal not found.");
    const f = {};
    if (body.target !== undefined) { const target = num(body.target, 0); if (!(target > 0)) throw new HttpError(400, "The target must be above zero."); f.target = target; }
    if (body.period !== undefined && ["week", "month"].includes(body.period)) f.period = body.period;
    if (body.active === false) f.active = 0;
    if (Object.keys(f).length) db.run(`UPDATE goals SET ${Object.keys(f).map((k) => k + " = ?").join(", ")}, updated_at = ? WHERE id = ?`, ...Object.values(f), now(), g.id);
    return { goals: db.all("SELECT * FROM goals WHERE active = 1 ORDER BY id").map(goalProgress) };
  });

  /* ================= saved replies (23) ================= */
  const replyOut = (r) => ({ id: r.id, clientId: r.client_id, shortcut: r.shortcut, body: r.body, updatedAt: r.updated_at });
  router.get("/api/saved-replies", () => ({ replies: db.all("SELECT * FROM saved_replies ORDER BY shortcut").map(replyOut) }));
  router.post("/api/saved-replies", ({ body }) => {
    const text = str(body.body, 500).trim(); if (!text) throw new HttpError(400, "Write the snippet text.");
    const t = now();
    const id = db.run("INSERT INTO saved_replies(client_id, shortcut, body, created_at, updated_at) VALUES(?,?,?,?,?)", num(body.clientId) || null, lc(str(body.shortcut, 30)), text, t, t).id;
    return { reply: replyOut(db.get("SELECT * FROM saved_replies WHERE id = ?", id)) };
  });
  router.patch("/api/saved-replies/:id", ({ params, body }) => {
    const r = db.get("SELECT * FROM saved_replies WHERE id = ?", params.id); if (!r) throw new HttpError(404, "Snippet not found.");
    const text = body.body !== undefined ? str(body.body, 500).trim() : r.body;
    const shortcut = body.shortcut !== undefined ? lc(str(body.shortcut, 30)) : r.shortcut;
    if (!text) throw new HttpError(400, "Write the snippet text.");
    db.run("UPDATE saved_replies SET body = ?, shortcut = ?, updated_at = ? WHERE id = ?", text, shortcut, now(), r.id);
    return { reply: replyOut(db.get("SELECT * FROM saved_replies WHERE id = ?", r.id)) };
  });
  router.del("/api/saved-replies/:id", ({ params }) => { const r = db.run("DELETE FROM saved_replies WHERE id = ?", params.id); if (!r.changes) throw new HttpError(404, "Snippet not found."); return { ok: true }; });

  /* ================= keyword alert rules (25) ================= */
  router.get("/api/alert-keywords", () => ({ keywords: db.all("SELECT * FROM alert_keywords ORDER BY id DESC").map((r) => ({ id: r.id, word: r.word, severity: r.severity, active: !!r.active })) }));
  router.put("/api/alert-keywords", ({ body }) => {
    const list = (Array.isArray(body.keywords) ? body.keywords : []).map((k) => ({ word: lc(str(k.word, 60).trim()), severity: ["warn", "bad"].includes(k.severity) ? k.severity : "warn", active: k.active === false ? 0 : 1 })).filter((k) => k.word);
    db.run("DELETE FROM alert_keywords");
    const t = now(), seen = new Set();
    for (const k of list.slice(0, 50)) { if (seen.has(k.word)) continue; seen.add(k.word); db.run("INSERT INTO alert_keywords(word, severity, active, created_at) VALUES(?,?,?,?)", k.word, k.severity, k.active, t); }
    return { keywords: db.all("SELECT * FROM alert_keywords ORDER BY id DESC").map((r) => ({ id: r.id, word: r.word, severity: r.severity, active: !!r.active })) };
  });

  /* The hook: every notification the platform raises also passes the keyword list. A hit raises its
     priority so it reaches you through the same channels (bell, webhook, Telegram) as any alert. */
  if (growth && typeof growth.notify === "function" && !growth.__kwWrapped) {
    const orig = growth.notify.bind(growth);
    growth.notify = (n = {}) => {
      try {
        const kws = db.all("SELECT * FROM alert_keywords WHERE active = 1");
        const hay = lc(`${n.title || ""} ${n.body || ""}`);
        const hit = kws.find((k) => k.word && hay.includes(k.word));
        if (hit && ["info", "warn", "good"].includes(String(n.priority))) n = { ...n, priority: hit.severity, title: `[${k.word}] ${n.title}` };
      } catch { /* the notification still goes out if the rule read fails */ }
      return orig(n);
    };
    growth.__kwWrapped = true;
  }

  /* ================= away mode (24) ================= */
  router.get("/api/away", () => {
    const until = db.setting("away_until", 0);
    return { away: until > now(), until: until > now() ? until : null };
  });
  router.put("/api/away", ({ body }) => {
    const hours = clamp(num(body.hours, 1), 0, 72);
    const until = body.away === false || !hours ? 0 : now() + hours * HOUR;
    db.setSetting("away_until", until);
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,NULL,'info','away',?)", now(), until ? `Away mode on until ${new Date(until).toLocaleString()}: follow-ups wait, replies and first messages keep their own rules.` : "Away mode turned off: follow-ups flow again.");
    return { away: until > now(), until: until || null };
  });

  /* ================= 24h queue preview - the dry run (19) ================= */
  router.post("/api/scheduler/preview", ({ body }) => {
    const t = now(), until = t + 24 * HOUR;
    const rows = db.all(`SELECT tk.*, l.username, l.stage AS lead_stage, l.review AS lead_review, l.last_inbound_ts, l.tz_guess, a.label AS account_label, c.name AS client_name, c.paused_outbound, c.mode AS client_mode
      FROM tasks tk LEFT JOIN leads l ON l.id = tk.lead_id LEFT JOIN accounts a ON a.id = tk.account_id LEFT JOIN clients c ON c.id = tk.client_id
      WHERE tk.status = 'pending' AND tk.not_before <= ? AND tk.type IN ('dm','followup','reply') ORDER BY tk.not_before, tk.id LIMIT 200`, until);
    const away = db.setting("away_until", 0) > t, workspace = db.setting("workspace_mode", "personal");
    const out = [], skipped = [];
    for (const r of rows.slice(0, 60)) {
      const item = { id: r.id, type: r.type, when: r.not_before <= t ? "ready now" : new Date(r.not_before).toLocaleString(), username: r.username || "", account: r.account_label || "", campaign: r.client_name || "", text: String(r.text || "").slice(0, 140) };
      let why = null;
      if (r.client_mode === "client") why = "client workspace: inbound only";
      else if (r.paused_outbound) why = "campaign paused";
      else if (workspace === "client") why = "workspace is in client mode";
      else if (r.lead_review && r.lead_review !== "approved") why = `lead review is ${r.lead_review}`;
      else if (["do_not_contact", "cold", "booked", "customer"].includes(r.lead_stage)) why = `lead stage is ${r.lead_stage}`;
      else if (db.get("SELECT 1 AS x FROM dnc WHERE username = ?", r.username)) why = "lead is on the do-not-contact list";
      else if (r.type === "followup" && away) why = "away mode is on";
      else if (["dm", "followup"].includes(r.type) && r.last_inbound_ts > r.created_at) why = "the lead already replied";
      if (why) skipped.push({ ...item, why }); else out.push(item);
    }
    return { at: t, away, wouldSend: out, wouldSkip: skipped.slice(0, 40), counts: { pending: rows.length, wouldSend: out.length, wouldSkip: skipped.length } };
  });

  /* ================= data hygiene (50) ================= */
  router.get("/api/hygiene", () => {
    const t = now();
    const issues = [];
    const orphan = db.all("SELECT id, username FROM leads WHERE client_id IS NULL AND merged_into IS NULL ORDER BY id DESC LIMIT 50");
    if (orphan.length) issues.push({ kind: "orphan_leads", count: orphan.length, title: "Leads with no campaign", detail: "They were imported before a campaign was chosen, so nothing will ever be sent to them.", items: orphan.map((r) => ({ id: r.id, username: r.username })), fix: "" });
    const stale = db.all(`SELECT tk.id, tk.type, l.username FROM tasks tk LEFT JOIN leads l ON l.id = tk.lead_id WHERE tk.status = 'pending' AND tk.not_before < ? AND tk.type IN ('dm','followup') ORDER BY tk.id LIMIT 500`, t - 7 * DAY);
    if (stale.length) issues.push({ kind: "stale_tasks", count: stale.length, title: "Tasks that never became sends", detail: "Pending first messages and follow-ups booked more than 7 days ago and still not delivered. They only confuse the queue.", items: stale.slice(0, 50).map((r) => ({ id: r.id, username: r.username || "" })), fix: "skip_stale" });
    const dncHits = db.all(`SELECT tk.id, l.username FROM tasks tk JOIN leads l ON l.id = tk.lead_id WHERE tk.status = 'pending' AND tk.type IN ('dm','followup') AND EXISTS (SELECT 1 FROM dnc WHERE username = l.username) LIMIT 200`);
    if (dncHits.length) issues.push({ kind: "dnc_conflicts", count: dncHits.length, title: "Queued messages to do-not-contact names", detail: "The scheduler refuses these at send time, but they keep sitting in the queue. Skip them for a clean queue.", items: dncHits.slice(0, 50).map((r) => ({ id: r.id, username: r.username })), fix: "skip_dnc" });
    const noId = db.all(`SELECT id, username FROM leads WHERE review = 'approved' AND instagram_user_id = '' AND stage IN ('contacted','replied','interested') ORDER BY id DESC LIMIT 50`);
    if (noId.length) issues.push({ kind: "missing_ig_id", count: noId.length, title: "Conversations without an Instagram id", detail: "The InstantDM bridge matches these by handle only. The id is learned automatically from the next relay; nothing to do unless a thread misbehaves.", items: noId.map((r) => ({ id: r.id, username: r.username })), fix: "" });
    const unlinked = db.all("SELECT id, label FROM accounts WHERE kind = 'sender' AND state = 'active' AND driver = 'extension' AND instantdm_client_id = '' LIMIT 50");
    if (unlinked.length) issues.push({ kind: "unlinked_senders", count: unlinked.length, title: "Senders with no InstantDM business linked", detail: "Replies to their leads land on the default business (INBOUND_CLIENT_ID) or nowhere. Connect them from the bulk sheet or the InstantDM dashboard.", items: unlinked, fix: "" });
    const quarantined = db.all("SELECT id, label, reason FROM accounts WHERE kind = 'sender' AND state IN ('quarantined','restricted') LIMIT 50");
    if (quarantined.length) issues.push({ kind: "quarantined", count: quarantined.length, title: "Senders sitting in quarantine", detail: "They stopped sending until you look at them.", items: quarantined.map((r) => ({ id: r.id, username: r.label, why: r.reason })), fix: "" });
    const noSender = db.get("SELECT COUNT(*) AS n FROM leads WHERE review = 'approved' AND stage = 'new' AND sender_account_id IS NULL AND client_id IS NOT NULL").n;
    if (noSender) issues.push({ kind: "unassigned_leads", count: noSender, title: "Approved leads waiting for a sender", detail: "No sender account is attached yet. They send when a sender for their campaign comes online.", items: [], fix: "" });
    return { issues, checkedAt: t };
  });
  router.post("/api/hygiene/fix", ({ body }) => {
    const kind = String(body.kind || ""), t = now();
    if (kind === "skip_stale") { const r = db.run(`UPDATE tasks SET status = 'skipped', result_code = 'hygiene_cleanup', done_at = ? WHERE status = 'pending' AND not_before < ? AND type IN ('dm','followup')`, t, t - 7 * DAY); bus.publish({ t: "task" }); return { ok: true, changed: r.changes }; }
    if (kind === "skip_dnc") { const rows = db.all(`SELECT tk.id FROM tasks tk JOIN leads l ON l.id = tk.lead_id WHERE tk.status = 'pending' AND tk.type IN ('dm','followup') AND EXISTS (SELECT 1 FROM dnc WHERE username = l.username)`); let n = 0; for (const r of rows) { db.run("UPDATE tasks SET status = 'skipped', result_code = 'dnc', done_at = ? WHERE id = ?", t, r.id); n++; } bus.publish({ t: "task" }); return { ok: true, changed: n }; }
    throw new HttpError(400, "That issue has no automatic fix. Use the links next to it instead.");
  });

  /* ================= notification history (36) ================= */
  router.get("/api/notifications/history", ({ query }) => {
    const days = clamp(num(query.get("days"), 30), 1, 365), limit = clamp(num(query.get("limit"), 200), 1, 1000);
    const w = ["created_at > ?"], p = [now() - days * DAY];
    if (query.get("type")) { w.push("kind = ?"); p.push(String(query.get("type")).slice(0, 60)); }
    if (query.get("q")) { w.push("(title LIKE ? OR body LIKE ?)"); const like = `%${String(query.get("q")).replace(/[%_]/g, "")}%`; p.push(like, like); }
    if (query.get("read") === "0") w.push("read = 0"); else if (query.get("read") === "1") w.push("read = 1");
    const kinds = db.all("SELECT kind, COUNT(*) AS n FROM notifications GROUP BY kind ORDER BY n DESC LIMIT 30");
    return { notifications: db.all(`SELECT * FROM notifications ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`, ...p, limit)
      .map((r) => ({ id: r.id, at: r.created_at, kind: r.kind, priority: r.priority, title: r.title, body: r.body, read: !!r.read, leadId: r.lead_id })), kinds };
  });

  /* ================= weekly digest file (44) ================= */
  router.get("/api/digest/weekly", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const d = ctx.stats.digest({ clientId, days: 7 });
    const cmp = db.all("SELECT id, name FROM clients ORDER BY name");
    const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const row = (label, v) => `<tr><td>${esc(label)}</td><td style="text-align:right"><b>${esc(v)}</b></td></tr>`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Maison One weekly digest</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:0 1rem;color:#1c1c21}h1{font-size:1.4rem}table{width:100%;border-collapse:collapse}td{padding:.4rem .5rem;border-bottom:1px solid #e4e4ea}h2{font-size:1.05rem;margin-top:1.6rem}</style></head><body>
<h1>Maison One weekly digest</h1><p>${esc(new Date().toLocaleString())} &middot; ${esc(clientId ? "campaign " + clientId : "all campaigns")}</p>
<h2>Last 7 days</h2><table>
${row("Leads sourced", d.imported)}${row("First messages sent", d.messagesSent)}${row("Follow-ups sent", d.followupsSent)}${row("Replies", d.replies)}${row("Booked", d.booked)}${row("Waiting for review", d.pendingReview)}
</table><p style="color:#777;font-size:.85rem">Generated locally by your Maison One server. Nothing was sent anywhere.</p>
</body></html>`;
    let file = "";
    try {
      const dir = path.join(__dirname, "..", "data", "reports");
      fs.mkdirSync(dir, { recursive: true });
      file = path.join(dir, `week-${new Date().toISOString().slice(0, 10)}.html`);
      fs.writeFileSync(file, html);
    } catch { /* read-only disk: the dashboard still gets the HTML back */ }
    return { html, file: file ? path.basename(file) : "", campaigns: cmp.length };
  });

  /* ================= lost-reason tally (47) ================= */
  router.get("/api/stats/lost-reasons", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const rows = db.all(`SELECT lost_reason AS reason, COUNT(*) AS n FROM leads WHERE lost_reason != '' ${clientId ? "AND client_id = ?" : ""} GROUP BY lost_reason ORDER BY n DESC LIMIT 20`, ...(clientId ? [clientId] : []));
    const rejects = db.all(`SELECT review_reason AS reason, COUNT(*) AS n FROM leads WHERE review = 'rejected' AND review_reason != '' ${clientId ? "AND client_id = ?" : ""} GROUP BY review_reason ORDER BY n DESC LIMIT 10`, ...(clientId ? [clientId] : []));
    return { lost: rows, rejected: rejects };
  });

  /* ================= source attribution note (46) ================= */
  router.get("/api/stats/sources", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const rows = db.all(`SELECT source_type AS source, COUNT(*) AS total,
        SUM(CASE WHEN stage != 'new' AND review = 'approved' THEN 1 ELSE 0 END) AS contacted,
        SUM(CASE WHEN last_reply_at > 0 THEN 1 ELSE 0 END) AS replied,
        SUM(CASE WHEN booked_at IS NOT NULL THEN 1 ELSE 0 END) AS booked
      FROM leads ${clientId ? "WHERE client_id = ?" : ""} GROUP BY source_type ORDER BY total DESC`, ...(clientId ? [clientId] : []));
    return { sources: rows };
  });
}
module.exports = { registerFeatures };
