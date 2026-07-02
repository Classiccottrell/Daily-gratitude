import "dotenv/config";

const REQUIRED_VARS = [
  "SLACK_BOT_TOKEN",
  "SLACK_APP_TOKEN",
  "SLACK_USER_ID",
  "NOTION_API_KEY",
  "NOTION_DATABASE_ID",
  "ANTHROPIC_API_KEY",
] as const;

const missing = REQUIRED_VARS.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(
    `Missing required environment variables:\n  ${missing.join("\n  ")}\n` +
      "Copy .env.example to .env and fill in the values (see README for setup).",
  );
  process.exit(1);
}

export const config = {
  slackBotToken: process.env.SLACK_BOT_TOKEN!,
  slackAppToken: process.env.SLACK_APP_TOKEN!,
  slackUserId: process.env.SLACK_USER_ID!,
  notionApiKey: process.env.NOTION_API_KEY!,
  notionDatabaseId: process.env.NOTION_DATABASE_ID!,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY!,
  timezone: process.env.TIMEZONE ?? "America/Vancouver",
  promptTime: process.env.PROMPT_TIME ?? "20:00",
  themeJobDay: process.env.THEME_JOB_DAY ?? "SUN",
  themeJobTime: process.env.THEME_JOB_TIME ?? "09:00",
} as const;

/** Today's date as YYYY-MM-DD in the configured timezone. */
export function todayInTimezone(): string {
  // en-CA formats dates as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: config.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
