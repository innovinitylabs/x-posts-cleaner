importScripts("parser.js");

const KEY = "cleanerState";
const HISTORY_KEY = "cleanerDoneHistory";
const DONE_GONE = 1;
const DONE_UNLIKED = 2;
const DONE_UNREPOSTED = 4;
const DONE_NO_DELETE = 8;

const DEFAULTS = {
  status: "idle",
  queue: [],
  index: 0,
  logs: [],
  counts: { done: 0, acted: 0, unliked: 0, repostsUndone: 0, deleted: 0, skipped: 0, remembered: 0, errors: 0 },
  dryRun: true,
  actions: { unlike: true, undoRepost: true, deleteOwn: true },
  username: "",
  configVersion: 6,
  minDelay: 30,
  maxDelay: 90,
  archivePrefs: { includeArchiveReposts: true, unlike: true, undoRepost: true, deleteOwn: true, cleanAllOnPage: false, reuseSameTab: true, minDelay: 30, maxDelay: 90 },
  timelinePrefs: { unlikePosts: false, deleteTweets: true, deleteReposts: true, deleteBefore: "", deleteAfter: "", protectedKeywords: "", keywordMatchType: "partial", replyMode: "all", protectReposts: false, minDelay: 30, maxDelay: 90 },
  tabId: null,
  runToken: 0,
  processing: false,
  pageReady: false,
  waitingUntil: null,
  consecutiveTransient: 0,
  consecutiveRateLimits: 0,
  mode: "archive",
  reuseSameTab: true,
  pausedArchive: null,
  loadedSeen: [],
  loadedDiscovered: [],
  loadedStats: { processed: 0, total: 0, deleted: 0, unliked: 0, repostsUndone: 0, skipped: 0, errors: 0 }
};

let historyCache = null;
let lockChain = Promise.resolve();
let shortWaitTimer = null;

function clearWaitTimers() {
  if (shortWaitTimer) { clearTimeout(shortWaitTimer); shortWaitTimer = null; }
  return chrome.alarms.clear("nextItem");
}

function serialized(fn) {
  const next = lockChain.then(fn, fn);
  lockChain = next.catch(() => {});
  return next;
}

function userKey(username) {
  return String(username || "").trim().replace(/^@/, "").toLowerCase();
}

function neededMaskForActions(actions) {
  const a = actions || {};
  return (a.unlike ? DONE_UNLIKED : 0) | (a.undoRepost ? DONE_UNREPOSTED : 0) | (a.deleteOwn ? DONE_NO_DELETE : 0);
}

function isMaskSatisfied(mask, neededMask) {
  if (!mask) return false;
  if ((mask & DONE_GONE) !== 0) return true;
  return neededMask !== 0 && (mask & neededMask) === neededMask;
}

function maskFromArchiveResult(result) {
  if (!result || result.cancelled || result.errors || result.challenge || result.rateLimited || result.transient) return 0;
  if (result.deleted || result.unavailable || result.verified?.gone) return DONE_GONE;
  const v = result.verified;
  if (!v) return 0;
  return (v.unliked ? DONE_UNLIKED : 0) | (v.unreposted ? DONE_UNREPOSTED : 0) | (v.noDelete ? DONE_NO_DELETE : 0);
}

function maskFromLoadedResult(result) {
  if (!result || result.cancelled || result.errors || result.challenge || result.rateLimited) return 0;
  if (result.deleted) return DONE_GONE;
  return (result.unliked ? DONE_UNLIKED : 0) | (result.repostUndone ? DONE_UNREPOSTED : 0);
}

async function getHistory() {
  if (historyCache) return historyCache;
  const x = await chrome.storage.local.get(HISTORY_KEY);
  const raw = x[HISTORY_KEY];
  historyCache = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return historyCache;
}

async function saveHistory(h) {
  historyCache = h;
  await chrome.storage.local.set({ [HISTORY_KEY]: h });
}

async function recordItemMask(username, itemId, addMask) {
  const uk = userKey(username);
  if (!uk || !itemId || !addMask) return false;
  const h = await getHistory();
  const userMap = h[uk] || (h[uk] = {});
  const prev = Number(userMap[itemId] || 0);
  const next = prev | addMask;
  if (next === prev) return false;
  userMap[itemId] = next;
  await saveHistory(h);
  return true;
}

function skipRememberedItems(s, h) {
  const uk = userKey(s.username);
  const userMap = uk ? (h[uk] || {}) : {};
  const needed = neededMaskForActions(s.actions);
  let skipped = 0;
  while (s.index < s.queue.length) {
    const item = s.queue[s.index];
    const mask = Number(userMap[item?.id] || 0);
    if (!isMaskSatisfied(mask, needed)) break;
    s.index++;
    skipped++;
  }
  if (skipped > 0) {
    s.counts.remembered = (s.counts.remembered || 0) + skipped;
  }
  return skipped;
}

