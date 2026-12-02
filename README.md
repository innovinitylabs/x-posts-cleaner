# X Archive Cleaner (Chrome Manifest V3)

This extension processes archive IDs one at a time in the open X website. It interacts with visible page controls only. It does not call private X APIs or send deletion requests. **Dry run is on by default.** Review the current live page state during dry run before choosing live mode.

## What it does

The popup has separate **Archive cleanup** and **Timeline bulk delete** tabs. Settings for each mode are saved independently, including delay ranges. The timeline tab carries over the supplied script’s date bounds, protected keywords, partial/full matching, reply modes, and the `protectReposts` behavior, and can unlike posts where X currently exposes the active `unlike` control.

- Imports Twitter archive `tweets.js` and `like.js` JavaScript assignment files and deduplicates IDs.
- Lets you exclude archive repost entries (`RT @…`) before importing `tweets.js`, so you can first process only the account's original posts and replies. Re-importing `tweets.js` replaces its earlier queue entries with the selected filter.
- Opens each post at `x.com/{account-username}/status/{id}`. By default it reuses the active X tab; choose a dedicated X tab if you prefer. A like archive entry may refer to someone else’s post; that never makes the post eligible for deletion.
- Treats a `tweets.js` entry beginning `RT @` as an archive repost candidate. It only undoes it when the live page shows and verifies X's active **Undo repost** control. If that control is absent, the item is skipped rather than deleted.
- The **Timeline bulk delete** tab scans posts in the active X timeline/profile. It reuses the supplied script’s rendered-article, screen-position, and scrolling approach to continue through items X loads; it does not navigate archive links. It uses the live-state checks, dry-run default, delays, pause/resume/stop, and ownership-only deletion rule.
- Checks live like and repost controls before acting. In live mode it unlikes active likes, undoes active reposts, then deletes only when the visible author link matches the account username.
- Verifies each action in the page before moving forward. Missing or ambiguous controls are skipped or stop the run safely.
- Stores the queue, current position, counts, and recent activity in Chrome local extension storage, and remembers IDs already completed or confirmed empty/unavailable in live mode per account so subsequent starts or file re-imports skip them immediately without opening X tabs or waiting. Use **Clear queue** to delete the currently loaded queue, or **Clear remembered** if you want to re-check previously completed items.
- Archive and timeline cleanup have separate saved settings. Each uses its chosen minimum and maximum to select a random wait (1–7,200 seconds; defaults to 30–90 seconds). Short archive waits use a timer in the X page; longer waits use alarms. This avoids relying on alarm timing for short waits; Chrome notes alarms can be delayed beyond their scheduled time. A longer random 5–15 minute break is added after each 50 modified archive posts.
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
2. Enter the account username without `@`. The archive is parsed locally in the popup; its contents are saved only in this browser's extension storage.
3. Choose whether to reuse the current X tab or use a dedicated X tab. Same-tab mode requires X to be open in the selected tab.
4. Keep **Dry run** on and choose **Start**. Inspect the Activity log and the X tab to confirm the account, IDs, and detected states look right.
5. For changes, uncheck **Dry run** and start again. The Archive cleanup tab has independent action and wait settings.
6. To clean posts in a timeline/profile, switch to **Timeline bulk delete**. Set the date bounds, protected keywords, match type, reply mode, and whether protected keywords apply to reposts. The date and keyword behavior matches the supplied script.
7. Open the target timeline/profile page and choose **Start timeline cleanup**. It scrolls as X loads posts and stops after 30 consecutive scroll checks with no eligible cards.
8. Use Pause, Resume, or Stop from the popup. Archive cleanup remembers its queue position across Pause, Stop, and browser restarts, and live mode remembers completed and already-empty post IDs across runs and re-imports. To run timeline cleanup while an archive job is in progress, pause the archive job first. With a dedicated archive tab, clean a separate X timeline tab, then use Resume to continue the saved archive queue. If processing halts on a challenge or rate limit, review the X page manually before resuming.

The latest imported archive and processing state remain in local Chrome extension storage until cleared by removing the extension or clearing its storage in Chrome. The extension does not upload archive contents.

## Archive format checked for this build

The supplied files use wrappers `window.YTD.tweets.part0 = [...]` and `window.YTD.like.part0 = [...]`. The `tweets.js` file contains 9,413 unique IDs; `like.js` contains 25,473 unique IDs. Importing both makes a deduplicated combined queue. Files under the ChatGPT project's `sources/` folder are not modified.
