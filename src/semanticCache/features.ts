// The trainer and browser must use the same tokenizer.
export const width = 16;
const stop = new Set(
  "a an my the for i ve each in per am have at how tracker".split(" "),
);
export function tokens(text: string) {
  const result: string[] = [];
  for (const [part] of text
    .toLowerCase()
    .matchAll(/[a-z]+|[\u3400-\u9fff]+/g)) {
    if (/^[a-z]/.test(part)) {
      if (!stop.has(part)) result.push(part);
    } else
      for (let i = 0; i + 1 < part.length; i++)
        result.push(part.slice(i, i + 2));
  }
  return result;
}

export function pool(vectors: number[][]) {
  const sum = Array<number>(width).fill(0);
  for (const v of vectors) for (let j = 0; j < width; j++) sum[j] += v[j];
  const norm = Math.hypot(...sum) || 1;
  return sum.map((x) => x / norm);
}
