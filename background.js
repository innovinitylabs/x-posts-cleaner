importScripts("parser.js");
const KEY = "cleanerState";
const DEFAULTS = { status: "idle", queue: [], index: 0, logs: [], counts: { done: 0, unliked: 0, repostsUndone: 0, deleted: 0, skipped: 0, errors: 0 }, dryRun: true, actions: { unlike: true, undoRepost: true, deleteOwn: true }, username: "", configVersion: 2, minDelay: 30, maxDelay: 90, tabId: null, runToken: 0, processing: false, mode: "archive", reuseSameTab: true, loadedSeen: [], loadedDiscovered: [], loadedStats: { processed: 0, total: 0, deleted: 0, unliked: 0, repostsUndone: 0, skipped: 0, errors: 0 } };
async function getState() { const x = await chrome.storage.local.get(KEY); const stored = x[KEY] || {}; const state = { ...DEFAULTS, ...stored }; if (!stored.configVersion) { state.username = ""; state.configVersion = 2; await chrome.storage.local.set({ [KEY]: state }); } return state; }
async function save(s) { await chrome.storage.local.set({ [KEY]: s }); }
function addLog(s, msg) { s.logs = [...(s.logs || []), { at: new Date().toLocaleString(), message: msg }].slice(-400); }
async function broadcast() { const s = await getState(); chrome.runtime.sendMessage({ type: "STATE", state: s }).catch(() => {}); }
function delaySeconds(s) { return Math.floor(Number(s.minDelay || 30) + Math.random() * (Number(s.maxDelay || 90) - Number(s.minDelay || 30) + 1)); }
async function openCurrent(s) {
  if (s.status !== "running") return;
  if (s.index >= s.queue.length) { s.status = "complete"; addLog(s, "Queue complete."); await save(s); await broadcast(); return; }
  const item = s.queue[s.index]; s.processing = false;
  const url = `https://x.com/${encodeURIComponent(s.username)}/status/${item.id}`;
  try {
    if (s.tabId && await chrome.tabs.get(s.tabId).catch(() => null)) await chrome.tabs.update(s.tabId, { url, active: true });
    else { const tab = await chrome.tabs.create({ url, active: true }); s.tabId = tab.id; await save(s); }
    addLog(s, `Opening ${item.kind === "like" ? "liked post" : "archived post"} ${item.id} (${s.index + 1}/${s.queue.length}).`);
    await save(s); await broadcast();
  } catch (e) { s.status = "error"; addLog(s, `Could not open post: ${e.message}`); await save(s); await broadcast(); }
}
chrome.runtime.onMessage.addListener((m, sender, respond) => {
  (async () => {
    let s = await getState();
    if (m.type === "GET_STATE") { respond(s); return; }
    if (m.type === "CLEAR_LOGS") { s.logs = []; await save(s); respond({ ok: true }); await broadcast(); return; }
    if (m.type === "IMPORT") {
      try {
        const rows = ArchiveParser.parseArchiveText(m.text, m.kind);
        const merged = new Map((s.queue || []).map(x => [x.id, x])); rows.forEach(x => merged.set(x.id, x));
        s.queue = [...merged.values()]; s.index = 0; s.status = "idle"; s.counts = { ...DEFAULTS.counts }; addLog(s, `Imported ${rows.length.toLocaleString()} unique ${m.kind === "like" ? "likes" : "tweets"}; queue has ${s.queue.length.toLocaleString()} items.`); await save(s); respond({ ok: true, count: rows.length, total: s.queue.length }); await broadcast();
      } catch (e) { respond({ ok: false, error: e.message }); } return;
    }
    if (m.type === "START") {
      if (s.status === "running") { respond({ ok: false, error: "Pause or stop the current run first." }); return; }
      if (!s.queue.length) { respond({ ok: false, error: "Import tweets.js or like.js first." }); return; }
      if (!/^\w{1,15}$/.test(m.username || "")) { respond({ ok: false, error: "Enter your X username without @." }); return; }
      s.username = m.username; s.dryRun = m.dryRun !== false; s.actions = m.actions || DEFAULTS.actions; s.mode = "archive"; s.reuseSameTab = m.reuseSameTab !== false;
      if (s.reuseSameTab) { const target = await chrome.tabs.get(m.reuseTabId).catch(() => null); if (!target || !/^https:\/\/(www\.)?(x|twitter)\.com\//i.test(target.url || "")) { respond({ ok: false, error: "For same-tab mode, open X in the tab you want to use, then start again. Choose new-tab mode otherwise." }); return; } s.tabId = target.id; } else { s.tabId = null; }
      s.minDelay = Math.max(30, Number(m.minDelay) || 30); s.maxDelay = Math.max(s.minDelay, Number(m.maxDelay) || s.minDelay);
      if (s.status === "complete" || s.status === "idle" || s.status === "stopped" || s.status === "error") { s.index = 0; s.counts = { ...DEFAULTS.counts }; }
      s.status = "running"; s.runToken++; addLog(s, s.dryRun ? "Started in dry-run mode. No changes will be made." : "Live mode started. Actions use X's visible controls."); await save(s); respond({ ok: true }); await openCurrent(s); return;
    }
    if (m.type === "START_LOADED") {
      if (!/^\w{1,15}$/.test(m.username || "")) { respond({ ok: false, error: "Enter your X username without @." }); return; }
      if (s.status === "running") { respond({ ok: false, error: "Pause or stop the current run first." }); return; }
      const tab = await chrome.tabs.get(m.tabId).catch(() => null);
      if (!tab || !/^https:\/\/(www\.)?(x|twitter)\.com\//i.test(tab.url || "")) { respond({ ok: false, error: "Open X on the page whose loaded posts you want to clean." }); return; }
      s.mode = "loaded"; s.username = m.username; s.tabId = tab.id; s.dryRun = m.dryRun !== false; s.actions = m.actions || DEFAULTS.actions;
      s.minDelay = Math.max(30, Number(m.minDelay) || 30); s.maxDelay = Math.max(s.minDelay, Number(m.maxDelay) || s.minDelay);
      s.loadedSeen = []; s.loadedDiscovered = []; s.loadedStats = { ...DEFAULTS.loadedStats }; s.status = "running"; s.runToken++;
      addLog(s, s.dryRun ? "Started dry-run scan of posts currently loaded on this X page." : "Started live cleanup of posts currently loaded on this X page."); await save(s); respond({ ok: true });
      await chrome.tabs.sendMessage(tab.id, { type: "CLEAN_LOADED", username: s.username, dryRun: s.dryRun, actions: s.actions, minDelay: s.minDelay, maxDelay: s.maxDelay, seen: s.loadedSeen, discovered: s.loadedDiscovered, runToken: s.runToken }).catch(async () => { s.status = "halted"; addLog(s, "Could not reach the X page. Reload the extension or page, then resume."); await save(s); await broadcast(); });
      await broadcast(); return;
    }
    if (m.type === "LOADED_TOTAL") { if (s.mode === "loaded" && m.runToken === s.runToken) { s.loadedStats.total = Math.max(s.loadedStats.total || 0, m.total || 0); await save(s); await broadcast(); } return; }
    if (m.type === "LOADED_ITEM") {
      if (s.mode !== "loaded" || !sender.tab || sender.tab.id !== s.tabId || m.runToken !== s.runToken || ["stopped", "complete"].includes(s.status)) return;
      const result = m.result || {};
      addLog(s, result.message || `Processed loaded post ${m.itemId}.`);
      for (const k of ["deleted", "unliked", "repostUndone", "skipped", "errors"]) if (result[k]) s.loadedStats[k === "repostUndone" ? "repostsUndone" : k] += result[k];
      if (result.challenge || result.rateLimited || result.errors) { if (s.status === "running") s.status = "halted"; await save(s); await broadcast(); return; }
      if (!result.cancelled && m.itemId && !s.loadedSeen.includes(m.itemId)) s.loadedSeen.push(m.itemId);
      if (m.itemId && !s.loadedDiscovered.includes(m.itemId)) s.loadedDiscovered.push(m.itemId);
      s.loadedStats.total = Math.max(s.loadedStats.total || 0, s.loadedDiscovered.length);
      s.loadedStats.processed = s.loadedSeen.length;
      await save(s); await broadcast(); return;
    }
    if (m.type === "LOADED_DONE") { if (s.mode === "loaded" && m.runToken === s.runToken && s.status === "running") { s.status = "complete"; addLog(s, `Loaded-page scan finished: ${s.loadedStats.processed} of ${s.loadedStats.total} items reviewed.`); await save(s); await broadcast(); } return; }
    if (m.type === "PAUSE") { if (s.status === "running") { if (s.tabId) chrome.tabs.sendMessage(s.tabId, { type: "CANCEL" }).catch(() => {}); if (s.mode !== "loaded") s.runToken++; s.processing = false; s.status = "paused"; await chrome.alarms.clear("nextItem"); addLog(s, "Paused."); await save(s); } respond({ ok: true }); await broadcast(); return; }
    if (m.type === "RESUME") {
      if (s.status === "paused" || s.status === "halted") {
        const wasHalted = s.status === "halted"; s.status = "running"; addLog(s, "Resumed.");
        if (wasHalted) { s.pageReady = false; s.processing = false; }
        if (s.mode === "loaded") s.runToken++;
        await save(s);
        if (s.mode === "loaded") { const tab = await chrome.tabs.get(s.tabId).catch(() => null); if (!tab) { s.status = "halted"; addLog(s, "The X tab is no longer available."); await save(s); } else await chrome.tabs.sendMessage(tab.id, { type: "CLEAN_LOADED", username: s.username, dryRun: s.dryRun, actions: s.actions, minDelay: s.minDelay, maxDelay: s.maxDelay, seen: s.loadedSeen, discovered: s.loadedDiscovered, runToken: s.runToken }).catch(() => {}); }
        else if (wasHalted) await openCurrent(s);
        else if (s.waitingUntil && s.waitingUntil > Date.now()) chrome.alarms.create("nextItem", { when: s.waitingUntil });
        else if (s.pageReady) await processPage(s); else await openCurrent(s);
      }
      respond({ ok: true }); await broadcast(); return;
    }
    if (m.type === "STOP") { if (s.tabId) chrome.tabs.sendMessage(s.tabId, { type: "CANCEL" }).catch(() => {}); if (s.mode !== "loaded") s.runToken++; s.processing = false; s.status = "stopped"; s.waitingUntil = null; s.pageReady = false; await chrome.alarms.clear("nextItem"); addLog(s, "Stopped by user; queue position saved."); await save(s); respond({ ok: true }); await broadcast(); return; }
    if (m.type === "PAGE_READY") { if (s.status !== "running" || !sender.tab || sender.tab.id !== s.tabId) return; await processPage(s); return; }
    if (m.type === "ITEM_RESULT") {
      if (s.status !== "running" || !sender.tab || sender.tab.id !== s.tabId || m.itemId !== s.queue[s.index]?.id || m.runToken !== s.runToken) return;
      s.processing = false;
      const result = m.result || {}; addLog(s, result.message || "Item processed.");
      if (result.errors) { s.counts.errors += result.errors; s.status = "halted"; addLog(s, "Stopped for review because the page action could not be verified safely. The current queue position is retained."); await save(s); await broadcast(); return; }
      if (result.challenge || result.rateLimited) { s.status = "halted"; addLog(s, "Stopped because X displayed a rate limit or security challenge. Resolve it manually in X, then review and resume."); await save(s); await broadcast(); return; }
      for (const k of ["unliked", "repostUndone", "deleted", "skipped", "errors"]) if (result[k]) s.counts[k === "repostUndone" ? "repostsUndone" : k] += result[k];
      s.counts.done++; s.index++; s.pageReady = false;
      if (s.index >= s.queue.length) { s.status = "complete"; addLog(s, "Queue complete."); await save(s); await broadcast(); return; }
      let wait = delaySeconds(s); if (s.counts.done % 50 === 0) { const breakSeconds = 300 + Math.floor(Math.random() * 601); wait += breakSeconds; addLog(s, `Scheduled a longer break of about ${Math.ceil(breakSeconds / 60)} minutes after 50 completed posts.`); } s.waitingUntil = Date.now() + wait * 1000; addLog(s, `Waiting about ${Math.ceil((s.waitingUntil - Date.now()) / 1000)} seconds before the next post.`); await save(s); chrome.alarms.create("nextItem", { when: s.waitingUntil }); await broadcast();
    }
  })().catch(e => { getState().then(async s => { s.status = "error"; addLog(s, `Extension error: ${e.message}`); await save(s); await broadcast(); }); });
  return true;
});
async function processPage(s) {
  if (s.status !== "running" || s.processing) return;
  s.processing = true; s.runToken++; const token = s.runToken; await save(s);
  try { const tab = await chrome.tabs.get(s.tabId); await chrome.tabs.sendMessage(tab.id, { type: "PROCESS", item: s.queue[s.index], username: s.username, dryRun: s.dryRun, actions: s.actions, runToken: token }); }
  catch { s.processing = false; s.status = "halted"; addLog(s, "Could not read the X page. Reload the page and resume, or stop the run."); await save(s); await broadcast(); }
}
chrome.tabs.onUpdated.addListener(async (id, info, tab) => { if (info.status !== "complete") return; const s = await getState(); if (s.status === "running" && id === s.tabId && /\/(status|i\/web\/status)\//.test(tab.url || "")) { s.pageReady = true; await save(s); await chrome.tabs.sendMessage(id, { type: "CHECK_PAGE" }).catch(() => {}); } });
chrome.alarms.onAlarm.addListener(async a => { if (a.name !== "nextItem") return; const s = await getState(); if (s.status === "running") { s.waitingUntil = null; s.pageReady = false; await save(s); await openCurrent(s); } });

chrome.runtime.onStartup.addListener(() => { getState().then(async s => { if (s.status === "running") { s.status = "paused"; s.processing = false; addLog(s, "Browser restarted. Queue was saved and is paused; review the X tab, then resume."); await save(s); await broadcast(); } }); });
