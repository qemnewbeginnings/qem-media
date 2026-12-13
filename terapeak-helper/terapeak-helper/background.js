// QEM Terapeak Helper - background. Reads Christina's Terapeak list, looks each one up on
// Terapeak (sold tab, then active tab) in its own window, and reports the numbers. Read-only.
const QBASE = 'https://raw.githubusercontent.com/qemnewbeginnings/qem-media/refs/heads/claude/project-thread-blxg8i/terapeak-queue/';
// Christina's items first, then Brand research's brands (separate files so they never overwrite each other).
const QUEUE_URLS = [QBASE + 'queue.json', QBASE + 'brands.json'];
const CHECK_MIN = 1;                 // checks the clock every minute; the pacing plan below decides when to search
const GAP_MIN = 40, GAP_MAX = 100;   // seconds between look-ups when YOU click "Check list now"
const DEFAULT_CAP = 80;              // look-ups a day (Christina + 25 brands)
// HUMAN PACING for Auto (D 11-28): searches only 10am-3pm (start time random 10:00-10:25), one at a time,
// 4-8 min apart (random), a break after every 7-10 look-ups (first break 25-35 min, later ones 30-40 min),
// and leftovers in the evening starting at a random time 6:45-7:15pm (for about 90 minutes).
const rnd = (a, b) => a + Math.random() * (b - a);
const DAY_END = 15 * 60;
function newPlan() {
  const ds = Math.round(rnd(600, 625)), es = Math.round(rnd(1125, 1155));
  return { date: today(), dayStart: ds, eveStart: es, eveEnd: es + 90, groupSize: Math.round(rnd(7, 10)), inGroup: 0, pauses: 0, nextAt: 0 };
}
const hhmm = m => { const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0'); return ((h + 11) % 12 + 1) + ':' + mm + (h < 12 ? 'am' : 'pm'); };
const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// Google Form "QEM Terapeak Results" (one paragraph question) -> sheet "QEM Terapeak Results (Responses)" 1ainVsVy3g_ASEJ3Nkg6VWSSMa2WPFIZM-lMMzUoocjY.
const FORM_POST = 'https://docs.google.com/forms/d/e/1FAIpQLSe1Xrqewr9kJiN37-hsoSxxIWZtXSiWVkSJUqs6qDd87EYNZg/formResponse';
const FORM_ENTRY = 'entry.1035360603';

function researchUrl(it, tab) {
  const end = Date.now(), days = it.days || 90, start = end - days * 864e5;
  const p = new URLSearchParams({ marketplace: 'EBAY-US', keywords: it.query, dayRange: String(days),
    endDate: String(end), startDate: String(start), categoryId: String(it.categoryId || 0),
    offset: '0', limit: '50', tabName: tab, tz: 'America/New_York' });
  if (it.condition === 'used') p.set('conditionId', '3000');
  if (it.condition === 'new') p.set('conditionId', '1000');
  return 'https://www.ebay.com/sh/research?' + p.toString();
}
const mins = d => d.getHours()*60 + d.getMinutes();
function quietReason(plan, d = new Date()) {
  const m = mins(d);
  if (m >= plan.dayStart && m < DAY_END) return '';
  if (m >= plan.eveStart && m < plan.eveEnd) return '';
  if (m < plan.dayStart) return 'starts today about ' + hhmm(plan.dayStart);
  if (m < plan.eveStart) return 'evening round about ' + hhmm(plan.eveStart);
  return 'done for today, starts again tomorrow after 10am';
}
async function getPlan() {
  const s = await chrome.storage.local.get(['plan']);
  if (s.plan && s.plan.date === today()) return s.plan;
  const p = newPlan(); await chrome.storage.local.set({ plan: p }); return p;
}
const today = () => { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth()+1) + '-' + d.getDate(); };
const setStatus = status => chrome.storage.local.set({ status });
let tabId = null, winId = null;
async function loadIds() { if (tabId === null || winId === null) { const s = await chrome.storage.local.get(['jobTab', 'jobWin']); if (tabId === null && s.jobTab != null) tabId = s.jobTab; if (winId === null && s.jobWin != null) winId = s.jobWin; } }
const STUCK_MIN = 4;   // a look-up that takes longer than this is skipped so the day keeps going

