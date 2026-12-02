(function (root) {
  function parseArchiveText(source, kind) {
    if (typeof source !== "string" || !source.trim()) throw new Error("The selected file is empty.");
    // Twitter exports wrap JSON in assignments such as window.YTD.tweets.part0 = [...];
    const first = source.indexOf("[");
    const obj = source.indexOf("{");
    const start = first < 0 ? obj : obj < 0 ? first : Math.min(first, obj);
    if (start < 0) throw new Error("No JSON array or object was found in this file.");
    let parsed;
    try { parsed = JSON.parse(source.slice(start).trim().replace(/;\s*$/, "")); }
    catch (e) { throw new Error("Could not parse the archive JSON: " + e.message); }
    const rows = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.tweets) ? parsed.tweets
      : Array.isArray(parsed.likes) ? parsed.likes
      : Array.isArray(parsed.posts) ? parsed.posts
      : Array.isArray(parsed.data) ? parsed.data
      : Array.isArray(parsed.items) ? parsed.items
      : null;
    if (!rows) throw new Error("Expected a Twitter archive array, for example window.YTD.tweets.part0 = [...].");
    const seen = new Set(), records = [];
    for (const row of rows) {
      if (typeof row === "string" || typeof row === "number") {
        const raw = String(row).trim();
        const urlMatch = raw.match(/\/status\/(\d{5,25})/);
        const id = urlMatch ? urlMatch[1] : raw;
        if (!/^\d{5,25}$/.test(id) || seen.has(id)) continue;
        seen.add(id);
        records.push({ id, kind: kind || "tweet", archiveRepost: false });
        continue;
      }
      const data = row && (row.tweet || row.like || row);
      if (!data || typeof data !== "object") continue;
      const id = String(data.id_str || data.id || data.tweetId || "").trim();
      if (!/^\d{5,25}$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const text = String(data.full_text || data.fullText || data.text || "");
      // Twitter's export stores many older repost records as text beginning
      // "RT @..." while leaving `retweeted` false. Keep that signal so the
      // runner never mistakes one for a normal post eligible for deletion.
      const archiveRepost = !!data.retweeted || /^RT\s+@/i.test(text);
      records.push({
        id,
        kind: kind || (row.like ? "like" : "tweet"),
        archiveRepost
      });
    }
    if (!records.length) throw new Error("No valid post IDs were found. Choose tweets.js or like.js from the extracted X archive.");
    return records;
  }
  if (typeof module !== "undefined") module.exports = { parseArchiveText };
  root.ArchiveParser = { parseArchiveText };
})(typeof globalThis !== "undefined" ? globalThis : this);
