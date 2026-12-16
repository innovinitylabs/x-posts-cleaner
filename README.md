# X Archive Cleaner

A Chrome Manifest V3 extension for reviewing and cleaning up your X (formerly Twitter) posts, reposts, and likes using X’s visible page controls. It does not call private X APIs or send background deletion requests—every action interacts with the live X web interface and verifies the result in the page before moving on.

**Dry run is enabled by default.** Run a dry run first to verify ownership detection, filters, and controls before switching to live mode.

---

## Features

- **Two cleanup modes** with independently saved settings:
  - **Archive cleanup**: Imports `tweets.js` and/or `like.js` from your X archive export (deduplicating IDs) and visits each post sequentially at `x.com/{username}/status/{id}`.
  - **Timeline bulk delete**: Scans and scrolls through posts already loaded on an open X profile or timeline tab with date, keyword, and reply filters.
- **Supports X’s current XDS / Base UI & legacy DOM**: Detects posts, quote posts, `More` menus, `Delete` confirmations, and `data-engagement-action` like/repost controls.
- **Remembered done history**: Live-mode completed actions and confirmed empty/unavailable links are saved per account in Chrome’s `storage.local` (`cleanerDoneHistory`), so re-runs and re-imports fast-forward past already-finished items.
- **Skip reposts on demand**: Exclude `RT @…` entries before importing `tweets.js`, or click **Skip reposts** when paused/idle to strip remaining archive reposts from the queue without affecting your position.
- **Clean thread/page extras**: Optional toggle (**Also clean my other visible posts on each opened page**) to also clean your other visible owned posts on an opened status page and mark them done in history.
- **Editable while paused**: Pause a run, change **Dry run**, actions, navigation mode, wait times, or filters, and click **Resume** to continue with the updated settings.
- **Automatic rate-limit cooldown**: A `MAIN`-world network observer (`net-monitor.js`) watches for HTTP `429` / rate-limit responses and automatically pauses for `Retry-After` (or escalating 5 → 10 → 15 minute cooldowns) before retrying—halting for manual review only on sign-in or security challenges.

---

## Install in Chrome

1. Clone or download this `x-archive-cleaner` folder to a permanent location on your computer.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode** (top-right).
4. Click **Load unpacked** and select the `x-archive-cleaner` folder.
5. Sign in to your X account in a normal Chrome tab.

---

## Download Your X Archive

If you want to use **Archive cleanup**, export your data from X first:

1. Open X (`x.com`) and go to **More** → **Settings and privacy** → **Your account** → **Download an archive of your data**.
2. Confirm your password / verification code and click **Request archive**.
3. When X notifies you that the export is ready (often up to 24 hours), download and unzip the archive `.zip` file.
4. Inside the extracted folder, locate `data/tweets.js` and/or `data/like.js` to import into the extension.

---

## User Manual

### 1. Common Setup
1. Open the extension popup.
2. Enter your **Account username** without `@`.
3. Keep **Dry run** checked for your first pass (logs what *would* happen without clicking Like/Repost/Delete). Uncheck **Dry run** when ready for live changes.

### 2. Archive Cleanup Tab
1. **Import archive**: Click **Choose tweets.js** and/or **Choose like.js** from your extracted X archive (`data/tweets.js`, `data/like.js`).
   - Uncheck **Include archive repost entries (`RT @…`)** before importing `tweets.js` if you want to skip reposts from the start.
   - Re-importing a file replaces that file’s previous entries in the queue.
2. **Actions**:
   - **Unlike posts currently liked**: Unlikes active likes.
   - **Undo reposts currently active**: Undoes active reposts (`RT @…` entries are only unreposted if X shows an active Undo repost control; they are never deleted as own posts).
   - **Delete only posts owned by this account**: Deletes posts only after confirming your username owns the post permalink.
   - **Also clean my other visible posts on each opened page**: Before deleting the opened post, cleans other visible posts owned by you on that same opened page (such as replies in a thread) and remembers them so the queue skips them later.
