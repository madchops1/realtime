---
description: Check that Realtime Fetch is connected, and get sign-in steps if it is not
---

Check whether the realtime plugin is ready to use, and tell the user what you found. Do not scrape a
page as a test: each scrape is billed.

1. Look at your available tools for the realtime plugin's `scrape` tool
   (`mcp__plugin_realtime_realtime__scrape`).
2. If it is available, tell the user Realtime Fetch is connected, and that they can paste a link into
   a prompt or run `/realtime:scrape <url>`.
3. If it is not available, the user has not signed in yet. Give them these steps:
   1. Run `/mcp`.
   2. Choose **realtime** in the list and choose to sign in.
   3. A Realtime Fetch page opens in the browser. Sign in and choose **Allow**.
   4. Come back and paste a link into a prompt.

   Add that no account is needed beforehand: signing in with Google or GitHub on that page creates
   one, with 100 free scrapes and no card. The full guide is at
   https://realtimefetch.com/docs#install-claude-code.

4. Pages behind a login are optional. If the user asks about them, or `scrape_signed_in`
   (`mcp__plugin_realtime_realtime-browser__scrape_signed_in`) is what they are trying to use, tell them
   it needs the Realtime Fetch browser extension, with the steps at
   https://realtimefetch.com/docs#signed-in. Do not call the tool as a test.

Keep the reply short. Do not explain OAuth or how the plugin works unless the user asks.
