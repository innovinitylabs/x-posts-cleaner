const $ = id => document.getElementById(id);
let hydrated = false;
let hasFreshImportNote = false;
let saveTimer;

async function send(type, extra = {}) {
  return chrome.runtime.sendMessage({ type, ...extra });
}

function range(minId, maxId) {
  const min = Math.max(1, Number($(minId).value) || 30);
  const max = Math.max(min, Number($(maxId).value) || min);
  $(minId).value = String(min);
  $(maxId).value = String(max);
  return { minDelay: min, maxDelay: max };
}

function archivePrefsFromForm() {
  return {
    includeArchiveReposts: $("includeArchiveReposts").checked,
    unlike: $("archiveUnlike").checked,
    undoRepost: $("archiveUndo").checked,
    deleteOwn: $("archiveDelete").checked,
    cleanAllOnPage: $("archiveCleanAllOnPage").checked,
    reuseSameTab: $("reuseTab").checked,
    ...range("archiveMin", "archiveMax")
  };
}

function timelinePrefsFromForm() {
  return {
    unlikePosts: $("unlikePosts").checked,
    deleteTweets: $("deleteTweets").checked,
    deleteReposts: $("deleteReposts").checked,
    protectReposts: $("protectReposts").checked,
    deleteBefore: $("deleteBefore").value,
    deleteAfter: $("deleteAfter").value,
    protectedKeywords: $("protectedKeywords").value,
    keywordMatchType: $("keywordMatchType").value,
    replyMode: $("replyMode").value,
    ...range("timelineMin", "timelineMax")
  };
}

function hydrate(s) {
  const a = s.archivePrefs || {}, t = s.timelinePrefs || {};
  if (s.username) $("username").value = s.username;
  $("dryRun").checked = s.dryRun !== false;
  $("includeArchiveReposts").checked = a.includeArchiveReposts !== false;
  $("archiveUnlike").checked = a.unlike !== false;
  $("archiveUndo").checked = a.undoRepost !== false;
  $("archiveDelete").checked = a.deleteOwn !== false;
  $("archiveCleanAllOnPage").checked = !!a.cleanAllOnPage;
  $("reuseTab").checked = a.reuseSameTab !== false;
  $("newTab").checked = a.reuseSameTab === false;
  $("archiveMin").value = String(a.minDelay || 30);
  $("archiveMax").value = String(a.maxDelay || 90);
  $("unlikePosts").checked = !!t.unlikePosts;
  $("deleteTweets").checked = t.deleteTweets !== false;
  $("deleteReposts").checked = t.deleteReposts !== false;
  $("protectReposts").checked = !!t.protectReposts;
  $("deleteBefore").value = t.deleteBefore || "";
  $("deleteAfter").value = t.deleteAfter || "";
  $("protectedKeywords").value = t.protectedKeywords || "";
  $("keywordMatchType").value = t.keywordMatchType || "partial";
  $("replyMode").value = t.replyMode || "all";
  $("timelineMin").value = String(t.minDelay || 30);
  $("timelineMax").value = String(t.maxDelay || 90);
}

