import { Client, collectPaginatedAPI, isFullPage } from "@notionhq/client";
import type { PageObjectResponse } from "@notionhq/client";
import { config } from "./config.js";

const notion = new Client({ auth: config.notionApiKey });

export interface GratitudeEntry {
  pageId: string;
  date: string; // YYYY-MM-DD
  text: string;
  themes: string[];
}

interface DatabaseSchema {
  dataSourceId: string;
  entryProp: string;
  entryType: "title" | "rich_text";
  dateProp: string;
  themesProp: string;
  /** Title property to fill with the date when Entry is a separate rich_text prop. */
  titleProp: string | null;
}

let schema: DatabaseSchema | null = null;

/**
 * Resolves the database's data source and maps the expected properties
 * (Entry / Date / Themes) onto whatever the database actually defines.
 * Called once at startup; throws with a descriptive message on mismatch.
 */
export async function initNotion(): Promise<void> {
  const db = await notion.databases.retrieve({
    database_id: config.notionDatabaseId,
  });
  if (!("data_sources" in db) || db.data_sources.length === 0) {
    throw new Error("Notion database has no data sources — is NOTION_DATABASE_ID correct?");
  }
  const dataSourceId = db.data_sources[0].id;

  const ds = await notion.dataSources.retrieve({ data_source_id: dataSourceId });
  const props = Object.entries(ds.properties).map(([name, prop]) => ({
    name,
    type: prop.type,
  }));

  const findByNameOrType = (preferredName: string, type: string) =>
    props.find((p) => p.name === preferredName && p.type === type) ??
    props.find((p) => p.type === type);

  const dateProp = findByNameOrType("Date", "date");
  const themesProp = findByNameOrType("Themes", "multi_select");
  const titleProp = props.find((p) => p.type === "title");
  const entryProp =
    props.find((p) => p.name === "Entry" && (p.type === "rich_text" || p.type === "title")) ??
    props.find((p) => p.type === "rich_text") ??
    titleProp;

  if (!dateProp || !themesProp || !entryProp) {
    const found = props.map((p) => `${p.name} (${p.type})`).join(", ");
    throw new Error(
      "Notion database is missing expected properties. Need a date property (Date), " +
        `a multi-select (Themes), and a text/title property (Entry). Found: ${found}`,
    );
  }

  schema = {
    dataSourceId,
    entryProp: entryProp.name,
    entryType: entryProp.type === "title" ? "title" : "rich_text",
    dateProp: dateProp.name,
    themesProp: themesProp.name,
    titleProp: entryProp.type === "title" ? null : (titleProp?.name ?? null),
  };
  console.log(
    `Notion ready: data source ${dataSourceId} ` +
      `(Entry="${schema.entryProp}" [${schema.entryType}], Date="${schema.dateProp}", Themes="${schema.themesProp}")`,
  );
}

function getSchema(): DatabaseSchema {
  if (!schema) throw new Error("Notion not initialized — call initNotion() first");
  return schema;
}

/** Notion caps rich text at 2000 chars per block; split longer entries. */
function toRichText(text: string) {
  const chunks: { type: "text"; text: { content: string } }[] = [];
  for (let i = 0; i < text.length; i += 2000) {
    chunks.push({ type: "text", text: { content: text.slice(i, i + 2000) } });
  }
  return chunks;
}

export async function addEntry(text: string, date: string): Promise<void> {
  const s = getSchema();
  const properties: Parameters<typeof notion.pages.create>[0]["properties"] = {
    [s.dateProp]: { date: { start: date } },
  };
  if (s.entryType === "title") {
    properties[s.entryProp] = { title: toRichText(text) };
  } else {
    properties[s.entryProp] = { rich_text: toRichText(text) };
    if (s.titleProp) {
      properties[s.titleProp] = {
        title: [{ type: "text", text: { content: date } }],
      };
    }
  }
  await notion.pages.create({
    parent: { data_source_id: s.dataSourceId },
    properties,
  });
}

function plainText(prop: PageObjectResponse["properties"][string] | undefined): string {
  if (!prop) return "";
  if (prop.type === "rich_text") return prop.rich_text.map((t) => t.plain_text).join("");
  if (prop.type === "title") return prop.title.map((t) => t.plain_text).join("");
  return "";
}

export async function getEntriesSince(days: number): Promise<GratitudeEntry[]> {
  const s = getSchema();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const pages = await collectPaginatedAPI(notion.dataSources.query, {
    data_source_id: s.dataSourceId,
    filter: { property: s.dateProp, date: { on_or_after: since } },
    sorts: [{ property: s.dateProp, direction: "ascending" }],
  });

  const entries: GratitudeEntry[] = [];
  for (const page of pages) {
    if (!isFullPage(page)) continue;
    const dateValue = page.properties[s.dateProp];
    const themesValue = page.properties[s.themesProp];
    const text = plainText(page.properties[s.entryProp]);
    if (!text) continue;
    entries.push({
      pageId: page.id,
      date: dateValue?.type === "date" ? (dateValue.date?.start ?? "") : "",
      text,
      themes:
        themesValue?.type === "multi_select"
          ? themesValue.multi_select.map((t) => t.name)
          : [],
    });
  }
  return entries;
}

export async function updateEntryThemes(pageId: string, themes: string[]): Promise<void> {
  const s = getSchema();
  await notion.pages.update({
    page_id: pageId,
    properties: {
      [s.themesProp]: { multi_select: themes.map((name) => ({ name })) },
    },
  });
}