async function report(row) {
  if (!FORM_POST || !FORM_ENTRY) return;
  try { await fetch(FORM_POST, { method: 'POST', mode: 'no-cors', body: new URLSearchParams({ [FORM_ENTRY]: JSON.stringify(row) }) }); } catch (e) {}
}
async function checkQueue(manual) {
  const s = await chrome.storage.local.get(['auto', 'running', 'doneIds', 'failedIds', 'day', 'cap', 'cur', 'queue', 'runSince']);
  if (s.running) {
    // Watchdog: if one look-up has hung (page never answered, or Chrome put the add-on to sleep mid-way), skip it and carry on.
    const since = (s.cur && s.cur.since) || s.runSince || 0;
    if (!since || Date.now() - since < STUCK_MIN * 60000) return;
    // v0.1.5: if we were only resting between "Check list now" look-ups and the wake-up got lost, just carry on (don't skip anything).
    if (s.cur && s.cur.id === 'wait') { await next(); return; }
    const it = (s.queue || [])[0];
    if (it) await finish({ id: it.id, sku: it.sku || '', item: it.item || '', batch: it.batch || '', query: it.query, condition: it.condition || '',
      days: it.days || 90, at: new Date().toISOString(), ok: false, fatal: false, step: (s.cur && s.cur.tab) || '', note: 'Look-up hung for ' + STUCK_MIN + ' minutes, skipped.' }, {});
    else { await chrome.storage.local.set({ running: false, cur: null, queue: [] }); await closeWindow(); }
    return;
  }
  if (!s.auto && !manual) return;
  const plan = await getPlan();
  if (!manual) {
    const why = quietReason(plan);
    if (why) { await setStatus('Auto is on. Waiting: ' + why + '.'); return; }
    if (Date.now() < (plan.nextAt || 0)) { await setStatus('Auto is on. Next look-up about ' + clock(plan.nextAt) + '.'); return; }
  }
  const cap = s.cap || DEFAULT_CAP;
  const day = (s.day && s.day.date === today()) ? s.day : { date: today(), n: 0 };
  const left = cap - day.n;
  if (left <= 0) { await setStatus(`Auto is on. Today's limit reached (${day.n} look-ups). More tomorrow.`); return; }
  let list = [];
  let bad = 0;
  for (const u of QUEUE_URLS) {
    try {
      const r = await fetch(u + '?t=' + Date.now(), { cache: 'no-store' });
      if (r.status === 404) continue;
      if (!r.ok) throw new Error('list ' + r.status);
      const j = await r.json(); list = list.concat(Array.isArray(j) ? j : (j.items || []));
    } catch (e) { bad++; }
  }
  if (bad === QUEUE_URLS.length) { await setStatus("Couldn't read the Terapeak lists. Will try again."); return; }
  const skip = new Set([...(s.doneIds || []), ...(s.failedIds || [])]);
  const q = list.filter(it => it.id && it.query && !skip.has(it.id)).slice(0, left);
  const stamp = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (!q.length) { await setStatus('Auto is on. No Terapeak look-ups waiting (checked ' + stamp + ').'); return; }
  await start(manual ? q : q.slice(0, 1), day, !manual);   // Auto does ONE look-up, then waits its random gap
}
async function start(q, day, auto) {
  await chrome.storage.local.set({ runSince: Date.now(), queue: q, running: true, auto_run: auto, day: day || { date: today(), n: 0 }, cur: null });
  await next();
}
const ensureAlarm = () => chrome.alarms.create('tpQueue', { periodInMinutes: CHECK_MIN });
chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'tpQueue') checkQueue(false); });

