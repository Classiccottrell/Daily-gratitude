import { getEntriesSince, updateEntryThemes, type GratitudeEntry } from "./notion.js";

const LOOKBACK_DAYS = 90;
const MIN_ENTRIES = 6;
const MIN_THEMES = 3;
const MAX_THEMES = 6;

// ---------------------------------------------------------------------------
// Embeddings — a small sentence-transformer running locally on CPU.
// The model (~25MB, quantized) is downloaded once on first use and cached.
// Entries never leave this machine.
// ---------------------------------------------------------------------------

type Embedder = (texts: string[]) => Promise<number[][]>;

let embedderPromise: Promise<Embedder> | null = null;

function getEmbedder(): Promise<Embedder> {
  embedderPromise ??= (async () => {
    const { pipeline } = await import("@huggingface/transformers");
    const extractor = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", {
      dtype: "q8",
    });
    return async (texts: string[]) => {
      const output = await extractor(texts, { pooling: "mean", normalize: true });
      return output.tolist() as number[][];
    };
  })();
  return embedderPromise;
}

// ---------------------------------------------------------------------------
// Clustering — spherical k-means with k-means++ seeding on normalized
// vectors (dot product == cosine similarity), k picked by silhouette score.
// ---------------------------------------------------------------------------

/** Deterministic PRNG so theme runs are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dot(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** Cosine distance for unit vectors. */
const dist = (a: number[], b: number[]) => 1 - dot(a, b);

function normalize(v: number[]): number[] {
  const norm = Math.sqrt(dot(v, v)) || 1;
  return v.map((x) => x / norm);
}

function meanVector(vectors: number[][]): number[] {
  const mean = new Array<number>(vectors[0].length).fill(0);
  for (const v of vectors) for (let i = 0; i < v.length; i++) mean[i] += v[i];
  return normalize(mean.map((x) => x / vectors.length));
}