function publicState(s, h) {
  const queue = s.queue || [];
  const uk = userKey(s.username);
  const userMap = uk ? (h[uk] || {}) : {};
  const activeActions = s.status === "running" && s.mode === "archive"
    ? s.actions
    : {
        unlike: s.archivePrefs?.unlike !== false,
        undoRepost: s.archivePrefs?.undoRepost !== false,
        deleteOwn: s.archivePrefs?.deleteOwn !== false
      };
  const needed = neededMaskForActions(activeActions);
  let tweetCount = 0;
  let likeCount = 0;
  let archiveRepostCount = 0;
  let rememberedInQueue = 0;
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (item.kind === "like") likeCount++;
    else tweetCount++;
    if (item.archiveRepost) archiveRepostCount++;
    if (isMaskSatisfied(Number(userMap[item.id] || 0), needed)) rememberedInQueue++;
  }
  let rememberedAllTotal = 0;
  for (const map of Object.values(h)) {
    if (map && typeof map === "object") rememberedAllTotal += Object.keys(map).length;
  }
  const { queue: _omittedQueue, ...rest } = s;
  return {
    ...rest,
    queueLength: queue.length,
    queueCounts: { tweet: tweetCount, like: likeCount, archiveRepost: archiveRepostCount },
    rememberedInQueue,
    rememberedUserTotal: Object.keys(userMap).length,
    rememberedAllTotal
  };
}

async function getState() {
  const x = await chrome.storage.local.get(KEY);
  const stored = x[KEY] || {};
  const state = { ...DEFAULTS, ...stored };
  const version = Number(stored.configVersion || 0);
  if (version < 2) state.username = "";
  state.archivePrefs = { ...DEFAULTS.archivePrefs, ...(stored.archivePrefs || {}) };
  state.timelinePrefs = { ...DEFAULTS.timelinePrefs, ...(stored.timelinePrefs || {}) };
  state.counts = { ...DEFAULTS.counts, ...(stored.counts || {}) };
  state.loadedStats = { ...DEFAULTS.loadedStats, ...(stored.loadedStats || {}) };
  if (version < 3) {
    const minDelay = Math.max(30, Number(stored.minDelay) || 30), maxDelay = Math.max(minDelay, Number(stored.maxDelay) || 90);
    state.archivePrefs.minDelay = minDelay; state.archivePrefs.maxDelay = maxDelay;
    state.timelinePrefs.minDelay = minDelay; state.timelinePrefs.maxDelay = maxDelay;
    state.configVersion = 3; await chrome.storage.local.set({ [KEY]: state });
  }
  if (version < 4) {
    state.timelinePrefs.unlikePosts = false;
    state.configVersion = 4; await chrome.storage.local.set({ [KEY]: state });
  }
  if (version < 5) {
    state.archivePrefs.includeArchiveReposts = true;
    state.configVersion = 5; await chrome.storage.local.set({ [KEY]: state });
  }
  if (version < 6) {
    state.consecutiveTransient = 0;
    state.configVersion = 6; await chrome.storage.local.set({ [KEY]: state });
  }
  return state;
}

function syncActiveRunSettings(s) {
  if (s.mode === "loaded") {
    s.actions = {
      unlike: !!s.timelinePrefs?.unlikePosts,
      undoRepost: !!s.timelinePrefs?.deleteReposts,
      deleteOwn: !!s.timelinePrefs?.deleteTweets
    };
    s.minDelay = Math.max(1, Number(s.timelinePrefs?.minDelay) || 30);
    s.maxDelay = Math.max(s.minDelay, Number(s.timelinePrefs?.maxDelay) || 90);
  } else {
    s.actions = {
      unlike: s.archivePrefs?.unlike !== false,
      undoRepost: s.archivePrefs?.undoRepost !== false,
      deleteOwn: s.archivePrefs?.deleteOwn !== false
    };
    s.reuseSameTab = s.archivePrefs?.reuseSameTab !== false;
    s.minDelay = Math.max(1, Number(s.archivePrefs?.minDelay) || 30);
    s.maxDelay = Math.max(s.minDelay, Number(s.archivePrefs?.maxDelay) || 90);
  }
}

function rateLimitWaitMs(s, result) {
  const retryAfter = Number(result?.retryAfterMs) || 0;
  if (retryAfter > 0) return Math.min(900000, Math.max(60000, retryAfter));
  const step = Math.min(2, Math.max(0, (s.consecutiveRateLimits || 1) - 1));
  return Math.min(900000, 300000 * Math.pow(2, step));
}

async function applyExtraResults(s, h, extraResults) {
  if (!Array.isArray(extraResults) || !extraResults.length) return;
  for (const entry of extraResults) {
    const extra = entry?.result;
    if (!extra) continue;
    if (extra.message) addLog(s, `[Page] ${extra.message}`);
    if (!s.dryRun && entry.id) {
      const addMask = maskFromArchiveResult(extra);
      if (addMask) await recordItemMask(s.username, entry.id, addMask);
    }
    for (const k of ["unliked", "repostUndone", "deleted", "errors"]) {
      if (extra[k]) s.counts[k === "repostUndone" ? "repostsUndone" : k] += extra[k];
    }
    if (extra.unliked || extra.repostUndone || extra.deleted) {
      s.counts.acted = (s.counts.acted || 0) + 1;
    }
  }
}

async function save(s) { await chrome.storage.local.set({ [KEY]: s }); }
function addLog(s, msg) { s.logs = [...(s.logs || []), { at: new Date().toLocaleString(), message: msg }].slice(-400); }

async function broadcast(s, h) {
  const state = s || await getState();
  const history = h || await getHistory();
  chrome.runtime.sendMessage({ type: "STATE", state: publicState(state, history) }).catch(() => {});
}

function delaySeconds(s) { return Math.floor(Number(s.minDelay || 30) + Math.random() * (Number(s.maxDelay || 90) - Number(s.minDelay || 30) + 1)); }

