export type OpenUICanvasEvolutionMode = "patch" | "redraw";
export type DetectedOpenUIEvolutionMode = OpenUICanvasEvolutionMode | "pending";

const WRAP_OPEN_RE = /^(?:```(?:openui-lang|openui)?|\]\]>openui(?::[a-zA-Z0-9_-]*)?)[ \t]*\r?\n/i;
const WRAP_PARTIAL_RE = /^(?:`{1,3}(?:openui(?:-lang)?)?|\]\]?(?:>(?:openui(?::[a-zA-Z0-9_-]*)?)?)?)[ \t]*$/i;
const DIRECTIVE_RE = /^(?:#|\/\/)[ \t]*mode[ \t]*:[ \t]*(patch|redraw)(?:[ \t]+.*)?$/i;

function inspectNoNl(line: string): DetectedOpenUIEvolutionMode | 0 {
  const t = line.trim();
  if (!t || t === "/") return "pending";
  if (t.startsWith("##")) return 0;
  const rest = t.startsWith("//")
    ? t.slice(2).trimStart().toLowerCase()
    : t.startsWith("#")
      ? t.slice(1).trimStart().toLowerCase()
      : null;
  if (rest === null) return 0;
  if (!rest || "mode".startsWith(rest) || /^mode[ \t]*:?[ \t]*$/.test(rest)) {
    return "pending";
  }
  const m = /^mode[ \t]*:[ \t]*([a-z]+)[ \t]*$/.exec(rest);
  if (m) {
    const v = m[1];
    if (v === "redraw" || v === "patch") return v;
    return "redraw".startsWith(v) || "patch".startsWith(v) ? "pending" : 0;
  }
  const c = DIRECTIVE_RE.exec(t);
  return c ? (c[1].toLowerCase() === "redraw" ? "redraw" : "patch") : 0;
}

function inspectBody(body: string): DetectedOpenUIEvolutionMode {
  const s = body.replace(/^(?:[ \t]*\r?\n)+/, "");
  if (!s.trim()) return "pending";
  const nl = s.search(/\r?\n/);
  if (nl === -1) {
    if (WRAP_PARTIAL_RE.test(s)) return "pending";
    const r = inspectNoNl(s);
    return r === 0 ? "patch" : r;
  }
  const c = DIRECTIVE_RE.exec(s.slice(0, nl).trim());
  return c && c[1].toLowerCase() === "redraw" ? "redraw" : "patch";
}

export function detectOpenUIEvolutionMode(
  raw: string,
): DetectedOpenUIEvolutionMode {
  const t = raw.trimStart();
  if (!t || WRAP_PARTIAL_RE.test(t)) return "pending";
  const w = WRAP_OPEN_RE.exec(t);
  return inspectBody(w ? t.slice(w[0].length) : t);
}

function stripBody(body: string): string {
  const s = body.replace(/^(?:[ \t]*\r?\n)+/, "");
  if (!s) return "";
  const nl = /\r?\n/.exec(s);
  if (!nl) {
    const t = s.trim();
    return DIRECTIVE_RE.test(t) || inspectNoNl(t) !== 0 ? "" : body;
  }
  return DIRECTIVE_RE.test(s.slice(0, nl.index).trim())
    ? s.slice(nl.index + nl[0].length).replace(/^(?:[ \t]*\r?\n)+/, "")
    : body;
}

export function stripOpenUIModeDirective(source: string): string {
  if (!source) return "";
  const raw = source.trimStart();
  if (!raw) return "";
  let work = stripBody(raw);
  if (!work) return "";
  const w = WRAP_OPEN_RE.exec(work);
  if (w) {
    const inner = work.slice(w[0].length);
    const cleaned = stripBody(inner);
    if (cleaned !== inner) {
      return cleaned.replace(/^\s*```\s*$/, "").trim()
        ? w[0] + cleaned
        : "";
    }
  }
  return work !== raw ? work : source;
}