function render(s) {
  if (!hydrated) { hydrate(s); hydrated = true; }
  $("status").textContent = (s.status || "idle").replace(/^./, c => c.toUpperCase());
  const loaded = s.mode === "loaded";
  const total = loaded ? (s.loadedStats?.total || 0) : (s.queueLength ?? s.queue?.length ?? 0);
  const current = loaded ? (s.loadedStats?.processed || 0) : (s.index || 0);
  const c = loaded ? (s.loadedStats || {}) : (s.counts || {});
  $("counter").textContent = `${Math.min(current, total).toLocaleString()} / ${total.toLocaleString()}`;
  $("progress").max = Math.max(1, total);
  $("progress").value = Math.min(current, total);
  const rememberedRunCount = !loaded && c.remembered ? ` · ${c.remembered.toLocaleString()} skipped (remembered)` : "";
  $("counts").textContent = `${c.unliked || 0} unliked · ${c.repostsUndone || 0} reposts undone · ${c.deleted || 0} deleted · ${c.skipped || 0} skipped${rememberedRunCount} · ${c.errors || 0} errors`;
  $("logs").innerHTML = (s.logs || []).slice(-100).reverse().map(x => `<li><time>${escapeHtml(x.at)}</time> — ${escapeHtml(x.message)}</li>`).join("");
  const waitSecs = s.waitingUntil ? Math.max(0, Math.ceil((s.waitingUntil - Date.now()) / 1000)) : 0;
  const waitLabel = waitSecs >= 120 ? `about ${Math.ceil(waitSecs / 60)} minutes` : `about ${waitSecs} seconds`;
  $("notice").textContent = s.status === "halted"
    ? "Stopped for review. Check the X tab before resuming."
    : s.status === "error"
      ? "The run stopped after an extension error. Check the activity log."
      : s.status === "running" && s.waitingUntil
        ? `Next post after ${waitLabel}.`
        : "";

  const archiveTotal = s.queueLength ?? s.queue?.length ?? 0;
  if (!hasFreshImportNote) {
    if (archiveTotal > 0) {
      const tw = s.queueCounts?.tweet || 0;
      const lk = s.queueCounts?.like || 0;
      $("importInfo").textContent = `Loaded queue: ${archiveTotal.toLocaleString()} items (${tw.toLocaleString()} tweets, ${lk.toLocaleString()} likes).`;
    } else {
      $("importInfo").textContent = "Import either or both files. IDs are deduplicated.";
    }
  }

  const uname = ($("username").value || s.username || "").trim().replace(/^@/, "");
  const remQueue = s.rememberedInQueue || 0;
  const remUser = s.rememberedUserTotal || 0;
  const remAll = s.rememberedAllTotal || 0;
  if (archiveTotal > 0) {
    const remaining = Math.max(0, archiveTotal - remQueue);
    $("rememberedInfo").textContent = remQueue > 0
      ? `${remQueue.toLocaleString()} of ${archiveTotal.toLocaleString()} queued items already done${uname ? ` for @${uname}` : ""} (${remaining.toLocaleString()} remaining).`
      : `0 queued items remembered done${uname ? ` for @${uname}` : ""}. Live runs remember completed and empty links automatically.`;
  } else if (remUser > 0) {
    $("rememberedInfo").textContent = `${remUser.toLocaleString()} already-done items remembered${uname ? ` for @${uname}` : ""}.`;
  } else if (remAll > 0) {
    $("rememberedInfo").textContent = `${remAll.toLocaleString()} already-done items remembered across saved accounts.`;
  } else {
    $("rememberedInfo").textContent = "Completed and empty links in live mode are remembered automatically.";
  }

  const running = s.status === "running";
  const canResume = s.status === "paused"
    || s.status === "halted"
    || (s.status === "stopped" && s.mode === "archive" && current < total)
    || (s.mode === "loaded" && !!s.pausedArchive && ["complete", "stopped"].includes(s.status));
  const canStop = running || s.status === "paused" || s.status === "halted";
  const repostCount = s.queueCounts?.archiveRepost || 0;
  $("pause").disabled = !running;
  $("resume").disabled = !canResume;
  $("stop").disabled = !canStop;
  $("skipReposts").disabled = running || repostCount === 0;
  $("skipReposts").textContent = repostCount > 0 ? `Skip reposts (${repostCount.toLocaleString()})` : "Skip reposts";
  $("clearQueue").disabled = running || archiveTotal === 0;
  $("clearHistory").disabled = running || (uname ? remUser === 0 : remAll === 0);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
}

function switchTab(name) {
  const archive = name === "archive";
  $("archivePanel").classList.toggle("hidden", !archive);
  $("timelinePanel").classList.toggle("hidden", archive);
  $("archiveTab").classList.toggle("active", archive);
  $("timelineTab").classList.toggle("active", !archive);
  $("archiveTab").setAttribute("aria-selected", String(archive));
  $("timelineTab").setAttribute("aria-selected", String(!archive));
}

$("archiveTab").onclick = () => switchTab("archive");
$("timelineTab").onclick = () => switchTab("timeline");

function persistPrefs() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    send("SAVE_PREFS", {
      username: $("username").value.trim().replace(/^@/, ""),
      dryRun: $("dryRun").checked,
      archivePrefs: archivePrefsFromForm(),
      timelinePrefs: timelinePrefsFromForm()
    });
  }, 250);
}

for (const id of [
  "dryRun", "includeArchiveReposts", "archiveUnlike", "archiveUndo", "archiveDelete", "archiveCleanAllOnPage",
  "reuseTab", "newTab", "archiveMin", "archiveMax", "unlikePosts", "deleteTweets",
  "deleteReposts", "protectReposts", "deleteBefore", "deleteAfter",
  "protectedKeywords", "keywordMatchType", "replyMode", "timelineMin", "timelineMax"
]) $(id).addEventListener("change", persistPrefs);

$("username").addEventListener("input", persistPrefs);
$("protectedKeywords").addEventListener("input", persistPrefs);
$("archiveMin").addEventListener("input", persistPrefs);
$("archiveMax").addEventListener("input", persistPrefs);
$("timelineMin").addEventListener("input", persistPrefs);
$("timelineMax").addEventListener("input", persistPrefs);