export function kMeans(vectors: number[][], k: number, seed = 42): number[] {
  const rand = mulberry32(seed);
  const n = vectors.length;

  // k-means++ seeding
  const centroids: number[][] = [vectors[Math.floor(rand() * n)]];
  while (centroids.length < k) {
    const weights = vectors.map((v) => {
      const nearest = Math.min(...centroids.map((c) => dist(v, c)));
      return nearest * nearest;
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let pick = rand() * total;
    let chosen = n - 1;
    for (let i = 0; i < n; i++) {
      pick -= weights[i];
      if (pick <= 0) {
        chosen = i;
        break;
      }
    }
    centroids.push(vectors[chosen]);
  }

  let assignments = new Array<number>(n).fill(-1);
  for (let iter = 0; iter < 100; iter++) {
    const next = vectors.map((v) => {
      let best = 0;
      let bestSim = -Infinity;
      centroids.forEach((c, ci) => {
        const sim = dot(v, c);
        if (sim > bestSim) {
          bestSim = sim;
          best = ci;
        }
      });
      return best;
    });
    if (next.every((c, i) => c === assignments[i])) break;
    assignments = next;
    for (let ci = 0; ci < k; ci++) {
      const members = vectors.filter((_, i) => assignments[i] === ci);
      if (members.length > 0) {
        centroids[ci] = meanVector(members);
      } else {
        // Re-seed an empty cluster with the point farthest from its centroid.
        let farthest = 0;
        let worst = -Infinity;
        vectors.forEach((v, i) => {
          const d = dist(v, centroids[assignments[i]]);
          if (d > worst) {
            worst = d;
            farthest = i;
          }
        });
        centroids[ci] = vectors[farthest];
        assignments[farthest] = ci;
      }
    }
  }
  return assignments;
}

export function silhouetteScore(vectors: number[][], assignments: number[]): number {
  const clusters = new Map<number, number[]>();
  assignments.forEach((c, i) => clusters.set(c, [...(clusters.get(c) ?? []), i]));

  let total = 0;
  let counted = 0;
  for (let i = 0; i < vectors.length; i++) {
    const own = clusters.get(assignments[i])!;
    if (own.length < 2) continue; // singleton clusters contribute 0
    const a =
      own.filter((j) => j !== i).reduce((sum, j) => sum + dist(vectors[i], vectors[j]), 0) /
      (own.length - 1);
    let b = Infinity;
    for (const [c, members] of clusters) {
      if (c === assignments[i]) continue;
      const mean = members.reduce((sum, j) => sum + dist(vectors[i], vectors[j]), 0) / members.length;
      b = Math.min(b, mean);
    }
    total += (b - a) / Math.max(a, b);
    counted++;
  }
  return counted > 0 ? total / counted : 0;
}

/** Cluster with the k (3–6) that yields the best silhouette score. */
export function clusterEntries(vectors: number[][]): number[] {
  const maxK = Math.min(MAX_THEMES, vectors.length - 1);
  let best: number[] = kMeans(vectors, Math.min(MIN_THEMES, maxK));
  let bestScore = -Infinity;
  for (let k = Math.min(MIN_THEMES, maxK); k <= maxK; k++) {
    const assignments = kMeans(vectors, k);
    const score = silhouetteScore(vectors, assignments);
    if (score > bestScore) {
      bestScore = score;
      best = assignments;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Labeling — TF-IDF top terms per cluster.
// ---------------------------------------------------------------------------

const STOPWORDS = new Set(
  (
    "the a an and or but for nor so yet to of in on at by with from as is are was were be been " +
    "being am i me my mine we us our you your he him his she her it its they them their this " +
    "that these those there here today tonight day really very just also too about into over " +
    "after before again more most some had has have having do does did doing not no can could " +
    "will would should got get getting went go going made make makes felt feel feeling feels " +
    "little bit lot thing things time grateful gratitude thankful thanks thank"
  ).split(/\s+/),
);

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z'-]{2,}/g) ?? []).filter(
    (word) => !STOPWORDS.has(word),
  );
}

export function labelClusters(texts: string[], assignments: number[]): Map<number, string> {
  // Document frequency across all entries.
  const df = new Map<string, number>();
  const docTokens = texts.map((t) => [...new Set(tokenize(t))]);
  for (const tokens of docTokens) {
    for (const word of tokens) df.set(word, (df.get(word) ?? 0) + 1);
  }
  const n = texts.length;

  const clusterIds = [...new Set(assignments)].sort((a, b) => a - b);
  const labels = new Map<number, string>();
  const used = new Set<string>();

  for (const cluster of clusterIds) {
    const tf = new Map<string, number>();
    assignments.forEach((c, i) => {
      if (c !== cluster) return;
      for (const word of tokenize(texts[i])) tf.set(word, (tf.get(word) ?? 0) + 1);
    });
    const ranked = [...tf.entries()]
      .map(([word, freq]) => ({
        word,
        score: freq * Math.log((n + 1) / ((df.get(word) ?? 0) + 0.5)),
      }))
      .sort((a, b) => b.score - a.score)
      .map((r) => r.word)
      .filter((word) => !used.has(word));

    const top = ranked.slice(0, 2);
    const label = top.length > 0 ? top.join(" & ") : `theme ${cluster + 1}`;
    top.forEach((word) => used.add(word));
    labels.set(cluster, label);
  }
  return labels;
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

export interface ThemeCount {
  name: string;
  count: number;
}

export function buildShiftSummary(previousThemes: string[], themes: ThemeCount[]): string {
  const biggest = [...themes].sort((a, b) => b.count - a.count)[0];
  const biggestNote = `biggest theme: *${biggest.name}* (${biggest.count} entries)`;
  if (previousThemes.length === 0) {
    return `First themed run — ${biggestNote}.`;
  }
  const previous = new Set(previousThemes.map((t) => t.toLowerCase()));
  const fresh = themes.filter((t) => !previous.has(t.name.toLowerCase())).map((t) => t.name);
  const shift =
    fresh.length > 0
      ? `New since last run: ${fresh.join(", ")}`
      : "Theme labels are stable since last run";
  return `${shift} · ${biggestNote}.`;
}

// ---------------------------------------------------------------------------
// The weekly job
// ---------------------------------------------------------------------------

/**
 * Weekly job: pull the last 90 days of entries, cluster them locally into
 * recurring themes (no external API — embeddings run in-process), write the
 * labels back onto the Notion rows, and return a short summary for Slack.
 */
export async function runThemeJob(): Promise<string> {
  const entries = await getEntriesSince(LOOKBACK_DAYS);
  if (entries.length === 0) {
    return "No gratitude entries in the last 90 days — nothing to theme yet.";
  }
  if (entries.length < MIN_ENTRIES) {
    return (
      `Only ${entries.length} ${entries.length === 1 ? "entry" : "entries"} so far — ` +
      `I'll start finding themes once there are at least ${MIN_ENTRIES}. Keep going!`
    );
  }

  const previousThemes = [...new Set(entries.flatMap((e) => e.themes))].sort();

  const embed = await getEmbedder();
  const texts = entries.map((e) => e.text.replace(/\s+/g, " ").slice(0, 500));
  const vectors = (await embed(texts)).map(normalize);

  const assignments = clusterEntries(vectors);
  const labels = labelClusters(texts, assignments);

  const counts = new Map<string, number>();
  for (const [i, entry] of entries.entries()) {
    const label = labels.get(assignments[i])!;
    counts.set(label, (counts.get(label) ?? 0) + 1);
    await updateEntryThemes(entry.pageId, [label]);
  }

  const themes: ThemeCount[] = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  const lines = themes
    .map((t) => `• *${t.name}* — ${t.count} ${t.count === 1 ? "entry" : "entries"}`)
    .join("\n");

  return (
    `🧭 *Weekly gratitude themes* (last ${LOOKBACK_DAYS} days, ${entries.length} entries)\n` +
    `${lines}\n\n_${buildShiftSummary(previousThemes, themes)}_`
  );
}

export type { GratitudeEntry };
