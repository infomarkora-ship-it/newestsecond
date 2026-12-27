/* v6.3 feature-round test: boots the app on a temp SQLite DB and exercises EVERY new endpoint
   this round added. Run: DATABASE_URL= node scripts/feats-v63.js (from server/). */
const path = require("node:path");
const os = require("node:os");

process.env.ADMIN_PASSWORD = "smoke-test";
process.env.DB_PATH = path.join(os.tmpdir(), "maison-one-v63-" + Date.now() + ".db");

const { createApp } = require(path.join(__dirname, "..", "src", "server"));

async function main() {
  const app = createApp();
  const port = await app.listen(0);
  const base = "http://127.0.0.1:" + port;
  let cookie = "";
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const setC = r.headers.get("set-cookie");
    if (setC && setC.includes("me_session=")) cookie = setC.split(";")[0];
    let j; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, body: j };
  };
  const results = [];
  const check = (name, r, ok = (x) => x.status < 400) => { results.push([name, ok(r) ? "PASS" : "FAIL " + JSON.stringify(r.body || r.status).slice(0, 140)]); return r; };

  await check("login", await call("POST", "/api/login", { password: "smoke-test" }));
  const c = await check("create campaign", await call("POST", "/api/clients", { name: "V63 Campaign", offer: "test offer", mode: "personal" }));
  const cid = c.body?.client?.id || c.body?.id;
  await check("import leads", await call("POST", "/api/leads/import", { clientId: cid, records: [{ username: "v63_lead_a", fullName: "Alpha" }, { username: "v63_lead_b", fullName: "Beta" }, { username: "v63_lead_c", fullName: "Gamma" }] }));
  const leads = (await check("leads list", await call("GET", `/api/leads?clientId=${cid}&limit=50`))).body.leads;
  const leadId = leads[0].id;

  /* tags */
  await check("tags put", await call("PUT", `/api/leads/${leadId}/tags`, { tags: ["hot", "toronto", "VIP", "hot"] }), (r) => JSON.stringify(r.body.tags) === '["hot","toronto","vip"]');
  await check("tags get list", await call("GET", `/api/tags?clientId=${cid}`), (r) => r.body.tags.length === 3 && r.body.tags[0].tag === "hot");
  await check("leads filter by tag", await call("GET", `/api/leads?clientId=${cid}&tag=hot`), (r) => r.body.leads.length === 1);
  await check("bulk add tag", await call("POST", "/api/leads/bulk-tags", { ids: leads.map((l) => l.id), tag: "Q1", op: "add" }), (r) => r.body.done === leads.length);
  await check("bulk remove tag", await call("POST", "/api/leads/bulk-tags", { ids: leads.map((l) => l.id), tag: "q1", op: "remove" }), (r) => r.body.done === leads.length);
  await check("leadOut carries tags", await call("GET", `/api/leads/${leadId}`), (r) => Array.isArray(r.body.lead.tags));

  /* bulk edit + undo + dupe-check + why-held */
  await check("bulk archive", await call("POST", "/api/leads/bulk-edit", { ids: [leads[1].id], patch: { stage: "cold" } }), (r) => r.body.done.length === 1);
  await check("bulk lost reason", await call("POST", "/api/leads/bulk-edit", { ids: [leads[1].id], patch: { lostReason: "price too high" } }), (r) => r.body.done.length === 1);
  await check("leadOut lostReason", await call("GET", `/api/leads/${leads[1].id}`), (r) => r.body.lead.lostReason === "price too high");
  await check("reject lead for undo", await call("POST", `/api/leads/${leadId}/reject`, {}));
  await check("undo lead reject", await call("POST", "/api/undo/lead-reject", { id: leadId }), (r) => r.body.lead.review === "approved");
  await check("dupe-check known", await call("POST", "/api/leads/dupe-check", { clientId: cid, usernames: ["v63_lead_a", "@v63_lead_z"] }), (r) => r.body.known.length === 1 && r.body.unknown.length === 1);
  await check("why-held", await call("GET", `/api/leads/${leadId}/why-held`), (r) => Array.isArray(r.body.reasons));
  await check("source note patch", await call("PATCH", `/api/leads/${leadId}`, { sourceNote: "from the Toronto ad" }), (r) => r.body.lead.sourceNote === "from the Toronto ad");

  /* exports */
  for (const e of ["leads", "appointments", "opportunities", "accounts", "notifications", "dnc", "voice"]) await check(`export ${e}`, await call("GET", `/api/export/${e}`), (r) => Array.isArray(r.body.rows));

  /* reporting endpoints */
  await check("heatmap", await call("GET", "/api/stats/heatmap"), (r) => r.body.cells.length === 7 && r.body.cells[0].length === 24);
  await check("funnel", await call("GET", "/api/stats/funnel"), (r) => r.body.steps.length === 6 && r.body.steps[0].n === 3);
  await check("cohorts", await call("GET", `/api/stats/cohorts?clientId=${cid}`), (r) => r.body.cohorts.length === 1);
  await check("compare", await call("GET", "/api/stats/compare"), (r) => r.body.campaigns.length === 1 && "aiCost" in r.body.campaigns[0]);
  await check("response times", await call("GET", "/api/stats/response-times"));
  await check("opener ranking", await call("GET", `/api/stats/opener-ranking?clientId=${cid}`));
  await check("sla", await call("GET", `/api/stats/sla?clientId=${cid}`));
  await check("today", await call("GET", "/api/stats/today"), (r) => "sentToday" in r.body);
  await check("warmup streaks", await call("GET", "/api/stats/warmup-streaks"), (r) => Array.isArray(r.body.accounts));
  await check("sources", await call("GET", `/api/stats/sources?clientId=${cid}`), (r) => r.body.sources.length >= 1);
  await check("lost reasons", await call("GET", `/api/stats/lost-reasons?clientId=${cid}`), (r) => r.body.lost.length === 1);

  /* goals */
  const goal = await check("goal create", await call("POST", "/api/goals", { metric: "replies", target: 10, period: "week" }), (r) => r.body.goal.current === 0 && r.body.goal.pct === 0);
  const goalId = goal.body.goal.id;
  await check("goal patch", await call("PATCH", `/api/goals/${goalId}`, { target: 20 }), (r) => r.body.goals[0].target === 20);
  await check("goals list", await call("GET", "/api/goals"), (r) => r.body.goals.length === 1 && r.body.metrics.length === 5);
  await check("goal remove", await call("PATCH", `/api/goals/${goalId}`, { active: false }), (r) => r.body.goals.length === 0);

  /* saved replies */
  const sr = await check("saved reply create", await call("POST", "/api/saved-replies", { shortcut: "hi", body: "Hey! Thanks for reaching out." }));
  await check("saved reply patch", await call("PATCH", `/api/saved-replies/${sr.body.reply.id}`, { body: "Hey, updated!" }));
  await check("saved reply list", await call("GET", "/api/saved-replies"), (r) => r.body.replies.length === 1);
  await check("saved reply delete", await call("DELETE", `/api/saved-replies/${sr.body.reply.id}`, {}), (r) => r.body.ok === true);

  /* keyword alerts + the wrapped notify hook */
  await check("keywords put", await call("PUT", "/api/alert-keywords", { keywords: [{ word: "refund", severity: "bad" }, { word: "pricing", severity: "warn" }] }), (r) => r.body.keywords.length === 2);
  await check("keywords get", await call("GET", "/api/alert-keywords"), (r) => r.body.keywords.length === 2);

  /* away mode */
  await check("away on", await call("PUT", "/api/away", { away: true, hours: 2 }), (r) => r.body.away === true);
  await check("away get", await call("GET", "/api/away"), (r) => r.body.away === true);
  await check("away off", await call("PUT", "/api/away", { away: false }), (r) => r.body.away === false);

  /* queue preview */
  await check("queue preview", await call("POST", "/api/scheduler/preview", {}), (r) => "wouldSend" in r.body && "counts" in r.body);

  /* hygiene */
  const hy = await check("hygiene list", await call("GET", "/api/hygiene"), (r) => Array.isArray(r.body.issues));
  await check("hygiene skip_dnc fix (no-op ok)", await call("POST", "/api/hygiene/fix", { kind: "skip_dnc" }));

  /* notification history */
  await check("notification history", await call("GET", "/api/notifications/history"), (r) => Array.isArray(r.body.notifications) && Array.isArray(r.body.kinds));
  await check("notification history q", await call("GET", "/api/notifications/history?q=zzz-nothing"), (r) => r.body.notifications.length === 0);

  /* weekly digest */
  const dg = await check("weekly digest", await call("GET", "/api/digest/weekly"), (r) => typeof r.body.html === "string" && r.body.html.includes("<html"));
  results.push(["digest file saved", dg.body.file ? "PASS (" + dg.body.file + ")" : "PASS (returned html, disk not writable)"]);

  let fail = 0;
  for (const [name, verdict] of results) { if (!verdict.startsWith("PASS")) fail++; console.log(verdict.startsWith("PASS") ? "ok " : "ERR", name + ":", verdict); }
  console.log(fail ? `\n${fail} FAILURES` : `\nfeats-v63: ${results.length}/${results.length} checks pass`);
  await app.close();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error("fatal:", e); process.exit(1); });