async function closeWindow() {
  await loadIds(); await chrome.storage.local.remove(['jobTab', 'jobWin']);
  if (winId !== null) { try { await chrome.windows.remove(winId); } catch (e) {} winId = null; tabId = null; }
}
async function openTab(url, msg) {
  await setStatus(msg);
  await loadIds();
  if (tabId !== null) { try { await chrome.tabs.update(tabId, { url }); return; } catch (e) { tabId = null; winId = null; } }
  // Its own window behind yours, so it never takes over the screen.
  const w = await chrome.windows.create({ url, focused: false, width: 1900, height: 1000 });
  winId = w.id; tabId = w.tabs[0].id;
  await chrome.storage.local.set({ jobTab: tabId, jobWin: winId });
}
async function next() {
  const s = await chrome.storage.local.get(['queue', 'running']);
  if (!s.running) return;
  const q = s.queue || [];
  if (!q.length) { await chrome.storage.local.set({ running: false, cur: null }); await closeWindow(); await setStatus('All Terapeak look-ups done.'); return; }
  const it = q[0];
  await chrome.storage.local.set({ cur: { id: it.id, tab: 'SOLD', sold: null, since: Date.now() } });
  await openTab(researchUrl(it, 'SOLD'), 'Terapeak sold: ' + (it.sku ? it.sku + ' ' : '') + it.query);
}
async function finish(row, sender) {
  const s = await chrome.storage.local.get(['queue', 'doneIds', 'failedIds', 'day', 'log', 'auto_run']);
  const q = (s.queue || []).filter(it => it.id !== row.id);
  const upd = { queue: q, cur: null, log: (s.log || []).concat([row]).slice(-300) };
  if (row.ok) {
    upd.doneIds = (s.doneIds || []).concat([row.id]).slice(-5000);
    const day = (s.day && s.day.date === today()) ? s.day : { date: today(), n: 0 };
    upd.day = { date: day.date, n: day.n + 1 };
  } else upd.failedIds = (s.failedIds || []).concat([row.id]).slice(-2000);
  await chrome.storage.local.set(upd);
  await report(row);
  if (!row.ok && row.fatal) {
    // Signed out, a "verify you're human" page, or the page layout changed: stop and turn Auto off.
    await chrome.storage.local.set({ running: false, auto: false }); await closeWindow();
    await setStatus('Stopped: ' + row.note + ' Auto is now OFF. Tap "Copy report".'); return;
  }
  if (s.auto_run) {
    // Human pacing: close the window, then wait 4-8 min, or take a longer break after a group of 7-10.
    await chrome.storage.local.set({ running: false, queue: [], cur: null }); await closeWindow();
    const plan = await getPlan();
    let gapMin;
    plan.inGroup = (plan.inGroup || 0) + 1;
    if (plan.inGroup >= plan.groupSize) {
      gapMin = plan.pauses ? rnd(30, 40) : rnd(25, 35);
      plan.pauses = (plan.pauses || 0) + 1; plan.inGroup = 0; plan.groupSize = Math.round(rnd(7, 10));
    } else gapMin = rnd(4, 8);
    plan.nextAt = Date.now() + Math.round(gapMin * 60000);
    await chrome.storage.local.set({ plan });
    await setStatus((row.ok ? 'Done: ' : 'Skipped: ') + (row.sku || row.query) + '. Next look-up about ' + clock(plan.nextAt) + (gapMin > 20 ? ' (break).' : '.'));
    return;
  }
  if (!q.length) { await next(); return; }
  const wait = GAP_MIN + Math.floor(Math.random() * (GAP_MAX - GAP_MIN));
  // v0.1.5: mark the rest so the hung-page watchdog doesn't skip the next item while we wait.
  await chrome.storage.local.set({ cur: { id: 'wait', tab: 'wait', since: Date.now() + wait * 1000 } });
  await setStatus((row.ok ? 'Done: ' : 'Skipped: ') + (row.sku || row.query) + '. Next in ' + wait + ' seconds…');
  const tid = (sender.tab && sender.tab.id) || tabId;
  try { await chrome.scripting.executeScript({ target: { tabId: tid }, args: [wait * 1000], func: ms => { setTimeout(() => chrome.runtime.sendMessage({ type: 'next' }), ms); } }); }
  catch (e) { await next(); }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg.type === 'checkNow') { await checkQueue(true); reply({}); return; }
    if (msg.type === 'tryOne') {
      const it = { id: 'try-' + Date.now(), query: msg.query, condition: msg.condition || '', sku: 'TRY' };
      await start([it], null, false); reply({}); return;
    }
    if (msg.type === 'setAuto') { await chrome.storage.local.set({ auto: !!msg.on }); ensureAlarm(); if (msg.on) await checkQueue(false); reply({}); return; }
    if (msg.type === 'setStatus') { await setStatus(msg.text); reply({}); return; }
    if (msg.type === 'getJob') {
      const s = await chrome.storage.local.get(['queue', 'running', 'cur']);
      const it = s.running && (s.queue || [])[0];
      await loadIds();
      if (!it || !s.cur || s.cur.id !== it.id || !sender.tab || sender.tab.id !== tabId) { reply({ job: null }); return; }
      reply({ job: it, tab: s.cur.tab }); return;
    }
    if (msg.type === 'page') {
      const s = await chrome.storage.local.get(['queue', 'cur']);
      const it = (s.queue || [])[0];
      if (!it || !s.cur || s.cur.id !== it.id) { reply({}); return; }
      const base = { id: it.id, sku: it.sku || '', item: it.item || '', batch: it.batch || '', query: it.query,
        condition: it.condition || '', days: it.days || 90, at: new Date().toISOString() };
      if (!msg.ok) { await finish({ ...base, ok: false, fatal: !!msg.fatal, step: s.cur.tab, note: msg.note }, sender); reply({}); return; }
      if (s.cur.tab === 'SOLD') {
        await chrome.storage.local.set({ cur: { id: it.id, tab: 'ACTIVE', sold: msg.data, since: (s.cur && s.cur.since) || Date.now() } });
        await openTab(researchUrl(it, 'ACTIVE'), 'Terapeak active: ' + (it.sku ? it.sku + ' ' : '') + it.query);
        reply({}); return;
      }
      const sold = s.cur.sold || {}, act = msg.data || {};
      const ps = (sold.rows || []).map(r => parseFloat(String(r.price).replace(/[$,]/g, ''))).filter(n => n > 0).sort((a, b) => a - b);
      const median = ps.length ? (ps.length % 2 ? ps[(ps.length - 1) / 2] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2) : null;
      const num = v => parseFloat(String(v || '').replace(/[^\d.]/g, '')) || 0;
      const sm = sold.metrics || {};
      // If Total sold didn't show, estimate it: eBay's sell-through = sold / active listings.
      // Terapeak has no Total sold box: add up each sold listing's own Total sold column (page 1, up to 50 listings).
      if (!sm.totalSold && sold.qtySum) sm.totalSold = String(sold.qtySum) + (sold.qtyRows >= 50 ? '+' : '');
      const soldEstimate = (!sm.totalSold && sm.sellThrough && (act.metrics || {}).totalActive)
        ? Math.round(num(sm.sellThrough) / 100 * num(act.metrics.totalActive)) : null;
      const row = { ...base, ok: true, sold: sm, soldEstimate, soldMedianTop: median, active: act.metrics || {}, soldListings: sold.rows || [],
        activeListings: (act.rows || []).slice(0, 5), url: researchUrl(it, 'SOLD') };
      await finish(row, sender); reply({}); return;
    }
    if (msg.type === 'next') { if (sender.tab) { tabId = sender.tab.id; await chrome.storage.local.set({ jobTab: tabId }); } await next(); reply({}); return; }
  })();
  return true;
});
