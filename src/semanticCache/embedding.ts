import { labels, vocabulary, weights } from "./model.ts";
import { pool, tokens, width } from "./features.ts";

function decode() {
  const bytes = Int8Array.from(atob(weights), (c) => c.charCodeAt(0));
  const keys = vocabulary.split(" ");
  if (bytes.length !== width * (labels.length + keys.length))
    throw Error("Invalid model");
  const row = (i: number) =>
    Array.from(bytes.subarray(width * i, width * (i + 1)));
  const prototypes = labels.map((subject, i) => ({
    subject,
    vector: pool([row(i)]),
  }));
  const words = new Map(keys.map((word, i) => [word, row(i + labels.length)]));
  return { prototypes, words };
}

let model: ReturnType<typeof decode> | undefined;

// Always compare all prototypes, even when just one family has a cache entry.
// An unsupported or ambiguous input must not default to the only cached recipe.
export function nearest(text: string) {
  const { words, prototypes } = (model ??= decode());
  const v = pool(
    tokens(text).flatMap((t) => (words.has(t) ? [words.get(t)!] : [])),
  );
  const [best, runnerUp] = prototypes
    .map(({ subject, vector }) => ({
      subject,
      score: Math.min(
        1,
        vector.reduce((s, x, j) => s + x * v[j], 0),
      ),
    }))
    .sort((a, b) => b.score - a.score);
  return { ...best, margin: best.score - runnerUp.score };
}
