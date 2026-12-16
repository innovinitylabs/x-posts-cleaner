(() => {
  if (window.__xacNetMonitorInstalled) return;
  window.__xacNetMonitorInstalled = true;

  function parseRetryAfter(header) {
    if (!header) return 0;
    const secs = Number(header);
    if (!Number.isNaN(secs) && secs > 0) return secs * 1000;
    const dateMs = Date.parse(header);
    return !Number.isNaN(dateMs) && dateMs > Date.now() ? dateMs - Date.now() : 0;
  }

  function emitRateLimit(detail) {
    try {
      window.dispatchEvent(new CustomEvent("xac:rate-limit", { detail }));
    } catch {}
  }

  function emitDeleteOk(url) {
    try {
      window.dispatchEvent(new CustomEvent("xac:delete-ok", { detail: { url } }));
    } catch {}
  }

  let blockHomeUntil = 0;
  let netFilterActive = false;
  window.addEventListener("xac:block-home-nav", e => {
    const ms = Math.max(0, Number(e?.detail?.durationMs) || 0);
    blockHomeUntil = ms > 0 ? Date.now() + ms : 0;
  });
  window.addEventListener("xac:set-active", e => {
    netFilterActive = !!e?.detail?.active;
  });

  const NOISY_GQL_OPS = new Set([
    "HomeTimeline",
    "HomeLatestTimeline",
    "ExplorePage",
    "Trends",
    "GenericTimelineById",
    "WhoToFollow",
    "ConnectTabTimeline",
    "NotificationsTimeline",
    "ViewerUserNotifications",
    "DataSaverMode",
    "FetchUnreadCount"
  ]);

  function shouldBlockBackgroundRequest(url) {
    if (!netFilterActive || typeof url !== "string") return false;
    try {
      const u = new URL(url, location.origin);
      if (!/(^|\.)(x|twitter)\.com$/i.test(u.hostname)) return false;
      const p = u.pathname;
      if (/^\/i\/api\/1\.1\/jot\//i.test(p)) return true;
      if (/^\/i\/api\/1\.1\/live_pipeline\//i.test(p)) return true;
      if (/^\/i\/api\/(1\.1|2)\/badge_count\//i.test(p)) return true;
      if (/^\/i\/api\/2\/notifications\//i.test(p)) return true;
      const gql = p.match(/^\/i\/api\/graphql\/[^/]+\/([^/?]+)/i);
      if (gql) {
        const op = gql[1];
        if (NOISY_GQL_OPS.has(op) || /^Grok/i.test(op)) return true;
      }
    } catch {}
    return false;
  }

  function isOnStatusPage() {
    return /\/status\/\d+/i.test(location.pathname);
  }

  function isBlockedHomeTarget(url) {
    if (Date.now() > blockHomeUntil || !isOnStatusPage()) return false;
    if (!url) return false;
    try {
      const u = new URL(String(url), location.origin);
      return u.origin === location.origin && !/\/status\/\d+/i.test(u.pathname);
    } catch {
      return false;
    }
  }

  if (window.navigation && typeof window.navigation.addEventListener === "function") {
    window.navigation.addEventListener("navigate", e => {
      try {
        if (Date.now() <= blockHomeUntil && e.cancelable) {
          const dest = e.destination?.url;
          if (isBlockedHomeTarget(dest) || (e.navigationType === "traverse" && isOnStatusPage())) {
            e.preventDefault();
          }
        }
      } catch {}
    });
  }

  const origPushState = history.pushState;
  const origReplaceState = history.replaceState;
  const origBack = history.back;
  const origGo = history.go;
  history.pushState = function (state, unused, url) {
    if (isBlockedHomeTarget(url)) return;
    return origPushState.apply(this, arguments);
  };
  history.replaceState = function (state, unused, url) {
    if (isBlockedHomeTarget(url)) return;
    return origReplaceState.apply(this, arguments);
  };
  history.back = function () {
    if (Date.now() <= blockHomeUntil && isOnStatusPage()) return;
    return origBack.apply(this, arguments);
  };
  history.go = function (delta) {
    if (Date.now() <= blockHomeUntil && isOnStatusPage() && Number(delta) < 0) return;
    return origGo.apply(this, arguments);
  };

  function isXApiUrl(url) {
    return typeof url === "string" && /^https:\/\/([^/]+\.)?(x|twitter)\.com\//i.test(url);
  }

  const origSendBeacon = navigator.sendBeacon?.bind(navigator);
  if (typeof origSendBeacon === "function") {
    navigator.sendBeacon = function (url, data) {
      if (shouldBlockBackgroundRequest(String(url || ""))) return true;
      return origSendBeacon(url, data);
    };
  }

  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = async function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : (args[0]?.url || "");
      if (shouldBlockBackgroundRequest(reqUrl)) {
        return new Response('{"data":{}}', { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const response = await origFetch.apply(this, args);
      try {
        const finalUrl = reqUrl || response?.url || "";
        if (response && response.ok && /\/DeleteTweet(?:$|[?/])/i.test(finalUrl)) {
          response.clone().text().then(text => {
            if (!/"errors"\s*:\s*\[/.test(text)) emitDeleteOk(finalUrl);
          }).catch(() => {});
        } else if (response && (response.status === 429 || (isXApiUrl(finalUrl) && response.status >= 400))) {
          if (response.status === 429) {
            emitRateLimit({
              status: 429,
              retryAfterMs: parseRetryAfter(response.headers?.get("retry-after")),
              url: finalUrl
            });
          } else if (/\/i\/api\//i.test(finalUrl)) {
            response.clone().text().then(text => {
              if (/rate limit|too many requests|"code"\s*:\s*88\b/i.test(text)) {
                emitRateLimit({ status: response.status, retryAfterMs: 0, url: finalUrl });
              }
            }).catch(() => {});
          }
        }
      } catch {}
      return response;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xacUrl = typeof url === "string" ? url : String(url || "");
    return origOpen.apply(this, [method, url, ...rest]);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("loadend", function () {
      try {
        const url = this.responseURL || this.__xacUrl || "";
        if (this.status === 429) {
          emitRateLimit({
            status: 429,
            retryAfterMs: parseRetryAfter(this.getResponseHeader("retry-after")),
            url
          });
        } else if (this.status >= 400 && /\/i\/api\//i.test(url)) {
          const text = typeof this.responseText === "string" ? this.responseText : "";
          if (/rate limit|too many requests|"code"\s*:\s*88\b/i.test(text)) {
            emitRateLimit({ status: this.status, retryAfterMs: 0, url });
          }
        }
      } catch {}
    }, { once: true });
    return origSend.apply(this, args);
  };
})();
