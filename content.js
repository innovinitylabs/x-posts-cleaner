const sleep = ms => new Promise(r => setTimeout(r, ms));
let cancelVersion = 0;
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
async function run(m) {
  const version = cancelVersion;
  const { item, username, dryRun, actions } = m;
  const out = { message: `Inspecting ${item.id}.` };
  const pageBlock = blockedPage();
  if (pageBlock) return { ...out, challenge: pageBlock === "challenge", rateLimited: pageBlock === "rate", message: `Stopped: X appears to show a ${pageBlock === "rate" ? "rate limit" : "security challenge"}.` };
  const article = await waitFor(() => findArticle(item.id), 12000).then(() => findArticle(item.id));
  if (!article) return { skipped: 1, message: `Post ${item.id} did not render or is unavailable; skipped.` };
  if (cancelled(version)) return { cancelled: true, message: `Paused or stopped while loading ${item.id}.` };
  article.scrollIntoView({ block: "center", behavior: "instant" }); await sleep(700);
  if (cancelled(version)) return { cancelled: true, message: `Paused or stopped while inspecting ${item.id}.` };
  const own = isOwner(article, username, item.id);
  const initialLike = stateButton(article, "like");
  const initialRepost = stateButton(article, "repost");
  if (initialLike === "unknown" || initialRepost === "unknown") return { skipped: 1, message: `Could not verify current like/repost controls for ${item.id}; skipped safely.` };
  const planned = [];
  if (actions.unlike && initialLike === "on") planned.push("unlike");
  if (actions.undoRepost && initialRepost === "on") planned.push("undo repost");
  if (actions.deleteOwn && own) planned.push("delete own post");
  if (dryRun) return { skipped: planned.length ? 0 : 1, message: `DRY RUN ${item.id}: ${planned.length ? `would ${planned.join(", then ")}` : "no enabled actions match current state"}; ownership ${own ? "verified" : "not yours"}.` };
  let changes = [];
  if (cancelled(version)) return { cancelled: true, message: `Paused or stopped before processing ${item.id}.` };
  if (actions.unlike && stateButton(article, "like") === "on") {
    const b = button(article, "like", true); if (!b) return { errors: 1, message: `Unlike control disappeared for ${item.id}; stopped this item.` };
    b.click();
    if (!await waitFor(() => stateButton(findArticle(item.id) || article, "like") === "off", 8000)) return { challenge: !!challengeInDialog(), errors: 1, message: `Unlike did not verify for ${item.id}; stopped this item safely.` };
    changes.push("unliked"); await sleep(900);
  }
  if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped while processing ${item.id}.` };
  if (actions.undoRepost && stateButton(findArticle(item.id) || article, "repost") === "on") {
    const fresh = findArticle(item.id) || article; const b = button(fresh, "repost", true);
    if (!b) return { errors: 1, message: `Undo repost control disappeared for ${item.id}.` };
    b.click(); await sleep(800);
    let confirm = document.querySelector('[role="menuitem"][data-testid="unretweetConfirm"]') || getMenuItem(/undo repost|remove repost|unretweet/i);
    if (!confirm) { if (challengeInDialog()) return { challenge: true, message: "X displayed a challenge while opening repost controls." }; return { errors: 1, message: `Repost confirmation was not found for ${item.id}; stopped safely.` }; }
    if (cancelled(version)) { document.body.click(); return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before confirming deletion of ${item.id}.` }; }
    confirm.click();
    if (!await waitFor(() => stateButton(findArticle(item.id) || article, "repost") === "off", 8000)) return { challenge: !!challengeInDialog(), errors: 1, message: `Repost removal did not verify for ${item.id}; stopped this item safely.` };
    changes.push("repostUndone"); await sleep(900);
  }
  const fresh = findArticle(item.id) || article;
  // Never delete based on archive presence alone; verify the post's own author link again immediately before opening the menu.
  if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped while processing ${item.id}.` };
  if (actions.deleteOwn && isOwner(fresh, username, item.id)) {
    const caret = fresh.querySelector('button[aria-label="More"], [data-testid="caret"]');
    if (!caret || !visible(caret)) return { ...countChanges(changes), errors: 1, message: `Could not verify the post menu for owned post ${item.id}.` };
    caret.click(); await sleep(800);
    if (challengeInDialog()) return { challenge: true, message: "X displayed a challenge before deletion." };
    const del = getMenuItem(/delete/i);
    if (!del) { document.body.click(); return { ...countChanges(changes), errors: 1, message: `Delete menu item missing for ${item.id}; no deletion attempted.` }; }
    del.click(); await sleep(800);
    const confirm = document.querySelector('button[data-testid="confirmationSheetConfirm"]');
    if (!confirm || !visible(confirm)) { document.body.click(); return { ...countChanges(changes), errors: 1, message: `Delete confirmation missing for ${item.id}; no deletion confirmed.` }; }
    if (cancelled(version)) { document.body.click(); return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before confirming deletion of ${item.id}.` }; }
    confirm.click();
    if (!await waitFor(() => !findArticle(item.id) || /Post deleted|Your post was deleted/i.test(document.body.innerText), 10000)) return { ...countChanges(changes), errors: 1, message: `Deletion was not visibly confirmed for ${item.id}; queue will stop on this item.` };
    changes.push("deleted");
  } else if (actions.deleteOwn && own) return { ...countChanges(changes), message: `Actions done for ${item.id}; ownership changed or could not be reconfirmed, so deletion was skipped.` };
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
  if (m.type === "CANCEL") { cancelVersion++; respond({ ok: true }); return; }
  if (m.type === "CLEAN_LOADED") { cleanLoaded(m).catch(e => chrome.runtime.sendMessage({ type: "LOADED_ITEM", itemId: "", runToken: m.runToken, result: { errors: 1, message: `Loaded-page scan error: ${e.message}` } })); respond({ ok: true }); return true; }
  if (m.type === "CHECK_PAGE") { if (/\/status\/\d+/.test(location.pathname)) chrome.runtime.sendMessage({ type: "PAGE_READY" }); respond({ ok: true }); return; }
  if (m.type === "PROCESS") { run(m).then(result => chrome.runtime.sendMessage({ type: "ITEM_RESULT", itemId: m.item.id, runToken: m.runToken, result })).catch(e => chrome.runtime.sendMessage({ type: "ITEM_RESULT", itemId: m.item.id, runToken: m.runToken, result: { errors: 1, message: `Page processing error: ${e.message}` } })); respond({ ok: true }); return true; }
});
