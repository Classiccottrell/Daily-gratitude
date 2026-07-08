# Daily Gratitude Bot

A small unattended service that runs a daily gratitude ritual:

1. **Daily prompt** — at a configurable time (default 8:00 PM), the bot DMs you in Slack: *"What are you thankful for today?"*
2. **Logging** — any DM you send the bot is written to a Notion database (`Date`, `Entry`, `Themes`) and confirmed with a ✅ reaction.
3. **Weekly themes** — once a week, your last 90 days of entries are clustered into 3–6 recurring themes **locally, on your own machine** (a small sentence-embedding model runs inside the bot — free, no API key, and your journal never leaves your server). The themes are written back onto the Notion rows as multi-select tags, and you get a short Slack summary including what's new or shifted since last time.
4. **On-demand recap** — `/gratitude-recap` in Slack shows your recent themes with a couple of representative entries each, any time.

Built with Node.js 20+, TypeScript, `@slack/bolt` (Socket Mode — no public URL needed), `@notionhq/client`, `node-cron`, and `@huggingface/transformers` (local embeddings for theme detection).

---

## Setup

### 1. Slack app

1. Go to [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → **From a manifest**, pick your workspace, and paste:

   ```yaml
   display_information:
     name: Daily Gratitude
     description: Daily gratitude prompt, logged to Notion
   features:
     bot_user:
       display_name: gratitude-bot
       always_online: true
     slash_commands:
       - command: /gratitude-recap
         description: Show recent gratitude themes and example entries
         should_escape: false
   oauth_config:
     scopes:
       bot:
         - chat:write
         - commands
         - im:history
         - im:read
         - im:write
         - reactions:write
   settings:
     event_subscriptions:
       bot_events:
         - message.im
     interactivity:
       is_enabled: false
     socket_mode_enabled: true
   ```

2. **Install the app** to your workspace (Settings → Install App). Copy the **Bot User OAuth Token** (`xoxb-...`) → `SLACK_BOT_TOKEN`.
3. Under **Basic Information → App-Level Tokens**, generate a token with the `connections:write` scope. Copy it (`xapp-...`) → `SLACK_APP_TOKEN`.
4. Find your **Slack user ID**: in the Slack client, open your profile → ⋮ → *Copy member ID* (looks like `U0123456789`) → `SLACK_USER_ID`.

> Because the app uses Socket Mode, no request URL or public server is needed — the slash command and events are delivered over the socket connection.

### 2. Notion

1. Go to [notion.so/my-integrations](https://www.notion.so/my-integrations) → **New integration** (internal). Copy the **Internal Integration Secret** → `NOTION_API_KEY`.
2. Create a database (full-page table works best) with these properties:

   | Property | Type         |
   |----------|--------------|
   | `Entry`  | Text *(or use the default title column, renamed to Entry)* |
   | `Date`   | Date         |
   | `Themes` | Multi-select |

   The bot introspects the database at startup, so `Entry` may be either the title column or a separate text property (if it's a separate text property, the row title is filled with the entry date). An optional `Week` formula property for your own grouping views is fine — the bot ignores properties it doesn't use.
3. **Connect the integration to the database**: open the database page → ⋯ menu → *Connections* → add your integration.
4. Copy the **database ID** from the database URL — the 32-char hex segment before the `?`:
   `https://www.notion.so/yourname/`**`25c8f0b1e49c4d0a9f3ab2c1d4e5f6a7`**`?v=...` → `NOTION_DATABASE_ID`.

### 3. Environment & run

```bash
cp .env.example .env   # fill in the values from the steps above
npm install
npm start
```

You should see:

```
Notion ready: data source ... (Entry="Entry" [rich_text], Date="Date", Themes="Themes")
Scheduled: daily prompt at 20:00, theme job SUN 09:00 (America/Vancouver)
⚡ Daily Gratitude bot is running (Socket Mode)
```

Environment variables:

| Variable            | Required | Default             | Purpose                                  |
|---------------------|----------|---------------------|------------------------------------------|
| `SLACK_BOT_TOKEN`   | ✅       | —                   | Bot OAuth token (`xoxb-...`)              |
| `SLACK_APP_TOKEN`   | ✅       | —                   | App-level token for Socket Mode (`xapp-...`) |
| `SLACK_USER_ID`     | ✅       | —                   | Who receives the daily DM                 |
| `NOTION_API_KEY`    | ✅       | —                   | Notion integration secret                 |
| `NOTION_DATABASE_ID`| ✅       | —                   | Gratitude database ID                     |
| `TIMEZONE`          |          | `America/Vancouver` | IANA timezone for all scheduling          |
| `PROMPT_TIME`       |          | `20:00`             | Daily prompt time (24h `HH:MM`)           |
| `THEME_JOB_DAY`     |          | `SUN`               | Theme job day (`SUN`–`SAT`)               |
| `THEME_JOB_TIME`    |          | `09:00`             | Theme job time (24h `HH:MM`)              |

### 4. Keep it running

Any process manager works. Examples:

```bash
# pm2
npx pm2 start "npm start" --name gratitude-bot

# systemd (sketch)
# ExecStart=/usr/bin/npm start
# WorkingDirectory=/opt/daily-gratitude
# Restart=always
```

---

## How it behaves

- **Every DM you send the bot is logged** — not just replies right after the prompt, so you can journal any time. Message edits and other non-plain messages are ignored.
- The ✅ reaction is added only after the Notion write succeeds; on failure the bot replies in-thread with an error instead of failing silently.
- Theme detection is **free and fully local**: entries are embedded with a small sentence-transformer (`all-MiniLM-L6-v2`, ~25MB, downloaded once on the first theme run and cached), clustered with k-means (the 3–6 cluster count is picked by silhouette score), and each cluster is labeled from its most characteristic words. The weekly job **replaces** the `Themes` tags on the entries it clustered, and needs at least 6 entries before it starts theming.
- `/gratitude-recap` reads whatever themes are already stored in Notion, so it works independently of the weekly job's schedule.
- Scheduled jobs are wrapped so a failed run (network blip, API error) is logged and never crashes the long-running process.

## Project layout

```
src/
  config.ts      env loading + validation, timezone-aware date helper
  index.ts       entrypoint: Bolt app + Notion init + cron jobs
  slack.ts       DM listener, /gratitude-recap, DM helpers, recap formatting
  notion.ts      database introspection, entry read/write helpers
  themes.ts      local theme detection (embeddings + k-means + TF-IDF labels) + tag write-back
  scheduler.ts   cron expression building + job scheduling
```
