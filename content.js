const sleep = ms => new Promise(r => setTimeout(r, ms));
let cancelVersion = 0;
let waitTimer = null;
let lastRateLimitAt = 0;
let lastRateLimitRetryMs = 0;
let lastDeleteOkAt = 0;
window.addEventListener("xac:rate-limit", e => {
  lastRateLimitAt = Date.now();
  lastRateLimitRetryMs = Math.max(0, Number(e?.detail?.retryAfterMs) || 0);
});
window.addEventListener("xac:delete-ok", () => {
  lastDeleteOkAt = Date.now();
});
function recentRateLimit(withinMs = 20000) {
  return lastRateLimitAt > 0 && (Date.now() - lastRateLimitAt) <= withinMs;
}
function cancelled(version) { return version !== cancelVersion; }
const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
const textOf = el => (el?.innerText || el?.textContent || el?.getAttribute?.("aria-label") || "").trim();
function articleStatusLinks(article) {
  if (!article) return [];
  const time = article.querySelector("time");
  if (time) {
    const byTime = [...article.querySelectorAll('a[href*="/status/"]')].filter(a => a.contains(time));
    if (byTime.length) return byTime;
  }
  const all = [...article.querySelectorAll('a[href*="/status/"]')].filter(a => {
    if (a.closest("article") !== article || a.closest("form") || a.closest('[data-testid="quoteTweet"]')) return false;
    const href = a.getAttribute("href") || "";
    return /\/status\/\d+(?:$|[?#])/.test(href);
  });
  const topLevel = all.filter(a => !a.closest('[role="link"]'));
  return topLevel.length ? topLevel : all;
}
function articleStatusLink(article) {
  return articleStatusLinks(article)[0] || null;
}
function tweetArticles() {
  const byTestId = [...document.querySelectorAll('article[data-testid="tweet"]')];
  if (byTestId.length) return byTestId;
  return [...document.querySelectorAll("article")].filter(a => !a.parentElement?.closest("article") && !!articleStatusLink(a));
}
function nonTweetPrimaryText() {
  const root = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector("main") || document.body;
  if (!root) return "";
  const parts = [];
  const walk = node => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.nodeValue?.trim();
      if (t) parts.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches('article[data-testid="tweet"], script, style, noscript')) return;
    if (node.tagName === "ARTICLE" && articleStatusLink(node)) return;
    for (const child of node.childNodes) walk(child);
  };
  walk(root);
  return parts.join(" ").toLowerCase();
}
function loggedOutPage() {
  const path = location.pathname.toLowerCase();
  if (/^\/(login|i\/flow\/login|i\/flow\/signup)(?:\/|$)/.test(path)) return true;
  if (document.querySelector('[role="dialog"] input[autocomplete="username"], [data-testid="loginButton"], [data-testid="login"]')) return true;
  if (document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"], [data-testid="AppTabBar_Home_Link"], [data-testid="DashButton_ProfileIcon_Link"]')) return false;
  return /\b(sign in to x|log in to x)\b/i.test(nonTweetPrimaryText());
}
function transientErrorPage() {
  const text = nonTweetPrimaryText();
  return /something went wrong|try reloading/.test(text);
}
function retryButton() {
  const root = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector("main");
  if (!root) return null;
  return [...root.querySelectorAll("button")].find(b => visible(b) && /^retry$/i.test((b.innerText || "").trim()));
}
function confirmedEmptyPostPage() {
  const primary = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector("main");
  if (!primary) return "";
  if (primary.querySelector('[role="progressbar"]')) return "";
  const text = nonTweetPrimaryText();
  if (/hmm\.{0,3}\s*this page doesn[’']t exist|this page doesn[’']t exist/.test(text)) return "page does not exist";
  if (/this (post|tweet) (was|has been) deleted/.test(text)) return "post was deleted";
  if (/this (post|tweet) is unavailable|this (post|tweet) is no longer available/.test(text)) return "post is unavailable";
  if (/account (that )?no longer exists|this account doesn[’']t exist/.test(text)) return "account no longer exists";
  if (/suspended account|account suspended/.test(text)) return "account suspended";
  if (/unable to view this (post|tweet)|these posts are protected|limits who can view their posts/.test(text)) return "post cannot be viewed";
  if (/violated the (x|twitter) rules/.test(text)) return "post removed for rules";
  if (primary.querySelector('[data-testid="emptyState"], [data-testid="error-detail"]') && !transientErrorPage() && !loggedOutPage()) return "empty state";
  return "";
}
function blockedPage() {
  if (recentRateLimit()) return "rate";
  const url = location.pathname.toLowerCase();
  if (/captcha|challenge|account\/access|login_challenge|suspended/.test(url)) return "challenge";
  const body = (document.body?.innerText || "").toLowerCase();
  if (/rate limit exceeded|you are unable to access this feature|unusual activity|verify your identity|security challenge|confirm your identity|temporarily restricted|automated behavior/.test(body)) return "challenge";
  if (/too many requests|429/.test(body) && /rate|request/.test(body)) return "rate";
  return "";
}
function findArticle(id) {
  const re = new RegExp(`/status/${id}(?:$|[?#])`);
  return tweetArticles().find(a => articleStatusLinks(a).some(x => re.test(x.getAttribute("href") || "")));
}
function redirectedStatusId(originalId) {
  const m = location.pathname.match(/\/status\/(\d+)(?:$|[/?#])/);
  return m && m[1] !== String(originalId) ? m[1] : "";
}
function findTargetPost(id) {
  const direct = findArticle(id);
  if (direct) return { article: direct, id: String(id) };
  const altId = redirectedStatusId(id);
  if (altId) {
    const redirected = findArticle(altId);
    if (redirected) return { article: redirected, id: altId };
  }
  return null;
}
async function waitForPostOrState(id, version, ms = 15000) {
  const start = Date.now();
  const end = start + ms;
  let retried = false;
  while (Date.now() < end) {
    if (cancelled(version)) return { status: "cancelled" };
    const block = blockedPage();
    if (block) return { status: "blocked", block };
    if (loggedOutPage()) return { status: "loggedOut" };
    const target = findTargetPost(id);
    if (target) return { status: "found", ...target };
    if (Date.now() - start >= 2500) {
      if (transientErrorPage()) {
        const retry = !retried && retryButton();
        if (retry) {
          retried = true;
          retry.click();
          await sleep(1500);
          continue;
        }
        return { status: "transient" };
      }
      const emptyReason = confirmedEmptyPostPage();
      if (emptyReason) {
        await sleep(750);
        if (cancelled(version)) return { status: "cancelled" };
        const late = findTargetPost(id);
        if (late) return { status: "found", ...late };
        const lateBlock = blockedPage();
        if (lateBlock) return { status: "blocked", block: lateBlock };
        if (loggedOutPage()) return { status: "loggedOut" };
        if (transientErrorPage()) return { status: "transient" };
        return { status: "unavailable", reason: emptyReason };
      }
    }
    await sleep(250);
  }
  if (cancelled(version)) return { status: "cancelled" };
  const block = blockedPage();
  if (block) return { status: "blocked", block };
  if (loggedOutPage()) return { status: "loggedOut" };
  if (transientErrorPage()) return { status: "transient" };
  const emptyReason = confirmedEmptyPostPage();
  if (emptyReason) return { status: "unavailable", reason: emptyReason };
  const hasAppShell = !!document.querySelector('[data-testid="primaryColumn"], main');
  const hasLoadingSpinner = !!document.querySelector('[data-testid="primaryColumn"] [role="progressbar"]');
  if (hasAppShell && !hasLoadingSpinner) {
    return { status: "unavailable", reason: "did not render or is unavailable" };
  }
  return { status: "transient" };
}
function stateButton(article, type) {
  if (type === "like") {
    if (button(article, "like", true)) return "on";
    if (button(article, "like", false)) return "off";
    return "unknown";
  }
  if (button(article, "repost", true)) return "on";
  if (button(article, "repost", false)) return "off";
  return "unknown";
}
function button(article, type, active) {
  const testId = type === "like" ? (active ? "unlike" : "like") : (active ? "unretweet" : "retweet");
  const byTestId = article.querySelector(`button[data-testid="${testId}"]`);
  if (byTestId) return byTestId;
  const actionKey = type === "like" ? "like" : "retweet";
  const actionWrap = article.querySelector(`[data-engagement-action="${actionKey}"]`);
  const actionBtn = actionWrap && [...actionWrap.querySelectorAll("button, [role='button']")].find(b => visible(b) && b.closest("article") === article);
  if (actionBtn) {
    const pressed = actionBtn.getAttribute("aria-pressed");
    if (pressed === "true") return active ? actionBtn : null;
    if (pressed === "false") return active ? null : actionBtn;
  }
  const activeRe = type === "like" ? /\b(unlike|liked)\b/i : /undo repost|remove repost|\bunretweet\b|\breposted\b/i;
  const inactiveRe = type === "like" ? /^like$|\blike\b/i : /^repost$|^retweet$|\brepost\b|\bretweet\b/i;
  return [...article.querySelectorAll("button")].find(b => {
    if (!visible(b) || b.closest("form")) return false;
    const label = ((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("data-testid") || "")).trim();
    if (active) return activeRe.test(label);
    return !activeRe.test(label) && inactiveRe.test(label);
  });
}
function isOwner(article, username, id) {
  const u = username.toLowerCase();
  const time = article.querySelector("time");
  return articleStatusLinks(article).some(a => {
    const href = (a.getAttribute("href") || "").toLowerCase().split(/[?#]/)[0];
    if (href === `/${u}/status/${id}`) return true;
    return !!time && a.contains(time) && href === `/${u}`;
  });
}
function challengeInDialog() {
  const s = blockedPage(); return s;
}
async function waitFor(test, ms = 7000, interval = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (test()) return true; await sleep(interval); }
  return false;
}
function menuItems(root = document) {
  return [...root.querySelectorAll('[role="menuitem"], [data-slot="xds-menu-item"]')].filter(e =>
    visible(e) && !e.closest('[data-closed]') && !e.hasAttribute("data-disabled") && e.getAttribute("aria-disabled") !== "true"
  );
}
function findMenuRoot(trigger) {
  if (trigger) {
    const controlsId = trigger.getAttribute("aria-controls");
    if (controlsId) {
      const controlled = document.getElementById(controlsId);
      if (controlled && visible(controlled)) return controlled;
    }
    if (trigger.id) {
      const labelled = [...document.querySelectorAll('[role="menu"], [data-slot="xds-menu-content"]')]
        .find(m => visible(m) && m.getAttribute("aria-labelledby") === trigger.id);
      if (labelled) return labelled;
    }
  }
  return [...document.querySelectorAll('[role="menu"][data-open], [data-slot="xds-menu-content"][data-open], [role="menu"], [data-slot="xds-menu-content"]')]
    .find(m => visible(m)) || document;
}
function getMenuItem(re, trigger = null) {
  const root = findMenuRoot(trigger);
  return menuItems(root).find(e => re.test(textOf(e))) || (root !== document ? menuItems(document).find(e => re.test(textOf(e))) : undefined);
}
function findMoreButton(article) {
  const legacy = [...article.querySelectorAll('button[aria-label="More"], [role="button"][aria-label="More"], [data-testid="caret"]')]
    .find(el => visible(el));
  if (legacy) return legacy;
  const iconMatches = [
    ...[...article.querySelectorAll("use")].filter(u => /#icon-more-dots-hor$/i.test(u.getAttribute("href") || u.getAttribute("xlink:href") || "")),
    ...article.querySelectorAll('[data-icon="icon-more-dots-hor"]')
  ];
  const triggers = iconMatches
    .map(icon => icon.closest('button, [role="button"], [data-slot="xds-menu-trigger"], [aria-haspopup="menu"]'))
    .filter(el => el && visible(el) && el.closest("article") === article && !el.closest('[data-testid="quoteTweet"]'));
  if (triggers.length) {
    return triggers.find(el => !el.closest('[role="link"]')) || triggers[0];
  }
  return [...article.querySelectorAll('button[aria-haspopup="menu"], [role="button"][aria-haspopup="menu"], [data-slot="xds-menu-trigger"]')]
    .find(el => visible(el) && el.closest("article") === article && !el.closest('[data-testid="quoteTweet"]') && /^more\b/i.test(el.getAttribute("aria-label") || ""));
}
function findDeleteMenuItem(trigger = null) {
  const byExact = getMenuItem(/^delete$/i, trigger);
  if (byExact) return byExact;
  const byText = getMenuItem(/\bdelete\b/i, trigger);
  if (byText) return byText;
  const hasTrashIcon = item => !!item.querySelector('[data-icon="icon-trashcan"]') || [...item.querySelectorAll("use")].some(u => /#icon-trashcan$/i.test(u.getAttribute("href") || u.getAttribute("xlink:href") || ""));
  const root = findMenuRoot(trigger);
  return menuItems(root).find(hasTrashIcon) || (root !== document ? menuItems(document).find(hasTrashIcon) : undefined);
}
function findDeleteConfirmButton() {
  const legacy = document.querySelector('button[data-testid="confirmationSheetConfirm"], [data-testid="confirmationSheetConfirm"]');
  if (legacy && visible(legacy)) return legacy;
  const dialogs = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"], [data-slot="xds-modal-surface"]')].filter(d => visible(d));
  for (const dialog of dialogs) {
    if (dialog.querySelector('input[autocomplete="username"], input[type="password"], article')) continue;
    const buttons = [...dialog.querySelectorAll('button, [role="button"]')].filter(b => visible(b) && !b.disabled && b.getAttribute("aria-disabled") !== "true");
    if (!buttons.length || buttons.length > 4) continue;
    if (/delete/i.test(textOf(dialog))) {
      const byLabel = buttons.find(b => /^delete(?:\s+(?:post|tweet))?$/i.test(textOf(b)));
      if (byLabel) return byLabel;
    }
    if (buttons.length >= 2 && buttons.length <= 3) {
      const destructive = buttons.find(b => b.matches('[data-slot="xds-button"]') && /destructive/i.test(b.className || ""));
      if (destructive) return destructive;
    }
  }
  return null;
}
function pressControl(el) {
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const pointerInit = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
  const mouseInit = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, detail: 1 };
  if (typeof PointerEvent === "function") {
    el.dispatchEvent(new PointerEvent("pointerover", { ...pointerInit, buttons: 0 }));
    el.dispatchEvent(new MouseEvent("mouseover", { ...mouseInit, buttons: 0 }));
    el.dispatchEvent(new PointerEvent("pointermove", { ...pointerInit, buttons: 0 }));
    el.dispatchEvent(new MouseEvent("mousemove", { ...mouseInit, buttons: 0 }));
    el.dispatchEvent(new PointerEvent("pointerdown", { ...pointerInit, buttons: 1 }));
  } else {
    el.dispatchEvent(new MouseEvent("mouseover", { ...mouseInit, buttons: 0 }));
    el.dispatchEvent(new MouseEvent("mousemove", { ...mouseInit, buttons: 0 }));
  }
  el.dispatchEvent(new MouseEvent("mousedown", { ...mouseInit, buttons: 1 }));
  if (typeof PointerEvent === "function") el.dispatchEvent(new PointerEvent("pointerup", { ...pointerInit, buttons: 0 }));
  el.dispatchEvent(new MouseEvent("mouseup", { ...mouseInit, buttons: 0 }));
  el.dispatchEvent(new MouseEvent("click", { ...mouseInit, buttons: 0 }));
}
function menuOpenedFor(trigger) {
  if (trigger?.getAttribute("aria-expanded") === "true" || trigger?.hasAttribute("data-popup-open")) return true;
  if (menuItems(findMenuRoot(trigger)).length) return true;
  return !![...document.querySelectorAll('[role="menu"][data-open], [data-slot="xds-menu-content"][data-open]')].find(m => visible(m));
}
async function openMenuTrigger(trigger, hasTarget, ms = 2000) {
  trigger.click();
  if (await waitFor(() => !!hasTarget() || menuOpenedFor(trigger), 600, 100)) {
    if (hasTarget()) return true;
    return await waitFor(() => !!hasTarget(), Math.max(400, ms - 600), 100);
  }
  if (!trigger.isConnected) return false;
  pressControl(trigger);
  return await waitFor(() => !!hasTarget(), ms, 100);
}
function dismissMenus() {
  const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
  target?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }));
  document.body?.click();
}
function tweetDate(article) {
  const value = article.querySelector("time")?.getAttribute("datetime");
  if (value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const raw = textOf(articleStatusLink(article));
  if (!raw) return null;
  const rel = raw.match(/^(\d+)\s*([smhd])$/i);
  if (rel) {
    const n = Number(rel[1]);
    const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[rel[2].toLowerCase()];
    return unit ? new Date(Date.now() - n * unit) : null;
  }
  const parts = raw.split("·").map(s => s.trim()).filter(Boolean);
  const datePart = parts.length > 1 ? parts[parts.length - 1] : parts[0];
  const withYear = /\b\d{4}\b/.test(datePart) ? datePart : `${datePart}, ${new Date().getFullYear()}`;
  const parsed = new Date(parts.length > 1 ? `${withYear} ${parts[0]}` : withYear);
  if (!Number.isNaN(parsed.getTime())) return parsed;
  const fallback = new Date(withYear);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}
function protectedKeyword(article, rawKeywords, mode) {
  const node = article.querySelector('[data-testid="tweetText"]') || [...article.querySelectorAll('[class*="letterforms-chirp"][dir="auto"]')].find(el => !el.closest("form"));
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
    if (div.closest("form")) continue;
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
async function undoRepostControl(id, version, allowProbe = false) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (cancelled(version)) return { cancelled: true };
    let article = findArticle(id);
    if (!article || !article.isConnected) return { error: "The repost card disappeared before confirmation." };
    let state = stateButton(article, "repost");
    if (!allowProbe) {
      if (state === "off") return { ok: true };
      if (state !== "on") return { error: "The active repost state could not be verified." };
    }
    article.scrollIntoView({ block: "center", behavior: "instant" }); await sleep(350);
    article = findArticle(id) || article;
    const control = button(article, "repost", true) || (allowProbe ? button(article, "repost", false) : null);
    if (!control || !visible(control)) { await sleep(300); continue; }
    if (control.disabled || control.getAttribute("aria-disabled") === "true") return { disabled: true };
    control.scrollIntoView({ block: "center", behavior: "instant" }); await sleep(250);
    if (cancelled(version)) return { cancelled: true };
    let confirmUndo = null;
    let confirmRepost = null;
    const findRepostOption = () => {
      confirmUndo = document.querySelector('div[role="menuitem"][data-testid="unretweetConfirm"]') || document.querySelector('[data-testid="unretweetConfirm"]') || getMenuItem(/undo repost|remove repost|unretweet/i, control);
      confirmRepost = document.querySelector('div[role="menuitem"][data-testid="retweetConfirm"]') || document.querySelector('[data-testid="retweetConfirm"]') || getMenuItem(/^(repost|retweet)$/i, control);
      return confirmUndo || confirmRepost;
    };
    await openMenuTrigger(control, findRepostOption, 2000);
    if (blockedPage()) return { challenge: true };
    if (confirmRepost && !confirmUndo) {
      dismissMenus();
      await sleep(300);
      return { notReposted: true };
    }
    if (!confirmUndo) { dismissMenus(); await sleep(500); continue; }
    if (cancelled(version)) { dismissMenus(); return { cancelled: true }; }
    confirmUndo.scrollIntoView({ block: "nearest", behavior: "instant" });
    confirmUndo.focus?.({ preventScroll: true });
    pressControl(confirmUndo);
    const isUnreposted = () => stateButton(findArticle(id) || article, "repost") === "off";
    if (!await waitFor(() => isUnreposted() || !!blockedPage(), 800, 100) && confirmUndo.isConnected && visible(confirmUndo)) {
      confirmUndo.focus?.({ preventScroll: true });
      confirmUndo.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true }));
      confirmUndo.click();
    }
    if (isUnreposted() || await waitFor(() => isUnreposted() || !!blockedPage(), 7200, 200)) {
      const block = !isUnreposted() && blockedPage();
      if (block) return block === "rate" ? { rateLimited: true, retryAfterMs: lastRateLimitRetryMs } : { challenge: true };
      return { ok: true };
    }
    if (blockedPage()) return blockedPage() === "rate" ? { rateLimited: true, retryAfterMs: lastRateLimitRetryMs } : { challenge: true };
    return { error: "X did not visibly confirm the repost state changed after confirmation." };
  }
  return allowProbe ? { notReposted: true } : { error: "Undo repost did not verify after four attempts." };
}
async function run(m) {
  const version = cancelVersion;
  const { item, username, dryRun, actions } = m;
  const timeline = m.timelinePrefs || null;
  const pageBlock = blockedPage();
  if (pageBlock) return { challenge: pageBlock === "challenge", rateLimited: pageBlock === "rate", message: `Stopped: X appears to show a ${pageBlock === "rate" ? "rate limit" : "security challenge"}.` };
  if (loggedOutPage()) return { challenge: true, message: "Stopped: X appears to be signed out. Sign in to your X account, then resume." };
  const lookup = await waitForPostOrState(item.id, version, 15000);
  if (lookup.status === "cancelled") return { cancelled: true, message: `Paused or stopped while loading ${item.id}.` };
  if (lookup.status === "blocked") return { challenge: lookup.block === "challenge", rateLimited: lookup.block === "rate", message: `Stopped: X appears to show a ${lookup.block === "rate" ? "rate limit" : "security challenge"}.` };
  if (lookup.status === "loggedOut") return { challenge: true, message: "Stopped: X appears to be signed out. Sign in to your X account, then resume." };
  if (lookup.status === "transient") return { skipped: 1, transient: true, message: `X showed a temporary loading error for ${item.id}; skipped without marking done.` };
  if (lookup.status !== "found") return { skipped: 1, unavailable: true, message: `Post ${item.id} is already empty or unavailable (${lookup.reason}); skipped.` };
  let article = lookup.article;
  const targetId = lookup.id;
  if (cancelled(version)) return { cancelled: true, message: `Paused or stopped while loading ${item.id}.` };
  article.scrollIntoView({ block: "center", behavior: "instant" }); await sleep(500);
  if (cancelled(version)) return { cancelled: true, message: `Paused or stopped while inspecting ${item.id}.` };
  const checkUnlike = timeline ? !!timeline.unlikePosts : !!actions.unlike;
  const checkUndoRepost = timeline ? true : !!actions.undoRepost;
  const archiveRepost = !timeline && item.archiveRepost === true;
  await waitFor(() => {
    const cur = findArticle(targetId) || article;
    const likeReady = !checkUnlike || stateButton(cur, "like") !== "unknown";
    const repostStateNow = stateButton(cur, "repost");
    const repostReady = archiveRepost && checkUndoRepost
      ? repostStateNow === "on"
      : (!checkUndoRepost || repostStateNow !== "unknown");
    return likeReady && repostReady;
  }, archiveRepost && checkUndoRepost ? 3500 : 3000);
  article = findArticle(targetId) || article;
  const own = isOwner(article, username, targetId);
  const likeState = stateButton(article, "like"), repostState = stateButton(article, "repost");
  if ((checkUnlike && likeState === "unknown") || (checkUndoRepost && repostState === "unknown")) return { skipped: 1, message: `Could not verify current controls for ${item.id}; skipped safely.` };
  const repostActive = repostState === "on";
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
    const canProbeRepost = archiveRepost && !!actions.undoRepost && repostState !== "unknown";
    if (actions.undoRepost && (repostActive || canProbeRepost)) planned.push("undo repost");
    // An RT entry in tweets.js is a repost candidate, even when X no longer
    // renders an active unretweet button. Do not turn that ambiguity into a
    // deletion of a post that happens to be owned by the account.
    if (actions.deleteOwn && own && !archiveRepost) planned.push("delete own post");
    if (archiveRepost && !repostActive && !planned.length) {
      return {
        skipped: 1,
        verified: {
          unliked: !!actions.unlike && likeState === "off",
          unreposted: !!actions.undoRepost && repostState === "off",
          noDelete: !!actions.deleteOwn
        },
        message: `Skipped archive repost ${item.id}: X does not currently show an active Undo repost control, so no delete was attempted.`
      };
    }
  }
  let extraResults = [];
  if (!timeline && m.cleanAllOnPage && !m._isExtra && !cancelled(version)) {
    const seenExtras = new Set([String(item.id), String(targetId)]);
    for (const extraArticle of tweetArticles()) {
      if (cancelled(version)) break;
      const extraId = loadedArticleId(extraArticle);
      if (!extraId || seenExtras.has(extraId)) continue;
      seenExtras.add(extraId);
      if (!isOwner(extraArticle, username, extraId)) continue;
      const extraRes = await run({ ...m, item: { id: extraId, kind: "tweet", archiveRepost: false }, _isExtra: true });
      extraResults.push({ id: extraId, result: extraRes });
      if (extraRes.challenge || extraRes.rateLimited || extraRes.cancelled) {
        return {
          extraResults,
          challenge: !!extraRes.challenge,
          rateLimited: !!extraRes.rateLimited,
          retryAfterMs: extraRes.retryAfterMs || 0,
          cancelled: !!extraRes.cancelled,
          message: extraRes.message
        };
      }
      if (!dryRun) await sleep(1200);
    }
    article = findArticle(targetId) || article;
  }
  if (dryRun) {
    const dry = { skipped: planned.length ? 0 : 1, message: `DRY RUN ${item.id}: ${planned.length ? `would ${planned.join(", then ")}` : "no enabled actions match current state"}; ownership ${own ? "verified" : "not yours"}.` };
    if (extraResults.length) dry.extraResults = extraResults;
    return dry;
  }
  let changes = [];
  if ((timeline ? timeline.unlikePosts : actions.unlike) && likeState === "on") {
    const control = button(article, "like", true); if (!control) return { errors: 1, message: `Unlike control disappeared for ${item.id}; skipped.` };
    control.click();
    if (!await waitFor(() => stateButton(findArticle(targetId) || article, "like") === "off" || !!blockedPage(), 8000)) {
      return { errors: 1, message: `Unlike did not verify for ${item.id}; skipped.` };
    }
    const block = blockedPage();
    if (block) return { challenge: block === "challenge", rateLimited: block === "rate", retryAfterMs: lastRateLimitRetryMs, message: `Stopped: X returned a ${block === "rate" ? "rate limit (429 / Too many requests)" : "security challenge"} while unliking ${item.id}.` };
    changes.push("unliked"); await sleep(900);
  }
  if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped while processing ${item.id}.` };
  const tryUndoRepost = timeline ? (repostActive && timeline.deleteReposts) : (actions.undoRepost && (repostActive || archiveRepost));
  if (tryUndoRepost) {
    const result = await undoRepostControl(targetId, version, !timeline && archiveRepost);
    if (result.cancelled) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before confirming repost removal of ${item.id}.` };
    if (result.challenge) {
      const rate = recentRateLimit() || blockedPage() === "rate";
      return { ...countChanges(changes), challenge: !rate, rateLimited: rate, retryAfterMs: lastRateLimitRetryMs, message: rate ? `Stopped: X returned a rate limit (429 / Too many requests) while removing repost ${item.id}.` : `X displayed a challenge while removing repost ${item.id}.` };
    }
    if (result.disabled) return { ...countChanges(changes), skipped: 1, message: `Skipped repost ${item.id}: Undo repost button is disabled on X.` };
    if (!result.notReposted) {
      if (!result.ok) {
        const block = blockedPage();
        if (block) return { ...countChanges(changes), challenge: block === "challenge", rateLimited: block === "rate", retryAfterMs: lastRateLimitRetryMs, message: `Stopped: X returned a ${block === "rate" ? "rate limit (429 / Too many requests)" : "security challenge"} while removing repost ${item.id}.` };
        return { ...countChanges(changes), errors: 1, message: `${result.error} Item ${item.id} was skipped.` };
      }
      changes.push("repostUndone");
      if (timeline) return { ...countChanges(changes), message: `Verified repost removal for ${item.id}.` };
      await sleep(700);
    }
  }
  if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped while processing ${item.id}.` };
  const shouldDelete = timeline
    ? !repostActive && planned.includes("delete own post")
    : actions.deleteOwn && own && !archiveRepost;
  if (shouldDelete) {
    article = findArticle(targetId) || article;
    if (!isOwner(article, username, targetId)) {
      return {
        ...countChanges(changes),
        skipped: 1,
        verified: timeline ? undefined : {
          unliked: !!actions.unlike && (likeState === "off" || changes.includes("unliked")),
          unreposted: !!actions.undoRepost && (repostState === "off" || changes.includes("repostUndone")),
          noDelete: false
        },
        message: `Ownership could not be reconfirmed for ${item.id}; delete skipped.`
      };
    }
    let deleted = false;
    let lastStep = "find More button";
    for (let attempt = 1; attempt <= 4 && !deleted; attempt++) {
      if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before deleting ${item.id}.` };
      article = findArticle(targetId) || article;
      if (!article || !article.isConnected) { lastStep = "find post card"; await sleep(300); continue; }
      const caret = findMoreButton(article);
      if (!caret) { lastStep = "find More button"; await sleep(300); continue; }
      caret.scrollIntoView({ block: "center", behavior: "instant" });
      await sleep(150);
      if (cancelled(version)) return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before opening menu for ${item.id}.` };
      let del = null;
      await openMenuTrigger(caret, () => (del = findDeleteMenuItem(caret)), 2000);
      if (!del) { lastStep = menuOpenedFor(caret) ? "find Delete menu item" : "open More menu"; dismissMenus(); await sleep(500); continue; }
      if (cancelled(version)) { dismissMenus(); return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before selecting delete for ${item.id}.` }; }
      del.scrollIntoView({ block: "nearest", behavior: "instant" });
      del.focus?.({ preventScroll: true });
      pressControl(del);
      let confirm = null;
      if (!await waitFor(() => !!(confirm = findDeleteConfirmButton()), 800, 100) && del.isConnected && visible(del)) {
        del.focus?.({ preventScroll: true });
        del.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true }));
        del.click();
      }
      if (!confirm) await waitFor(() => !!(confirm = findDeleteConfirmButton()), 2000, 100);
      if (!confirm) { lastStep = "find Delete confirmation button"; dismissMenus(); await sleep(500); continue; }
      if (cancelled(version)) { dismissMenus(); return { ...countChanges(changes), cancelled: true, message: `Paused or stopped before confirming deletion of ${item.id}.` }; }
      const deleteStartedAt = Date.now();
      window.dispatchEvent(new CustomEvent("xac:block-home-nav", { detail: { durationMs: 6000 } }));
      confirm.click();
      const isDeleted = () => !findArticle(targetId)
        || /Post deleted|Your post was deleted|This post was deleted/i.test(document.body.innerText)
        || lastDeleteOkAt >= deleteStartedAt;
      if (!await waitFor(() => isDeleted() || !!blockedPage(), 800, 100) && confirm.isConnected && visible(confirm)) {
        pressControl(confirm);
      }
      if (isDeleted() || await waitFor(() => isDeleted() || !!blockedPage(), 9200, 200)) {
        const block = !isDeleted() && blockedPage();
        if (block) return { ...countChanges(changes), challenge: block === "challenge", rateLimited: block === "rate", retryAfterMs: lastRateLimitRetryMs, message: `Stopped: X returned a ${block === "rate" ? "rate limit (429 / Too many requests)" : "security challenge"} while deleting ${item.id}.` };
        deleted = true;
        changes.push("deleted");
      } else {
        const block = blockedPage();
        if (block) return { ...countChanges(changes), challenge: block === "challenge", rateLimited: block === "rate", retryAfterMs: lastRateLimitRetryMs, message: `Stopped: X returned a ${block === "rate" ? "rate limit (429 / Too many requests)" : "security challenge"} while deleting ${item.id}.` };
        return { ...countChanges(changes), errors: 1, message: `X did not visibly confirm deletion for ${item.id}; skipped.` };
      }
    }
    if (!deleted) return { ...countChanges(changes), errors: 1, message: `Delete did not verify after four attempts for ${item.id} (last step: ${lastStep}).` };
  }
  const verified = timeline ? undefined : (
    changes.includes("deleted")
      ? { gone: true }
      : {
          unliked: !!actions.unlike && (likeState === "off" || changes.includes("unliked")),
          unreposted: !!actions.undoRepost && (repostState === "off" || changes.includes("repostUndone")),
          noDelete: !!actions.deleteOwn && (!own || archiveRepost)
        }
  );
  const mainResult = {
    ...countChanges(changes),
    skipped: changes.length ? 0 : 1,
    verified,
    message: `${changes.length ? `Verified ${changes.join(", ")}` : "No changes needed"} for ${item.id}${own ? " (account ownership verified)" : ""}.`
  };
  if (extraResults.length) mainResult.extraResults = extraResults;
  return mainResult;
}
function loadedArticleId(article) {
  const link = articleStatusLink(article);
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
    const articles = tweetArticles();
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
      if (result.challenge || result.rateLimited) return;
      if (!result.cancelled) seen.add(target.id);
      if (cancelled(version)) return;
      if (result.skipped || result.errors) continue;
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
function setNetFilterActive(active) {
  window.dispatchEvent(new CustomEvent("xac:set-active", { detail: { active: !!active } }));
}
chrome.runtime.sendMessage({ type: "IS_ACTIVE_TAB" }).then(r => setNetFilterActive(!!r?.active)).catch(() => {});
chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (m.type === "CANCEL") { cancelVersion++; if (waitTimer) clearTimeout(waitTimer); waitTimer = null; setNetFilterActive(false); respond({ ok: true }); return; }
  if (m.type === "SET_NET_ACTIVE") { setNetFilterActive(!!m.active); respond({ ok: true }); return; }
  if (m.type === "WAIT_NEXT") { const version = cancelVersion; if (waitTimer) clearTimeout(waitTimer); waitTimer = setTimeout(() => { waitTimer = null; if (!cancelled(version)) chrome.runtime.sendMessage({ type: "NEXT_ITEM_READY", runToken: m.runToken }); }, Math.max(0, Number(m.delayMs) || 0)); respond({ ok: true }); return; }
  if (m.type === "CLEAN_LOADED") { setNetFilterActive(true); cleanLoaded(m).finally(() => setNetFilterActive(false)).catch(e => chrome.runtime.sendMessage({ type: "LOADED_ITEM", itemId: "", runToken: m.runToken, result: { errors: 1, message: `Loaded-page scan error: ${e.message}` } })); respond({ ok: true }); return true; }
  if (m.type === "CHECK_PAGE") { if (/\/status\/\d+/.test(location.pathname)) chrome.runtime.sendMessage({ type: "PAGE_READY" }).catch(() => {}); respond({ ok: true }); return; }
  if (m.type === "PROCESS") { setNetFilterActive(true); run(m).then(result => chrome.runtime.sendMessage({ type: "ITEM_RESULT", itemId: m.item.id, runToken: m.runToken, result })).catch(e => chrome.runtime.sendMessage({ type: "ITEM_RESULT", itemId: m.item.id, runToken: m.runToken, result: { errors: 1, message: `Page processing error: ${e.message}` } })); respond({ ok: true }); return true; }
});
if (/\/status\/\d+/.test(location.pathname)) {
  chrome.runtime.sendMessage({ type: "PAGE_READY" }).catch(() => {});
}