async function importArchiveFile(file, kind) {
  $("importInfo").textContent = `Reading ${file.name}…`;
  try {
    const text = await file.text();
    const parsed = ArchiveParser.parseArchiveText(text, kind);
    const result = await send("IMPORT_PARSED", {
      records: parsed,
      kind,
      includeArchiveReposts: $("includeArchiveReposts").checked
    });
    hasFreshImportNote = true;
    if (result.ok) {
      const label = kind === "like" ? "likes" : "tweets";
      const omittedNote = result.omitted ? `; excluded ${result.omitted.toLocaleString()} repost entries` : "";
      const doneNote = result.rememberedInQueue ? ` (${result.rememberedInQueue.toLocaleString()} already remembered done)` : "";
      $("importInfo").textContent = `Imported ${result.count.toLocaleString()} ${label}${omittedNote}; queue now has ${result.total.toLocaleString()} items${doneNote}.`;
    } else {
      $("importInfo").textContent = result.error;
    }
  } catch (err) {
    hasFreshImportNote = true;
    $("importInfo").textContent = err.message;
  }
}

$("tweetsFile").addEventListener("change", async e => {
  const f = e.target.files[0];
  if (!f) return;
  try { await importArchiveFile(f, "tweet"); }
  finally { e.target.value = ""; }
});

$("likesFile").addEventListener("change", async e => {
  const f = e.target.files[0];
  if (!f) return;
  try { await importArchiveFile(f, "like"); }
  finally { e.target.value = ""; }
});

function wireConfirmAction(id, defaultLabel, confirmLabel, onConfirm) {
  let timer = null;
  let pending = false;
  const reset = () => {
    clearTimeout(timer);
    pending = false;
    $(id).textContent = defaultLabel;
  };
  $(id).onclick = async () => {
    if (!pending) {
      pending = true;
      $(id).textContent = confirmLabel;
      timer = setTimeout(reset, 4000);
      return;
    }
    reset();
    await onConfirm();
  };
}

wireConfirmAction("clearQueue", "Clear queue", "Confirm clear?", async () => {
  clearTimeout(saveTimer);
  hasFreshImportNote = false;
  const result = await send("CLEAR_QUEUE");
  if (result && !result.ok) $("notice").textContent = result.error;
});

wireConfirmAction("clearHistory", "Clear remembered", "Confirm clear?", async () => {
  clearTimeout(saveTimer);
  const uname = $("username").value.trim().replace(/^@/, "");
  await send("CLEAR_HISTORY", { username: uname });
});

$("startArchive").onclick = async () => {
  clearTimeout(saveTimer);
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const archivePrefs = archivePrefsFromForm();
  const result = await send("START", {
    username: $("username").value.trim().replace(/^@/, ""),
    dryRun: $("dryRun").checked,
    reuseTabId: tabs[0]?.id,
    archivePrefs
  });
  if (!result.ok) $("notice").textContent = result.error;
};

$("startTimeline").onclick = async () => {
  clearTimeout(saveTimer);
  const timelinePrefs = timelinePrefsFromForm();
  if (timelinePrefs.deleteBefore && timelinePrefs.deleteAfter && timelinePrefs.deleteAfter >= timelinePrefs.deleteBefore) {
    $("notice").textContent = "The after date must be earlier than the before date.";
    return;
  }
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const result = await send("START_LOADED", {
    username: $("username").value.trim().replace(/^@/, ""),
    dryRun: $("dryRun").checked,
    tabId: tabs[0]?.id,
    timelinePrefs
  });
  if (!result.ok) $("notice").textContent = result.error;
};

$("pause").onclick = () => send("PAUSE");
$("resume").onclick = async () => {
  clearTimeout(saveTimer);
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const result = await send("RESUME", {
    username: $("username").value.trim().replace(/^@/, ""),
    dryRun: $("dryRun").checked,
    reuseTabId: tabs[0]?.id,
    archivePrefs: archivePrefsFromForm(),
    timelinePrefs: timelinePrefsFromForm()
  });
  if (result && !result.ok) $("notice").textContent = result.error;
};
$("stop").onclick = () => send("STOP");
$("skipReposts").onclick = async () => {
  clearTimeout(saveTimer);
  hasFreshImportNote = false;
  const result = await send("SKIP_REPOSTS");
  if (result && !result.ok) $("notice").textContent = result.error;
};
$("clearLogs").onclick = () => send("CLEAR_LOGS");

chrome.runtime.onMessage.addListener(m => { if (m.type === "STATE") render(m.state); });
send("GET_STATE").then(render);
