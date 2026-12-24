import { z } from "zod/v4";
import { bind, families, family, type Parameters } from "./blueprints.ts";
import { scoped } from "./identity.ts";
import { nearest } from "./semanticCache/embedding.ts";
import { validate } from "./semanticCache/validate.ts";

const key = scoped("personal-agent.semantic.1");
const digest = z.string().regex(/^[a-f0-9]{64}$/);
// This index only indicates which structural families were compiled successfully.
// Never persist user text, query vectors, slots, tasks or surface identifiers.
const index = z
  .array(
    z.strictObject({
      revision: z.literal(1),
      scope: digest,
      kind: z.enum(families),
    }),
  )
  .max(24);
function read() {
  const raw = localStorage.getItem(key);
  if (!raw || raw.length > 4096) return [];
  try {
    return index.safeParse(JSON.parse(raw)).data ?? [];
  } catch {
    return [];
  }
}

export function rememberSemantic(
  _text: string,
  scope: string,
  params: Parameters,
) {
  try {
    if (!digest.safeParse(scope).success) return;
    bind(params);
    const kind = family(params);
    const rest = read().filter((x) => x.scope !== scope || x.kind !== kind);
    localStorage.setItem(
      key,
      JSON.stringify([{ revision: 1, scope, kind }, ...rest].slice(0, 24)),
    );
  } catch {
    /* Storage and the index are optional. */
  }
}

export function clearSemanticCache() {
  try {
    localStorage.removeItem(key);
  } catch {
    /* Storage unavailable. */
  }
}

// Caller supplies the current P0 scopeKey and verifies its original recipe
// signature before applying any result. A match is for a fresh surface only.
export async function semanticLookup(
  text: string,
  scope: string,
  signal: AbortSignal,
): Promise<{ params: Parameters; score: number } | undefined> {
  try {
    if (
      signal.aborted ||
      !digest.safeParse(scope).success ||
      !text ||
      text.length > 192 ||
      /[\p{Cc}\p{Cf}]/u.test(text)
    )
      return;
    const cached = read().filter((x) => x.scope === scope);
    if (!cached.length) return;
    const normalized = text
      .trim()
      .toLowerCase()
      .replace(/ +/g, " ")
      .replaceAll("’", "'")
      .replace(/[.!?。！？]$/, "");
    const { subject, score, margin } = nearest(normalized);
    if (subject === "other" || !(score >= 0.7 && margin >= 0.2)) return;
    const params = validate(normalized, subject);
    if (
      !params ||
      !cached.some((x) => x.kind === family(params)) ||
      signal.aborted
    )
      return;
    return { params, score };
  } catch {
    return;
  }
}