3. **Archive navigation**:
   - **Reuse the current X tab**: Processes posts in your currently active X tab (open X in that tab before starting).
   - **Use a dedicated X tab**: Opens and reuses a separate X tab for cleanup.
4. **Wait times**: Set minimum and maximum wait (in seconds, default `30`–`90`). A random wait in this range is used between posts, plus a 5–15 minute break every 50 modified posts.
5. Click **Start archive cleanup**.

### 3. Timeline Bulk Delete Tab
1. Open the X profile or timeline tab you want to clean.
2. Select actions (**Unlike posts currently liked**, **Delete my posts**, **Undo my reposts**) and whether **Apply keyword protection to reposts** should apply.
3. Set optional filters:
   - **Date range**: **Delete posts before** / **Delete posts after** (`after` must be earlier than `before`).
   - **Keywords to keep**: One per line or comma-separated, with **Partial phrase** or **Whole word** matching.
   - **Reply selection**: All posts, Replies only, Non-replies only, Replies to others, or Replies to myself.
4. Set minimum and maximum wait (in seconds) between eligible posts.
5. Click **Start timeline cleanup**. The script scrolls as X loads more posts and finishes after 30 consecutive scroll checks with no eligible cards.

### 4. Controls, Editing While Paused & Queue Management
- **Pause / Resume / Stop**:
  - **Pause** saves your current queue position. While paused (or halted/stopped), you can modify **Dry run**, **Username**, actions, wait times, tab mode, or timeline filters—clicking **Resume** applies your updated settings.
  - **Stop** ends the active run while keeping your archive queue position saved so you can resume later.
- **Skip reposts**: Removes all remaining `archiveRepost` (`RT @…`) entries from the loaded queue (available when idle, paused, halted, or stopped) and adjusts your queue index cleanly.
- **Clear queue**: Clears the loaded archive queue (requires a two-click confirmation; keeps remembered done history).
- **Clear remembered**: Clears saved `cleanerDoneHistory` for the entered username (or all accounts if blank; requires a two-click confirmation).

### 5. Rate Limits & Challenges
- **HTTP `429` / Too many requests**: The extension automatically waits (`Retry-After` if provided, otherwise 5 → 10 → 15 minutes) and retries/resumes automatically via Chrome alarms. It also blocks X’s automatic post-delete redirects away from `/status/{id}`, parks the archive tab on `about:blank` between posts (for waits ≥ 3s) and during `429` cooldowns so X doesn’t load feeds in the background, and filters out noisy background requests (telemetry, `HomeTimeline`, notifications, badge counts, `live_pipeline`, Grok sidebar calls) on the active cleanup tab while running.
- **Security challenge / Sign-out**: Processing halts with **Stopped for review** so you can resolve the prompt manually in the X tab before clicking **Resume**.
- **Single-post verification errors**: Non-rate-limit verification failures on an individual post are logged in **Activity**, counted under `errors`, and skipped without halting the batch (and are not marked done in history).

---

## Project Structure

- `manifest.json` — Chrome MV3 manifest (`storage`, `tabs`, `alarms`, `unlimitedStorage`; `x.com` / `twitter.com`).
- `popup.html`, `popup.css`, `popup.js` — Extension popup UI, settings persistence, file import, and run controls.
- `parser.js` — Parses `tweets.js` / `like.js` archive exports (`window.YTD.*` or JSON arrays) and flags `RT @…` entries.
- `background.js` — Service worker managing queues, alarms/waits, state persistence (`cleanerState`), and per-account done history (`cleanerDoneHistory`).
- `content.js` — Page automation for locating posts, verifying ownership/state, clicking visible X controls, and scanning loaded timelines.
- `net-monitor.js` — `MAIN`-world `fetch`/`XMLHttpRequest`/`sendBeacon` observer and router guard that signals HTTP `429` / `DeleteTweet` responses to `content.js`, blocks post-delete redirects away from `/status/{id}`, and suppresses noisy background X requests while the cleanup tab is actively running.

---

## Privacy

All archive parsing, queue state, logs, and remembered post IDs stay locally in your browser’s `chrome.storage.local`. Nothing is uploaded or sent to any external server.
