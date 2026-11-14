# X Archive Cleaner (Chrome Manifest V3)

This extension processes archive IDs one at a time in the open X website. It interacts with visible page controls only. It does not call private X APIs or send deletion requests. **Dry run is on by default.** Review the current live page state during dry run before choosing live mode.

## What it does

- Imports Twitter archive `tweets.js` and `like.js` JavaScript assignment files and deduplicates IDs.
- Opens each post at `x.com/{account-username}/status/{id}`. By default it reuses the active X tab; choose a dedicated X tab if you prefer. A like archive entry may refer to someone else’s post; that never makes the post eligible for deletion.
- Includes a separate **Clean loaded posts on this page** action for posts in the active X timeline/profile page. It reuses the original script’s rendered-article, screen-position, and scrolling approach to continue through items X loads; it does not navigate archive links. It uses the same live-state checks, dry-run default, delays, pause/resume/stop, and ownership-only deletion rule.
- Checks live like and repost controls before acting. In live mode it unlikes active likes, undoes active reposts, then deletes only when the visible author link matches the account username.
- Verifies each action in the page before moving forward. Missing or ambiguous controls are skipped or stop the run safely.
- Stores the queue, current position, counts, and recent activity in Chrome local extension storage.
- Supports pause, resume, and stop. Waits a random number of seconds within the configured range between items, and takes an additional random 5–15 minute break after each 50 completed items.
- Stops on detected rate limit or security challenge messages. Handle any prompt manually in X; the extension does not attempt to bypass it.

X can change its page controls at any time. If controls are missing or action verification fails, the extension stops or skips rather than guessing. This cannot guarantee that X will not restrict an account.

## Install in Chrome

1. Download or copy this `x-archive-cleaner` folder to a stable location.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Choose **Load unpacked** and select the `x-archive-cleaner` folder.
5. Sign into the intended X account in a normal Chrome tab. Pin the extension if convenient.

## Use

1. Open the extension popup and choose `tweets.js`; optionally also choose `like.js`.
2. Enter the account username without `@` (pre-filled as `KALABHAIRAW`). The archive is parsed locally in the popup; its contents are saved only in this browser's extension storage.
3. Choose whether to reuse the current X tab or use a dedicated X tab. Same-tab mode requires X to be open in the selected tab.
4. Keep **Dry run** on and choose **Start**. Inspect the Activity log and the X tab to confirm the account, IDs, and detected states look right.
5. For changes, stop the dry run, uncheck **Dry run**, and start again. Select the actions you want and leave the conservative randomized delays in place.
6. To clean posts already visible in a timeline/profile, open that X page and choose **Clean loaded posts on this page**. It scrolls through the timeline as X loads posts, stopping after 30 consecutive scroll checks with no new eligible cards.
7. Use Pause, Resume, or Stop from the popup. The current queue position is saved. If processing halts on a challenge or rate limit, review the X page manually before resuming.

The latest imported archive and processing state remain in local Chrome extension storage until cleared by removing the extension or clearing its storage in Chrome. The extension does not upload archive contents.

## Archive format checked for this build

The supplied files use wrappers `window.YTD.tweets.part0 = [...]` and `window.YTD.like.part0 = [...]`. The `tweets.js` file contains 9,413 unique IDs; `like.js` contains 25,473 unique IDs. Importing both makes a deduplicated combined queue. Files under the ChatGPT project's `sources/` folder are not modified.
