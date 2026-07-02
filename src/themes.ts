import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.js";
import { getEntriesSince, updateEntryThemes, type GratitudeEntry } from "./notion.js";

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey });

const MODEL = "claude-sonnet-4-6";
const LOOKBACK_DAYS = 90;

interface ThemeResult {
  themes: { name: string; entries: number[] }[];
  shift_summary: string;
}

const THEME_SCHEMA = {
  type: "object",
  properties: {
    themes: {
      type: "array",
      minItems: 1,
      maxItems: 6,
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Short lowercase theme label, e.g. 'family' or 'small daily comforts'",
          },
          entries: {
            type: "array",
            items: { type: "integer" },
            description: "1-based entry numbers that relate to this theme",
          },
        },
        required: ["name", "entries"],
        additionalProperties: false,
      },
    },
    shift_summary: {
      type: "string",
      description: "One sentence on what is new or has shifted compared to the previous themes",
    },
  },
  required: ["themes", "shift_summary"],
  additionalProperties: false,
} as const;

function buildPrompt(entries: GratitudeEntry[], previousThemes: string[]): string {
  const list = entries
    .map((e, i) => `[${i + 1}] ${e.date}: ${e.text.replace(/\s+/g, " ").slice(0, 500)}`)
    .join("\n");
  const previous =
    previousThemes.length > 0
      ? `Themes assigned in previous runs: ${previousThemes.join(", ")}.`
      : "No themes have been assigned before — this is the first run.";
  return (
    "Here are my gratitude journal entries from the last 90 days, one per line, " +
    "numbered in square brackets:\n\n" +
    `${list}\n\n${previous}\n\n` +
    "Identify 3-6 recurring themes across these entries (e.g. 'family', 'creative work', " +
    "'small daily comforts'). Reuse a previous theme label when the same theme is still " +
    "present, so labels stay consistent over time. For each theme, list the entry numbers " +
    "that relate to it (an entry may belong to several themes). Also write one sentence " +
    "describing what is new or has shifted compared to the previous themes."
  );
}

async function extractThemes(
  entries: GratitudeEntry[],
  previousThemes: string[],
): Promise<ThemeResult> {
  const response = await anthropic.beta.messages.create({
    model: MODEL,
    max_tokens: 8192,
    output_format: { type: "json_schema", schema: THEME_SCHEMA },
    betas: ["structured-outputs-2025-11-13"],
    messages: [{ role: "user", content: buildPrompt(entries, previousThemes) }],
  });

  if (response.stop_reason !== "end_turn") {
    throw new Error(`Theme extraction stopped unexpectedly: ${response.stop_reason}`);
  }
  const text = response.content.find((block) => block.type === "text");
  if (!text) throw new Error("Theme extraction returned no text content");
  return JSON.parse(text.text) as ThemeResult;
}

/**
 * Weekly job: pull the last 90 days of entries, ask Claude for recurring
 * themes, write the labels back onto the Notion rows, and return a short
 * summary suitable for posting to Slack.
 */
export async function runThemeJob(): Promise<string> {
  const entries = await getEntriesSince(LOOKBACK_DAYS);
  if (entries.length === 0) {
    return "No gratitude entries in the last 90 days — nothing to theme yet.";
  }

  const previousThemes = [...new Set(entries.flatMap((e) => e.themes))].sort();
  const result = await extractThemes(entries, previousThemes);

  // Invert theme -> entry numbers into pageId -> theme names.
  const themesByPage = new Map<string, string[]>();
  for (const theme of result.themes) {
    for (const num of theme.entries) {
      const entry = entries[num - 1];
      if (!entry) continue; // ignore out-of-range numbers from the model
      const existing = themesByPage.get(entry.pageId) ?? [];
      existing.push(theme.name);
      themesByPage.set(entry.pageId, existing);
    }
  }

  let tagged = 0;
  for (const [pageId, themes] of themesByPage) {
    await updateEntryThemes(pageId, themes);
    tagged++;
  }

  const lines = result.themes
    .map((t) => `• *${t.name}* — ${t.entries.length} ${t.entries.length === 1 ? "entry" : "entries"}`)
    .join("\n");
  return (
    `🧭 *Weekly gratitude themes* (last ${LOOKBACK_DAYS} days, ${entries.length} entries, ${tagged} tagged)\n` +
    `${lines}\n\n_${result.shift_summary}_`
  );
}
