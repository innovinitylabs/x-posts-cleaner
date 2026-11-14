const sleep = ms => new Promise(r => setTimeout(r, ms));
let cancelVersion = 0;
let waitTimer = null;
function cancelled(version) { return version !== cancelVersion; }
const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
const textOf = el => (el?.innerText || el?.getAttribute?.("aria-label") || "").trim();
function blockedPage() {
  const url = location.pathname.toLowerCase();
  if (/captcha|challenge|account\/access|login_challenge|suspended/.test(url)) return "challenge";
  const body = (document.body?.innerText || "").toLowerCase();
  if (/rate limit exceeded|you are unable to access this feature|unusual activity|verify your identity|security challenge|confirm your identity|temporarily restricted|automated behavior/.test(body)) return "challenge";
  if (/too many requests|429/.test(body) && /rate|request/.test(body)) return "rate";
  return "";
}
function findArticle(id) {
  return [...document.querySelectorAll('article[data-testid="tweet"]')].find(a => { const time=a.querySelector("time"); return time && [...a.querySelectorAll('a[href*="/status/"]')].some(x => x.contains(time) && new RegExp(`/status/${id}(?:$|[?#])`).test(x.getAttribute("href") || "")); });
}
function stateButton(article, type) {
  if (type === "like") return article.querySelector('button[data-testid="unlike"]') ? "on" : article.querySelector('button[data-testid="like"]') ? "off" : "unknown";
  return article.querySelector('button[data-testid="unretweet"]') ? "on" : article.querySelector('button[data-testid="retweet"]') ? "off" : "unknown";
}
function button(article, type, active) {
  const testId = type === "like" ? (active ? "unlike" : "like") : (active ? "unretweet" : "retweet");
  return article.querySelector(`button[data-testid="${testId}"]`) || [...article.querySelectorAll("button")].find(b => visible(b) && new RegExp(active ? (type === "like" ? "unlike" : "undo repost|remove repost") : (type === "like" ? "like" : "repost|retweet"), "i").test((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("data-testid") || "")));
}
function isOwner(article, username, id) {
  const u = username.toLowerCase();
  const time = article.querySelector("time");
  return !!time && [...article.querySelectorAll('a[role="link"], a[href^="/"]')].some(a => {
    const href = (a.getAttribute("href") || "").toLowerCase().split(/[?#]/)[0];
    return a.contains(time) && (href === `/${u}` || href === `/${u}/status/${id}`);
  });
}
function challengeInDialog() {
  const s = blockedPage(); return s;
}
async function waitFor(test, ms = 7000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (test()) return true; await sleep(250); }
  return false;
}
function getMenuItem(re) { return [...document.querySelectorAll('[role="menuitem"]')].find(e => visible(e) && re.test(textOf(e))); }
function tweetDate(article) {
  const value = article.querySelector("time")?.getAttribute("datetime");
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
function protectedKeyword(article, rawKeywords, mode) {
  const node = article.querySelector('[data-testid="tweetText"]');
  if (!node) return "";
  const text = (node.innerText || "").toLowerCase();
  const keywords = Array.isArray(rawKeywords) ? rawKeywords : String(rawKeywords || "").split(/[\n,]/);
  for (const value of keywords) {
    const keyword = String(value).trim().toLowerCase(); if (!keyword) continue;
    if (mode === "full") {
      const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${escaped}\\b`, "i").test(text)) return keyword;
    } else if (text.includes(keyword)) return keyword;
  }
  return "";
}
function replyTargets(article) {
  for (const div of article.querySelectorAll("div")) {
    if (!(div.innerText || "").startsWith("Replying to")) continue;
    return [...new Set([...div.querySelectorAll('a[href^="/"]')].map(a => (a.getAttribute("href") || "").replace(/^\//, "").split("/")[0].toLowerCase()).filter(Boolean))];
  }
  return [];
}
function passesReplyMode(article, username, mode) {
  if (!mode || mode === "all") return true;
  const targets = replyTargets(article), isReply = targets.length > 0, selfReply = targets.includes(username.toLowerCase());
  if (mode === "replies") return isReply;
  if (mode === "nonReplies") return !isReply;
  if (mode === "others") return isReply && !selfReply;
  if (mode === "self") return isReply && selfReply;
  return true;
}
function passesDate(article, filters) {
  const before = filters?.deleteBefore ? new Date(filters.deleteBefore) : null;
  const after = filters?.deleteAfter ? new Date(filters.deleteAfter) : null;
  const date = tweetDate(article);
  if (!date) return false;
  if (before && date >= before) return false;
  if (after && date <= after) return false;
  return true;
}
async function undoRepostControl(id, version) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (cancelled(version)) return { cancelled: true };
    let article = findArticle(id);
    if (!article || !article.isConnected) return { error: "The repost card disappeared before confirmation." };
    let state = stateButton(article, "repost");
    if (state === "off") return { ok: true };
    if (state !== "on") return { error: "The active repost state could not be verified." };
    article.scrollIntoView({ block: "center", behavior: "instant" }); await sleep(350);
    article = findArticle(id) || article;
    const control = article.querySelector('button[data-testid="unretweet"]');
    if (!control || !visible(control)) { await sleep(300); continue; }
    control.scrollIntoView({ block: "center", behavior: "instant" }); await sleep(250);
    if (cancelled(version)) return { cancelled: true };
    control.click(); await sleep(800);
    if (blockedPage()) return { challenge: true };
    // Match the confirmation target used by the supplied CleanTwitter script.
    const confirm = document.querySelector('div[role="menuitem"][data-testid="unretweetConfirm"]') || document.querySelector('[data-testid="unretweetConfirm"]') || getMenuItem(/undo repost|remove repost|unretweet/i);
    if (!confirm) { document.body.click(); await sleep(500); continue; }
    if (cancelled(version)) { document.body.click(); return { cancelled: true }; }
    confirm.click();
    if (await waitFor(() => stateButton(findArticle(id) || article, "repost") === "off", 8000)) return { ok: true };
    if (blockedPage()) return { challenge: true };
    return { error: "X did not visibly confirm the repost state changed after confirmation." };
  }
  return { error: "Undo repost did not verify after four attempts." };
}
async function run(m) {
  const version = cancelVersion;
  const { item, username, dryRun, actions } = m;
  const timeline = m.timelinePrefs || null;
  const pageBlock = blockedPage();
  if (pageBlock) return { challenge: pageBlock === "challenge", rateLimited: pageBlock === "rate", message: `Stopped: X appears to show a ${pageBlock === "rate" ? "rate limit" : "security challenge"}.` };
  let article = await waitFor(() => findArticle(item.id), 12000).then(() => findArticle(item.id));
  if (!article) return { skipped: 1, message: `Post ${item.id} did not render or is unavailable; skipped.` };
  if (cancelled(version)) return { cancelled: true, message: `Paused or stopped while loading ${item.id}.` };
  article.scrollIntoView({ block: "center", behavior: "instant" }); await sleep(500);
  if (cancelled(version)) return { cancelled: true, message: `Paused or stopped while inspecting ${item.id}.` };
  const own = isOwner(article, username, item.id);
  const likeState = stateButton(article, "like"), repostState = stateButton(article, "repost");
  if ((actions.unlike && likeState === "unknown") || repostState === "unknown") return { skipped: 1, message: `Could not verify current controls for ${item.id}; skipped safely.` };
  const repostActive = repostState === "on";
  const archiveRepost = !timeline && item.archiveRepost === true;
  let planned = [];
  if (timeline) {
    if (!passesDate(article, timeline)) return { skipped: 1, message: `Skipped ${item.id}: outside the selected date range or date unavailable.` };
    if (timeline.unlikePosts && likeState === "on") planned.push("unlike");
    if (repostActive) {
      if (!timeline.deleteReposts) return { skipped: 1, message: `Skipped repost ${item.id}: repost cleanup is disabled.` };
      if (timeline.protectReposts) { const keyword = protectedKeyword(article, timeline.protectedKeywords, timeline.keywordMatchType); if (keyword) return { skipped: 1, message: `Kept repost ${item.id}: protected keyword “${keyword}”.` }; }
      planned.push("undo repost");
    } else if (timeline.deleteTweets && own) {
      if (!passesReplyMode(article, username, timeline.replyMode)) return { skipped: 1, message: `Skipped ${item.id}: excluded by reply mode (${timeline.replyMode}).` };
      const keyword = protectedKeyword(article, timeline.protectedKeywords, timeline.keywordMatchType);
      if (keyword) return { skipped: 1, message: `Kept post ${item.id}: protected keyword “${keyword}”.` };
      planned.push("delete own post");
    } else if (!planned.length) {
      return { skipped: 1, message: `Skipped ${item.id}: not an eligible repost, liked post, or owned post selected for deletion.` };
    }
  } else {
    if (actions.unlike && likeState === "on") planned.push("unlike");
    if (actions.undoRepost && repostActive) planned.push("undo repost");
    // An RT entry in tweets.js is a repost candidate, even when X no longer
    // renders an active unretweet button. Do not turn that ambiguity into a
    // deletion of a post that happens to be owned by the account.
    if (actions.deleteOwn && own && !archiveRepost) planned.push("delete own post");
    if (archiveRepost && !repostActive) {
      return {
        skipped: 1,
        message: `Skipped archive repost ${item.id}: X does not currently show an active Undo repost control, so no delete was attempted.`
      };
    }
  }
  if (dryRun) return { skipped: planned.length ? 0 : 1, message: `DRY RUN ${item.id}: ${planned.length ? `would ${planned.join(", then ")}` : "no enabled actions match current state"}; ownership ${own ? "verified" : "not yours"}.` };
  let changes = [];
  if ((timeline ? timeline.unlikePosts : actions.unlike) && likeState === "on") {
    const control = button(article, "like", true); if (!control) return { errors: 1, message: `Unlike control disappeared for ${item.id}; stopped safely.` };
    control.click();
    if (!await waitFor(() => stateButton(findArticle(item.id) || article, "like") === "off", 8000)) return { challenge: !!blockedPage(), errors: 1, message: `Unlike did not verify for ${item.id}; stopped safely.` };
    changes.push("unliked"); await sleep(900);
  }
  if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped while processing ${item.id}.` };
  if (repostActive && (timeline ? timeline.deleteReposts : actions.undoRepost)) {
    const result = await undoRepostControl(item.id, version);
    if (result.cancelled) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before confirming repost removal of ${item.id}.` };
    if (result.challenge) return { ...countChanges(changes), challenge: true, message: `X displayed a challenge while removing repost ${item.id}.` };
    if (!result.ok) return { ...countChanges(changes), errors: 1, message: `${result.error} Item ${item.id} was not advanced.` };
    changes.push("repostUndone");
    if (timeline) return { ...countChanges(changes), message: `Verified repost removal for ${item.id}.` };
    await sleep(700);
  }
  if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped while processing ${item.id}.` };
  const shouldDelete = timeline
    ? !repostActive && planned.includes("delete own post")
    : actions.deleteOwn && own && !archiveRepost;
  if (shouldDelete) {
    article = findArticle(item.id) || article;
    if (!isOwner(article, username, item.id)) return { ...countChanges(changes), skipped: 1, message: `Ownership could not be reconfirmed for ${item.id}; delete skipped.` };
    let deleted = false;
    for (let attempt = 1; attempt <= 4 && !deleted; attempt++) {
      if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before deleting ${item.id}.` };
      const caret = article.querySelector('button[aria-label="More"], [data-testid="caret"]');
      if (!caret || !visible(caret)) { await sleep(300); continue; }
      caret.click(); await sleep(800);
      const del = getMenuItem(/delete/i);
      if (!del) { document.body.click(); await sleep(500); continue; }
      del.click(); await sleep(800);
      const confirm = document.querySelector('button[data-testid="confirmationSheetConfirm"]');
      if (!confirm || !visible(confirm)) { document.body.click(); await sleep(500); continue; }
      if (cancelled(version)) { document.body.click(); return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before confirming deletion of ${item.id}.` }; }
      confirm.click();
      if (await waitFor(() => !findArticle(item.id) || /Post deleted|Your post was deleted/i.test(document.body.innerText), 10000)) { deleted = true; changes.push("deleted"); }
      else if (blockedPage()) return { ...countChanges(changes), challenge: true, message: `X displayed a challenge while deleting ${item.id}.` };
      else return { ...countChanges(changes), errors: 1, message: `X did not visibly confirm deletion for ${item.id}; no further deletion attempt was made.` };
    }
    if (!deleted) return { ...countChanges(changes), errors: 1, message: `Delete did not verify after four attempts for ${item.id}.` };
  }
  return { ...countChanges(changes), skipped: changes.length ? 0 : 1, message: `${changes.length ? `Verified ${changes.join(", ")}` : "No changes needed"} for ${item.id}${own ? " (account ownership verified)" : ""}.` };
}
function loadedArticleId(article) {
  const time = article.querySelector("time");
  if (!time) return "";
  const link = [...article.querySelectorAll('a[href*="/status/"]')].find(a => a.contains(time));
  const match = (link?.getAttribute("href") || "").match(/\/status\/(\d+)/);
  return match ? match[1] : "";
}
async function cleanLoaded(m) {
  const version = cancelVersion;
  const seen = new Set(m.seen || []);
  const discovered = new Set(m.discovered || []);
  let emptyPasses = 0;
  const maxEmptyPasses = 30;
  while (!cancelled(version) && emptyPasses < maxEmptyPasses) {
    const articles = [...document.querySelectorAll('article[data-testid="tweet"]')];
    for (const article of articles) { const id = loadedArticleId(article); if (id) discovered.add(id); }
    chrome.runtime.sendMessage({ type: "LOADED_TOTAL", total: discovered.size, runToken: m.runToken });
    const candidates = articles.map(article => ({ article, id: loadedArticleId(article), rect: article.getBoundingClientRect() }))
      .filter(x => x.id && !seen.has(x.id) && visible(x.article) && x.rect.bottom >= -1200 && x.rect.top <= window.innerHeight + 1200)
      .sort((a, b) => a.rect.top - b.rect.top);
    if (candidates.length) {
      emptyPasses = 0;
      const target = candidates[0];
      const result = await run({ ...m, item: { id: target.id, kind: "loaded" } });
      chrome.runtime.sendMessage({ type: "LOADED_ITEM", itemId: target.id, runToken: m.runToken, result });
      if (result.challenge || result.rateLimited || result.errors) return;
      if (!result.cancelled) seen.add(target.id);
      if (cancelled(version)) return;
      if (result.skipped) continue;
      await sleep(Math.floor(m.minDelay + Math.random() * (m.maxDelay - m.minDelay + 1)) * 1000);
      continue;
    }
    emptyPasses++;
    if (emptyPasses >= maxEmptyPasses) break;
    window.scrollBy({ top: Math.round(window.innerHeight * 0.7), behavior: "instant" });
    await sleep(900);
  }
  if (!cancelled(version)) chrome.runtime.sendMessage({ type: "LOADED_DONE", runToken: m.runToken });
}
function countChanges(a) { return { unliked: a.includes("unliked") ? 1 : 0, repostUndone: a.includes("repostUndone") ? 1 : 0, deleted: a.includes("deleted") ? 1 : 0 }; }
chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (m.type === "CANCEL") { cancelVersion++; if (waitTimer) clearTimeout(waitTimer); waitTimer = null; respond({ ok: true }); return; }
  if (m.type === "WAIT_NEXT") { const version = cancelVersion; if (waitTimer) clearTimeout(waitTimer); waitTimer = setTimeout(() => { waitTimer = null; if (!cancelled(version)) chrome.runtime.sendMessage({ type: "NEXT_ITEM_READY", runToken: m.runToken }); }, Math.max(0, Number(m.delayMs) || 0)); respond({ ok: true }); return; }
  if (m.type === "CLEAN_LOADED") { cleanLoaded(m).catch(e => chrome.runtime.sendMessage({ type: "LOADED_ITEM", itemId: "", runToken: m.runToken, result: { errors: 1, message: `Loaded-page scan error: ${e.message}` } })); respond({ ok: true }); return true; }
  if (m.type === "CHECK_PAGE") { if (/\/status\/\d+/.test(location.pathname)) chrome.runtime.sendMessage({ type: "PAGE_READY" }); respond({ ok: true }); return; }
  if (m.type === "PROCESS") { run(m).then(result => chrome.runtime.sendMessage({ type: "ITEM_RESULT", itemId: m.item.id, runToken: m.runToken, result })).catch(e => chrome.runtime.sendMessage({ type: "ITEM_RESULT", itemId: m.item.id, runToken: m.runToken, result: { errors: 1, message: `Page processing error: ${e.message}` } })); respond({ ok: true }); return true; }
});
