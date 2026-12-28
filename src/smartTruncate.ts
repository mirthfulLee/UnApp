const WORD = /[A-Za-z0-9]/;
const EN_STOP = /\s+(?:for|of|the|a|an|and|or|to|in|on|at|with|by|from|as|vs|we|us|is|are|be|that|this)$/i;
const PUNCT = /[\s.,;:|\-—–·•/\\([{"'`~_，。、；：！？【（《]+$/;
const CJK_STOP = /[的与和及或、，：；]+$/;
const DASH_NUM = /\s*[-—–|]\s*\d{1,2}$/;

export function smartTruncate(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || maxChars <= 0) return "";
  if (clean.length <= maxChars) return clean;
  if (maxChars === 1) return "…";
  const budget = maxChars - 1;
  let cut = budget;
  const code = clean.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  if (cut > 0 && cut < clean.length && WORD.test(clean[cut - 1]) && WORD.test(clean[cut])) {
    let i = cut;
    while (i > 0 && WORD.test(clean[i - 1])) i -= 1;
    if (i > 0) cut = i;
  }
  let out = clean.slice(0, cut).trimEnd() || clean.slice(0, budget).trimEnd();
  const cjk = /[\u4e00-\u9fff]/.test(out);
  if (cjk && out.length >= 12) {
    const p = Math.max(out.lastIndexOf("，"), out.lastIndexOf("。"), out.lastIndexOf("；"), out.lastIndexOf("、"));
    if (p >= Math.floor(budget * 0.72)) out = out.slice(0, p).trimEnd();
  }
  const minKeep = Math.max(3, Math.floor(budget * 0.35));
  for (let i = 0; i < 3; i += 1) {
    const prev = out;
    for (const re of cjk ? [PUNCT, EN_STOP, DASH_NUM, CJK_STOP] : [PUNCT, EN_STOP, DASH_NUM]) {
      const next = out.replace(re, "").trimEnd();
      if (next.length >= minKeep) out = next;
    }
    if (out === prev) break;
  }
  out = out.replace(PUNCT, "").trimEnd() || clean.slice(0, budget).trimEnd();
  return `${out}…`;
}