async function scheduleArchiveWait(s, delayMs, h) {
  await clearWaitTimers();
  await chrome.alarms.create("nextItem", { when: s.waitingUntil });
  if (delayMs < 30000) {
    const token = s.runToken;
    shortWaitTimer = setTimeout(() => {
      shortWaitTimer = null;
      serialized(async () => {
        const cur = await getState();
        const hist = await getHistory();
        if (cur.status === "running" && cur.mode === "archive" && cur.runToken === token && cur.waitingUntil) {
          cur.waitingUntil = null;
          cur.pageReady = false;
          await save(cur);
          await openCurrent(cur, hist);
        }
      });
    }, Math.max(0, delayMs));
  }
  await broadcast(s, h);
}

async function openCurrent(s, h) {
  if (s.status !== "running") return;
  const skipped = skipRememberedItems(s, h);
  if (skipped >= 2) addLog(s, `Skipped ${skipped.toLocaleString()} already-done items from saved history.`);
  if (s.index >= s.queue.length) {
    s.status = "complete";
    s.processing = false;
    s.pageReady = false;
    s.waitingUntil = null;
    addLog(s, "Queue complete.");
    await save(s);
    await broadcast(s, h);
    return;
  }
  const item = s.queue[s.index];
  s.processing = false;
  s.pageReady = false;
  s.waitingUntil = null;
  await save(s);
  const url = `https://x.com/${encodeURIComponent(s.username)}/status/${item.id}`;
  try {
    if (s.tabId && await chrome.tabs.get(s.tabId).catch(() => null)) await chrome.tabs.update(s.tabId, { url, active: true });
    else { const tab = await chrome.tabs.create({ url, active: true }); s.tabId = tab.id; await save(s); }
    addLog(s, `Opening ${item.kind === "like" ? "liked post" : "archived post"} ${item.id} (${s.index + 1}/${s.queue.length}).`);
    await save(s);
    await broadcast(s, h);
  } catch (e) {
    s.status = "error";
    addLog(s, `Could not open post: ${e.message}`);
    await save(s);
    await broadcast(s, h);
  }
}

async function applyImport(s, h, parsed, kind, includeArchiveReposts) {
  const rows = kind === "tweet" && includeArchiveReposts === false
    ? parsed.filter(item => !item.archiveRepost)
    : parsed;
  // Re-importing a file replaces that file's prior contribution. This
  // lets the user switch the RT filter without retaining stale reposts.
  const merged = new Map((s.queue || []).filter(item => item.kind !== kind).map(x => [x.id, x]));
  rows.forEach(x => merged.set(x.id, { id: String(x.id), kind: x.kind || kind, archiveRepost: !!x.archiveRepost }));
  s.queue = [...merged.values()];
  s.index = 0;
  s.status = "idle";
  s.mode = "archive";
  s.pausedArchive = null;
  s.waitingUntil = null;
  s.pageReady = false;
  s.processing = false;
  s.consecutiveTransient = 0;
  s.counts = { ...DEFAULTS.counts };
  await chrome.alarms.clear("nextItem");
  const omitted = parsed.length - rows.length;
  const view = publicState(s, h);
  const doneNote = view.rememberedInQueue
    ? `; ${view.rememberedInQueue.toLocaleString()} already remembered done for @${userKey(s.username)}`
    : "";
  addLog(s, `Imported ${rows.length.toLocaleString()} ${kind === "like" ? "likes" : "tweets"}${omitted ? `; omitted ${omitted.toLocaleString()} archive repost entries` : ""}. Queue has ${s.queue.length.toLocaleString()} items${doneNote}.`);
  await save(s);
  await broadcast(s, h);
  return {
    ok: true,
    count: rows.length,
    omitted,
    total: s.queue.length,
    rememberedInQueue: view.rememberedInQueue
  };
}

