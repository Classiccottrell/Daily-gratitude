import type { App } from "@slack/bolt";
import { config, todayInTimezone } from "./config.js";
import { addEntry, getEntriesSince } from "./notion.js";

const PROMPT_TEXT = "What are you thankful for today?";

let dmChannelId: string | null = null;

async function openDm(app: App): Promise<string> {
  if (dmChannelId) return dmChannelId;
  const result = await app.client.conversations.open({ users: config.slackUserId });
  const id = result.channel?.id;
  if (!id) throw new Error("Could not open a DM with SLACK_USER_ID");
  dmChannelId = id;
  return id;
}

export async function sendDM(app: App, text: string): Promise<void> {
  const channel = await openDm(app);
  await app.client.chat.postMessage({ channel, text });
}

export async function sendDailyPrompt(app: App): Promise<void> {
  await sendDM(app, PROMPT_TEXT);
}

export interface RecapTheme {
  name: string;
  count: number;
  examples: { date: string; text: string }[];
}

/** Group themed entries by theme, most frequent first, with recent examples. */
export function groupByTheme(
  entries: { date: string; text: string; themes: string[] }[],
  examplesPerTheme = 2,
): RecapTheme[] {
  const byTheme = new Map<string, { date: string; text: string }[]>();
  for (const entry of entries) {
    for (const theme of entry.themes) {
      const list = byTheme.get(theme) ?? [];
      list.push({ date: entry.date, text: entry.text });
      byTheme.set(theme, list);
    }
  }
  return [...byTheme.entries()]
    .map(([name, list]) => ({
      name,
      count: list.length,
      examples: [...list]
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, examplesPerTheme),
    }))
    .sort((a, b) => b.count - a.count);
}

function truncate(text: string, max = 140): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function formatRecap(themes: RecapTheme[]): string {
  if (themes.length === 0) {
    return (
      "No themed entries yet — themes are assigned by the weekly job. " +
      "Keep journaling and check back after it runs!"
    );
  }
  const sections = themes.map((t) => {
    const examples = t.examples
      .map((e) => `> ${e.date} — ${truncate(e.text)}`)
      .join("\n");
    return `*${t.name}* (${t.count} ${t.count === 1 ? "entry" : "entries"})\n${examples}`;
  });
  return `🙏 *Your gratitude themes* (last 90 days)\n\n${sections.join("\n\n")}`;
}

export function registerSlackHandlers(app: App): void {
  // Any plain DM from the configured user is treated as a gratitude entry.
  app.message(async ({ message, client }) => {
    if (message.subtype !== undefined) return;
    if (message.channel_type !== "im") return;
    if (message.user !== config.slackUserId) return;
    const text = message.text?.trim();
    if (!text) return;

    try {
      await addEntry(text, todayInTimezone());
      await client.reactions.add({
        channel: message.channel,
        timestamp: message.ts,
        name: "white_check_mark",
      });
    } catch (error) {
      console.error("Failed to log entry to Notion:", error);
      await client.chat.postMessage({
        channel: message.channel,
        thread_ts: message.ts,
        text: "⚠️ Sorry, I couldn't save that to Notion. Please try again in a bit.",
      });
    }
  });

  app.command("/gratitude-recap", async ({ ack, respond }) => {
    await ack();
    try {
      const entries = await getEntriesSince(90);
      const themed = entries.filter((e) => e.themes.length > 0);
      await respond({
        response_type: "ephemeral",
        text: formatRecap(groupByTheme(themed)),
      });
    } catch (error) {
      console.error("Failed to build recap:", error);
      await respond({
        response_type: "ephemeral",
        text: "⚠️ Sorry, I couldn't fetch your recap right now.",
      });
    }
  });
}