chrome.runtime.onMessage.addListener((m, sender, respond) => {
  let replied = false;
  const reply = value => { if (!replied) { replied = true; respond(value); } };
  serialized(async () => {
    let s = await getState();
    let h = await getHistory();
    if (m.type === "GET_STATE") { reply(publicState(s, h)); return; }
    if (m.type === "IS_ACTIVE_TAB") { reply({ active: s.status === "running" && !!sender.tab && sender.tab.id === s.tabId }); return; }
    if (m.type === "SAVE_PREFS") {
      if (typeof m.username === "string") s.username = m.username.trim().replace(/^@/, "");
      if (typeof m.dryRun === "boolean") s.dryRun = m.dryRun;
      s.archivePrefs = { ...s.archivePrefs, ...(m.archivePrefs || {}) };
      s.timelinePrefs = { ...s.timelinePrefs, ...(m.timelinePrefs || {}) };
      if (s.status !== "running") {
        syncActiveRunSettings(s);
        if (s.pausedArchive) {
          s.pausedArchive = {
            ...s.pausedArchive,
            username: s.username,
            dryRun: s.dryRun,
            minDelay: Math.max(1, Number(s.archivePrefs.minDelay) || 30),
            maxDelay: Math.max(Math.max(1, Number(s.archivePrefs.minDelay) || 30), Number(s.archivePrefs.maxDelay) || 90),
            actions: {
              unlike: s.archivePrefs.unlike !== false,
              undoRepost: s.archivePrefs.undoRepost !== false,
              deleteOwn: s.archivePrefs.deleteOwn !== false
            },
            reuseSameTab: s.archivePrefs.reuseSameTab !== false
          };
        }
      }
      await save(s);
      const view = publicState(s, h);
      reply({ ok: true, state: view });
      await broadcast(s, h);
      return;
    }
    if (m.type === "SKIP_REPOSTS") {
      if (s.status === "running") { reply({ ok: false, error: "Pause or stop the current run before skipping reposts." }); return; }
      const queue = s.queue || [];
      let removedTotal = 0;
      let removedBeforeIndex = 0;
      const filtered = [];
      for (let i = 0; i < queue.length; i++) {
        if (queue[i]?.archiveRepost) {
          removedTotal++;
          if (i < s.index) removedBeforeIndex++;
        } else {
          filtered.push(queue[i]);
        }
      }
      if (!removedTotal) { reply({ ok: false, error: "No archive repost entries are in the current queue." }); return; }
      s.queue = filtered;
      s.index = Math.max(0, Math.min(filtered.length, s.index - removedBeforeIndex));
      s.archivePrefs = { ...s.archivePrefs, includeArchiveReposts: false };
      if (s.mode === "archive" && s.index >= filtered.length && s.status !== "idle") {
        s.status = filtered.length === 0 ? "idle" : "complete";
        s.waitingUntil = null;
        s.pageReady = false;
        s.processing = false;
        await chrome.alarms.clear("nextItem");
      }
      addLog(s, `Skipped ${removedTotal.toLocaleString()} archive repost entr${removedTotal === 1 ? "y" : "ies"} from the queue (${filtered.length.toLocaleString()} remaining).`);
      await save(s);
      reply({ ok: true, removed: removedTotal, remaining: filtered.length });
      await broadcast(s, h);
      return;
    }
    if (m.type === "CLEAR_LOGS") { s.logs = []; await save(s); reply({ ok: true }); await broadcast(s, h); return; }
    if (m.type === "CLEAR_QUEUE") {
      if (s.status === "running") { reply({ ok: false, error: "Pause or stop the current run before clearing the queue." }); return; }
      s.queue = [];
      s.index = 0;
      s.counts = { ...DEFAULTS.counts };
      s.consecutiveTransient = 0;
      s.pausedArchive = null;
      if (s.mode === "archive") {
        s.status = "idle";
        s.waitingUntil = null;
        s.pageReady = false;
        s.processing = false;
        await chrome.alarms.clear("nextItem");
      }
      addLog(s, "Cleared archive queue (remembered done history kept).");
      await save(s);
      reply({ ok: true });
      await broadcast(s, h);
      return;
    }
    if (m.type === "CLEAR_HISTORY") {
      const uk = userKey(m.username ?? s.username);
      if (uk) {
        delete h[uk];
        addLog(s, `Cleared remembered done history for @${uk}.`);
      } else {
        h = {};
        addLog(s, "Cleared all remembered done history.");
      }
      await saveHistory(h);
      await save(s);
      reply({ ok: true });
      await broadcast(s, h);
      return;
    }
    if (m.type === "IMPORT") {
      try {
        const parsed = ArchiveParser.parseArchiveText(m.text, m.kind);
        reply(await applyImport(s, h, parsed, m.kind, m.includeArchiveReposts));
      } catch (e) { reply({ ok: false, error: e.message }); }
      return;
    }
    if (m.type === "IMPORT_PARSED") {
      try {
        if (!Array.isArray(m.records) || !m.records.length) throw new Error("No valid post IDs were found.");
        reply(await applyImport(s, h, m.records, m.kind, m.includeArchiveReposts));
      } catch (e) { reply({ ok: false, error: e.message }); }
      return;
    }
    if (m.type === "START") {
      if (s.mode === "loaded" && s.pausedArchive) { s.pausedArchive = null; }
      if (s.status === "running") { reply({ ok: false, error: "Pause or stop the current run first." }); return; }
      if (!s.queue.length) { reply({ ok: false, error: "Import tweets.js or like.js first." }); return; }
      if (!/^\w{1,15}$/.test(m.username || "")) { reply({ ok: false, error: "Enter your X username without @." }); return; }
      s.username = m.username;
      s.dryRun = m.dryRun !== false;
      s.archivePrefs = { ...s.archivePrefs, ...(m.archivePrefs || {}) };
      s.actions = { unlike: !!s.archivePrefs.unlike, undoRepost: !!s.archivePrefs.undoRepost, deleteOwn: !!s.archivePrefs.deleteOwn };
      if (!s.dryRun && !s.actions.unlike && !s.actions.undoRepost && !s.actions.deleteOwn) {
        reply({ ok: false, error: "Enable at least one action before starting live cleanup." });
        return;
      }
      s.mode = "archive";
      s.pausedArchive = null;
      s.reuseSameTab = s.archivePrefs.reuseSameTab !== false;
      if (s.reuseSameTab) {
        const target = await chrome.tabs.get(m.reuseTabId).catch(() => null);
        if (!target || !/^https:\/\/(www\.)?(x|twitter)\.com\//i.test(target.url || "")) {
          reply({ ok: false, error: "For same-tab mode, open X in the tab you want to use, then start again. Choose new-tab mode otherwise." });
          return;
        }
        s.tabId = target.id;
      } else {
        s.tabId = null;
      }
      s.minDelay = Math.max(1, Number(s.archivePrefs.minDelay) || 30);
      s.maxDelay = Math.max(s.minDelay, Number(s.archivePrefs.maxDelay) || 90);
      s.index = 0;
      s.counts = { ...DEFAULTS.counts };
      s.waitingUntil = null;
      s.pageReady = false;
      s.processing = false;
      s.consecutiveTransient = 0;
      await chrome.alarms.clear("nextItem");
      const skipped = skipRememberedItems(s, h);
      if (skipped > 0) addLog(s, `Skipped ${skipped.toLocaleString()} already-done item${skipped === 1 ? "" : "s"} from saved history.`);
      if (s.index >= s.queue.length) {
        s.status = "complete";
        addLog(s, `All ${s.queue.length.toLocaleString()} queued items are already done for @${s.username}.`);
        await save(s);
        reply({ ok: true });
        await broadcast(s, h);
        return;
      }
      s.status = "running";
      s.runToken++;
      addLog(s, s.dryRun ? "Started in dry-run mode. No changes will be made." : "Live mode started. Actions use X's visible controls.");
      await save(s);
      reply({ ok: true });
      await openCurrent(s, h);
      return;
    }
    if (m.type === "START_LOADED") {
      if (!/^\w{1,15}$/.test(m.username || "")) { reply({ ok: false, error: "Enter your X username without @." }); return; }
      if (s.status === "running") { reply({ ok: false, error: "Pause or stop the current run first." }); return; }
      const tab = await chrome.tabs.get(m.tabId).catch(() => null);
      if (!tab || !/^https:\/\/(www\.)?(x|twitter)\.com\//i.test(tab.url || "")) { reply({ ok: false, error: "Open X on the page whose loaded posts you want to clean." }); return; }
      s.mode = "loaded"; s.username = m.username; s.tabId = tab.id; s.dryRun = m.dryRun !== false; s.timelinePrefs = { ...s.timelinePrefs, ...(m.timelinePrefs || {}) }; s.actions = { unlike: !!s.timelinePrefs.unlikePosts, undoRepost: !!s.timelinePrefs.deleteReposts, deleteOwn: !!s.timelinePrefs.deleteTweets };
      s.minDelay = Math.max(1, Number(s.timelinePrefs.minDelay) || 30); s.maxDelay = Math.max(s.minDelay, Number(s.timelinePrefs.maxDelay) || 90);
      s.loadedSeen = []; s.loadedDiscovered = []; s.loadedStats = { ...DEFAULTS.loadedStats }; s.status = "running"; s.runToken++;
      addLog(s, s.dryRun ? "Started dry-run scan of posts currently loaded on this X page." : "Started live cleanup of posts currently loaded on this X page."); await save(s); reply({ ok: true });
      await chrome.tabs.sendMessage(tab.id, { type: "CLEAN_LOADED", username: s.username, dryRun: s.dryRun, actions: s.actions, minDelay: s.minDelay, maxDelay: s.maxDelay, seen: s.loadedSeen, discovered: s.loadedDiscovered, timelinePrefs: s.timelinePrefs, runToken: s.runToken }).catch(async () => { s.status = "halted"; addLog(s, "Could not reach the X page. Reload the extension or page, then resume."); await save(s); await broadcast(s, h); });
      await broadcast(s, h); return;
    }
    if (m.type === "LOADED_TOTAL") { if (s.mode === "loaded" && m.runToken === s.runToken) { s.loadedStats.total = Math.max(s.loadedStats.total || 0, m.total || 0); await save(s); await broadcast(s, h); } reply({ ok: true }); return; }
    if (m.type === "LOADED_ITEM") {
      if (s.mode !== "loaded" || !sender.tab || sender.tab.id !== s.tabId || m.runToken !== s.runToken || ["stopped", "complete"].includes(s.status)) { reply({ ok: false }); return; }
      const result = m.result || {};
      addLog(s, result.message || `Processed loaded post ${m.itemId}.`);
      for (const k of ["deleted", "unliked", "repostUndone", "skipped", "errors"]) if (result[k]) s.loadedStats[k === "repostUndone" ? "repostsUndone" : k] += result[k];
      if (result.challenge) { if (s.status === "running") s.status = "halted"; await save(s); await broadcast(s, h); reply({ ok: true }); return; }
      if (result.rateLimited) {
        s.consecutiveRateLimits = (s.consecutiveRateLimits || 0) + 1;
        const waitMs = rateLimitWaitMs(s, result);
        s.waitingUntil = Date.now() + waitMs;
        addLog(s, `Rate limit (429) detected. Auto-waiting about ${Math.ceil(waitMs / 60000)} minutes before resuming.`);
        await chrome.alarms.clear("nextLoadedRetry");
        await chrome.alarms.create("nextLoadedRetry", { when: s.waitingUntil });
        await save(s); await broadcast(s, h); reply({ ok: true }); return;
      }
      if (!result.cancelled) s.consecutiveRateLimits = 0;
      if (!s.dryRun && m.itemId) {
        const addMask = maskFromLoadedResult(result);
        if (addMask) await recordItemMask(s.username, m.itemId, addMask);
      }
      if (!result.cancelled && m.itemId && !s.loadedSeen.includes(m.itemId)) s.loadedSeen.push(m.itemId);
      if (m.itemId && !s.loadedDiscovered.includes(m.itemId)) s.loadedDiscovered.push(m.itemId);
      s.loadedStats.total = Math.max(s.loadedStats.total || 0, s.loadedDiscovered.length);
      s.loadedStats.processed = s.loadedSeen.length;
      await save(s); await broadcast(s, h); reply({ ok: true }); return;
    }
    if (m.type === "LOADED_DONE") { if (s.mode === "loaded" && m.runToken === s.runToken && s.status === "running") { s.status = "complete"; addLog(s, `Loaded-page scan finished: ${s.loadedStats.processed} of ${s.loadedStats.total} items reviewed.`); await save(s); await broadcast(s, h); } reply({ ok: true }); return; }
    if (m.type === "PAUSE") {
      if (s.status === "running") {
        if (s.mode === "archive") s.pausedArchive = { tabId: s.tabId, username: s.username, dryRun: s.dryRun, minDelay: s.minDelay, maxDelay: s.maxDelay, actions: s.actions, reuseSameTab: s.reuseSameTab };
        if (s.tabId) chrome.tabs.sendMessage(s.tabId, { type: "CANCEL" }).catch(() => {});
        if (s.mode !== "loaded") s.runToken++;
        s.processing = false;
        s.status = "paused";
        await chrome.alarms.clear("nextItem");
        await chrome.alarms.clear("nextLoadedRetry");
        addLog(s, "Paused.");
        await save(s);
      }
      reply({ ok: true });
      await broadcast(s, h);
      return;
    }
    if (m.type === "RESUME") {
      if (typeof m.username === "string") s.username = m.username.trim().replace(/^@/, "");
      if (typeof m.dryRun === "boolean") s.dryRun = m.dryRun;
      if (m.archivePrefs) s.archivePrefs = { ...s.archivePrefs, ...m.archivePrefs };
      if (m.timelinePrefs) s.timelinePrefs = { ...s.timelinePrefs, ...m.timelinePrefs };
      if (s.mode === "loaded" && s.pausedArchive && ["complete", "stopped"].includes(s.status)) {
        const p = s.pausedArchive;
        s.mode = "archive"; s.tabId = p.tabId; s.username = m.username ? s.username : p.username; s.dryRun = typeof m.dryRun === "boolean" ? s.dryRun : p.dryRun; s.minDelay = p.minDelay; s.maxDelay = p.maxDelay; s.actions = p.actions; s.reuseSameTab = p.reuseSameTab; s.waitingUntil = null; s.pageReady = false; s.processing = false; s.pausedArchive = null; s.status = "paused"; s.runToken++;
        await save(s);
      }
      const canResumeArchive = s.mode === "archive" && (s.status === "paused" || s.status === "halted" || (s.status === "stopped" && s.index < s.queue.length));
      const canResumeLoaded = s.mode === "loaded" && (s.status === "paused" || s.status === "halted");
      if (canResumeArchive || canResumeLoaded) {
        if (!/^\w{1,15}$/.test(s.username || "")) { reply({ ok: false, error: "Enter your X username without @." }); return; }
        syncActiveRunSettings(s);
        if (s.mode === "archive" && !s.dryRun && !s.actions.unlike && !s.actions.undoRepost && !s.actions.deleteOwn) {
          reply({ ok: false, error: "Enable at least one action before resuming live cleanup." });
          return;
        }
        if (s.mode === "archive" && s.reuseSameTab) {
          const existingTab = s.tabId ? await chrome.tabs.get(s.tabId).catch(() => null) : null;
          if (!existingTab || !/^https:\/\/(www\.)?(x|twitter)\.com\//i.test(existingTab.url || "")) {
            const candidate = m.reuseTabId ? await chrome.tabs.get(m.reuseTabId).catch(() => null) : null;
            if (!candidate || !/^https:\/\/(www\.)?(x|twitter)\.com\//i.test(candidate.url || "")) {
              reply({ ok: false, error: "For same-tab mode, open X in the tab you want to use, then resume." });
              return;
            }
            s.tabId = candidate.id;
          }
        } else if (s.mode === "archive" && !s.reuseSameTab && m.archivePrefs && s.pausedArchive?.reuseSameTab) {
          s.tabId = null;
        }
        const wasInterrupted = s.status === "halted" || s.status === "stopped";
        if (s.mode === "archive") {
          s.pausedArchive = null;
          const skipped = skipRememberedItems(s, h);
          if (skipped > 0) addLog(s, `Skipped ${skipped.toLocaleString()} already-done item${skipped === 1 ? "" : "s"} from saved history.`);
          if (s.index >= s.queue.length) {
            s.status = "complete"; s.waitingUntil = null; s.pageReady = false; s.processing = false;
            addLog(s, "Queue complete.");
            await save(s); reply({ ok: true }); await broadcast(s, h); return;
          }
        }
        if (s.waitingUntil && s.waitingUntil > Date.now()) {
          s.waitingUntil = Math.min(s.waitingUntil, Date.now() + s.maxDelay * 1000);
        }
        s.status = "running";
        s.consecutiveTransient = 0;
        addLog(s, `Resumed (${s.dryRun ? "dry run" : "live mode"}).`);
        if (wasInterrupted) { s.pageReady = false; s.processing = false; s.waitingUntil = null; }
        if (s.mode === "loaded") s.runToken++;
        await save(s);
        reply({ ok: true });
        if (s.mode === "loaded") {
          const tab = await chrome.tabs.get(s.tabId).catch(() => null);
          if (!tab) { s.status = "halted"; addLog(s, "The X tab is no longer available."); await save(s); }
          else await chrome.tabs.sendMessage(tab.id, { type: "CLEAN_LOADED", username: s.username, dryRun: s.dryRun, actions: s.actions, minDelay: s.minDelay, maxDelay: s.maxDelay, seen: s.loadedSeen, discovered: s.loadedDiscovered, timelinePrefs: s.timelinePrefs, runToken: s.runToken }).catch(() => {});
          await broadcast(s, h);
        } else if (wasInterrupted) {
          await openCurrent(s, h);
        } else if (s.waitingUntil && s.waitingUntil > Date.now()) {
          await scheduleArchiveWait(s, s.waitingUntil - Date.now(), h);
        } else if (s.pageReady) {
          await processPage(s, h);
        } else {
          await openCurrent(s, h);
        }
        return;
      }
      reply({ ok: true });
      await broadcast(s, h);
      return;
    }
    if (m.type === "STOP") {
      if (s.tabId) chrome.tabs.sendMessage(s.tabId, { type: "CANCEL" }).catch(() => {});
      if (s.mode !== "loaded") s.runToken++;
      s.processing = false;
      s.status = "stopped";
      if (s.mode === "archive") s.pausedArchive = null;
      s.waitingUntil = null;
      s.pageReady = false;
      await chrome.alarms.clear("nextItem");
      await chrome.alarms.clear("nextLoadedRetry");
      addLog(s, s.mode === "archive"
        ? `Stopped by user; queue position (${Math.min(s.index, s.queue.length).toLocaleString()} / ${s.queue.length.toLocaleString()}) saved.`
        : "Stopped by user.");
      await save(s);
      reply({ ok: true });
      await broadcast(s, h);
      return;
    }
    if (m.type === "NEXT_ITEM_READY") {
      if (s.mode !== "archive" || s.status !== "running" || !sender.tab || sender.tab.id !== s.tabId || m.runToken !== s.runToken || !s.waitingUntil) { reply({ ok: false }); return; }
      s.waitingUntil = null; s.pageReady = false; await chrome.alarms.clear("nextItem"); await save(s); reply({ ok: true }); await openCurrent(s, h); return;
    }
    if (m.type === "PAGE_READY") {
      if (s.mode !== "archive" || s.status !== "running" || s.waitingUntil || s.processing || !sender.tab || sender.tab.id !== s.tabId) { reply({ ok: false }); return; }
      reply({ ok: true });
      await processPage(s, h);
      return;
    }
    if (m.type === "ITEM_RESULT") {
      if (s.mode !== "archive" || s.status !== "running" || !sender.tab || sender.tab.id !== s.tabId || m.itemId !== s.queue[s.index]?.id || m.runToken !== s.runToken) { reply({ ok: false }); return; }
      s.processing = false;
      const result = m.result || {};
      addLog(s, result.message || "Item processed.");
      await applyExtraResults(s, h, result.extraResults);
      if (result.challenge) {
        s.status = "halted";
        addLog(s, "Stopped because X displayed a sign-in or security challenge. Resolve it manually in X, then review and resume.");
        await save(s); reply({ ok: true }); await broadcast(s, h); return;
      }
      if (result.rateLimited) {
        s.consecutiveRateLimits = (s.consecutiveRateLimits || 0) + 1;
        const waitMs = rateLimitWaitMs(s, result);
        s.waitingUntil = Date.now() + waitMs;
        s.pageReady = false;
        addLog(s, `Rate limit (429) detected. Parking tab on about:blank and auto-waiting about ${Math.ceil(waitMs / 60000)} minutes before retrying post ${m.itemId}.`);
        if (s.tabId) chrome.tabs.update(s.tabId, { url: "about:blank" }).catch(() => {});
        await save(s); reply({ ok: true }); await scheduleArchiveWait(s, waitMs, h); return;
      }
      if (result.cancelled) {
        await save(s); reply({ ok: true }); await broadcast(s, h); return;
      }
      s.consecutiveRateLimits = 0;
      let didAct = false;
      if (result.transient) {
        s.consecutiveTransient = (s.consecutiveTransient || 0) + 1;
        if (s.consecutiveTransient >= 3) {
          s.status = "halted";
          s.consecutiveTransient = 0;
          s.pageReady = false;
          addLog(s, "Stopped after repeated temporary X loading errors. Review the X tab, then resume.");
          await save(s); reply({ ok: true }); await broadcast(s, h); return;
        }
        s.counts.skipped++;
        s.counts.done++;
        s.index++;
        s.pageReady = false;
      } else {
        s.consecutiveTransient = 0;
        if (!s.dryRun) {
          const addMask = maskFromArchiveResult(result);
          if (addMask) await recordItemMask(s.username, m.itemId, addMask);
        }
        for (const k of ["unliked", "repostUndone", "deleted", "skipped", "errors"]) if (result[k]) s.counts[k === "repostUndone" ? "repostsUndone" : k] += result[k];
        didAct = !!(result.unliked || result.repostUndone || result.deleted);
        if (didAct) s.counts.acted = (s.counts.acted || 0) + 1;
        s.counts.done++;
        s.index++;
        s.pageReady = false;
        const autoSkipped = skipRememberedItems(s, h);
        if (autoSkipped >= 2) addLog(s, `Skipped ${autoSkipped.toLocaleString()} already-done items from saved history.`);
      }
      if (s.index >= s.queue.length) {
        s.status = "complete";
        s.waitingUntil = null;
        if (s.tabId) chrome.tabs.sendMessage(s.tabId, { type: "SET_NET_ACTIVE", active: false }).catch(() => {});
        addLog(s, "Queue complete.");
        await save(s); reply({ ok: true }); await broadcast(s, h); return;
      }
      let wait = delaySeconds(s);
      if (didAct && s.counts.acted > 0 && s.counts.acted % 50 === 0) {
        const breakSeconds = 300 + Math.floor(Math.random() * 601);
        wait += breakSeconds;
        addLog(s, `Scheduled a longer break of about ${Math.ceil(breakSeconds / 60)} minutes after 50 modified posts.`);
      }
      s.waitingUntil = Date.now() + wait * 1000;
      addLog(s, `Waiting about ${wait} seconds before the next post.`);
      if (s.tabId && wait >= 3) chrome.tabs.update(s.tabId, { url: "about:blank" }).catch(() => {});
      await save(s);
      reply({ ok: true });
      await scheduleArchiveWait(s, wait * 1000, h);
      return;
    }
    if (!replied) reply({ ok: false, error: "Unknown message." });
  }).catch(e => {
    reply({ ok: false, error: e.message });
    serialized(async () => {
      const s = await getState();
      const h = await getHistory();
      s.status = "error";
      s.processing = false;
      addLog(s, `Extension error: ${e.message}`);
      await save(s);
      await broadcast(s, h);
    });
  });
  return true;
});

async function processPage(s, h) {
  if (s.mode !== "archive" || s.status !== "running" || s.processing || s.waitingUntil) return;
  if (s.index >= s.queue.length) { await openCurrent(s, h); return; }
  s.processing = true;
  s.runToken++;
  const token = s.runToken;
  await save(s);
  try {
    const tab = await chrome.tabs.get(s.tabId);
    await chrome.tabs.sendMessage(tab.id, { type: "PROCESS", item: s.queue[s.index], username: s.username, dryRun: s.dryRun, actions: s.actions, cleanAllOnPage: !!s.archivePrefs?.cleanAllOnPage, runToken: token });
  } catch {
    s.processing = false;
    s.status = "halted";
    addLog(s, "Could not read the X page. Reload the page and resume, or stop the run.");
    await save(s);
    await broadcast(s, h);
  }
}

chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (info.status !== "complete") return;
  serialized(async () => {
    const s = await getState();
    const h = await getHistory();
    if (s.mode !== "archive" || s.status !== "running" || s.waitingUntil || s.processing || id !== s.tabId) return;
    const url = tab.url || "";
    if (/^https:\/\/(www\.)?(x|twitter)\.com\/(login|i\/flow\/login|account\/access|account\/suspended|captcha|login_challenge)(?:[/?#]|$)/i.test(url)) {
      s.status = "halted";
      s.processing = false;
      s.pageReady = false;
      addLog(s, "Stopped because X redirected to sign-in or an account check. Review the X tab, then resume.");
      await save(s);
      await broadcast(s, h);
      return;
    }
    if (/\/(status|i\/web\/status)\/\d+/i.test(url)) {
      s.pageReady = true;
      await save(s);
      await chrome.tabs.sendMessage(id, { type: "CHECK_PAGE" }).catch(() => {});
      return;
    }
    if (!/^https:\/\/(www\.)?(x|twitter)\.com\//i.test(url)) {
      s.status = "halted";
      s.processing = false;
      s.pageReady = false;
      addLog(s, "Could not load the X post page. Check your connection and the X tab, then resume.");
      await save(s);
      await broadcast(s, h);
    }
  });
});

chrome.alarms.onAlarm.addListener(a => {
  if (a.name !== "nextItem" && a.name !== "nextLoadedRetry") return;
  serialized(async () => {
    const s = await getState();
    const h = await getHistory();
    if (a.name === "nextItem" && s.status === "running" && s.mode === "archive" && s.waitingUntil) {
      s.waitingUntil = null;
      s.pageReady = false;
      await save(s);
      await openCurrent(s, h);
    } else if (a.name === "nextLoadedRetry" && s.status === "running" && s.mode === "loaded" && s.waitingUntil) {
      s.waitingUntil = null;
      await save(s);
      const tab = await chrome.tabs.get(s.tabId).catch(() => null);
      if (!tab) { s.status = "halted"; addLog(s, "The X tab is no longer available."); await save(s); await broadcast(s, h); return; }
      s.runToken++;
      await save(s);
      await chrome.tabs.sendMessage(tab.id, { type: "CLEAN_LOADED", username: s.username, dryRun: s.dryRun, actions: s.actions, minDelay: s.minDelay, maxDelay: s.maxDelay, seen: s.loadedSeen, discovered: s.loadedDiscovered, timelinePrefs: s.timelinePrefs, runToken: s.runToken }).catch(async () => {
        s.status = "halted";
        addLog(s, "Could not reach the X page after rate-limit cooldown. Reload the page, then resume.");
        await save(s);
      });
      await broadcast(s, h);
    }
  });
});

chrome.runtime.onStartup.addListener(() => {
  serialized(async () => {
    const s = await getState();
    const h = await getHistory();
    if (s.status === "running") {
      s.status = "paused";
      s.processing = false;
      addLog(s, "Browser restarted. Queue was saved and is paused; review the X tab, then resume.");
      await save(s);
      await broadcast(s, h);
    }
  });
});
