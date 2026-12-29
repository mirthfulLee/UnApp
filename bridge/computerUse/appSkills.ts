import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AppSkill,
  AppSkillMatchRule,
  AppSkillMatchSummary,
  AppSkillStrategy,
} from "./types.ts";

const VALID_STRATEGIES = new Set<AppSkillStrategy>([
  "hybrid-ax-ocr",
  "browser-bridge",
  "native-api",
]);

export type AppSkillMatchQuery = {
  appName?: string;
  bundleId?: string;
  processName?: string;
  windowTitle?: string;
  url?: string;
  domain?: string;
  query?: string;
};

export type AppSkillMatchResult = {
  skill: AppSkill;
  score: number;
  matchedBy: string[];
};

export type AppSkillLoadError = {
  sourcePath: string;
  reason: string;
};

function stripMatchingQuotes(raw: string): string {
  const s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    return s.slice(1, -1);
  }
  return s;
}

function parseInlineArray(raw: string): string[] | null {
  const s = raw.trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = "";
  let inQuote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inQuote) {
      if (ch === inQuote && inner[i - 1] !== "\\") {
        inQuote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === ",") {
      const cleaned = stripMatchingQuotes(current);
      if (cleaned) items.push(cleaned);
      current = "";
      continue;
    }
    current += ch;
  }
  const tail = stripMatchingQuotes(current);
  if (tail) items.push(tail);
  return items;
}

/**
 * Lightweight zero-dependency YAML frontmatter parser tailored for declarative
 * `SKILL.md` files (supports top-level scalars, string arrays, and 2-level nested maps/lists).
 */
export function parseSimpleYamlFrontmatter(
  yamlText: string,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const lines = yamlText.replace(/\r\n/g, "\n").split("\n");

  let topKey: string | null = null;
  let subKey: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;

    // List item (`- value`)
    if (trimmed.startsWith("- ")) {
      const val = stripMatchingQuotes(trimmed.slice(2));
      if (indent >= 4 && topKey && subKey) {
        const parent = result[topKey];
        if (parent && typeof parent === "object" && !Array.isArray(parent)) {
          const obj = parent as Record<string, unknown>;
          if (!Array.isArray(obj[subKey])) obj[subKey] = [];
          (obj[subKey] as string[]).push(val);
        }
      } else if (topKey) {
        if (!Array.isArray(result[topKey])) result[topKey] = [];
        (result[topKey] as string[]).push(val);
      }
      continue;
    }

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1).trim();

    if (indent === 0) {
      topKey = key;
      subKey = null;
      if (!rawVal) {
        result[key] = {};
      } else {
        const arr = parseInlineArray(rawVal);
        result[key] = arr !== null ? arr : stripMatchingQuotes(rawVal);
      }
    } else if (topKey) {
      subKey = key;
      if (
        !result[topKey] ||
        typeof result[topKey] !== "object" ||
        Array.isArray(result[topKey])
      ) {
        result[topKey] = {};
      }
      const parent = result[topKey] as Record<string, unknown>;
      if (!rawVal) {
        parent[key] = [];
      } else {
        const arr = parseInlineArray(rawVal);
        parent[key] = arr !== null ? arr : stripMatchingQuotes(rawVal);
      }
    }
  }

  return result;
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : String(item).trim()))
      .filter((item) => item.length > 0);
  }
  if (typeof value === "string" && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function asStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const cleanKey = k.trim();
    const cleanVal = typeof v === "string" ? v.trim() : String(v ?? "").trim();
    if (cleanKey && cleanVal) {
      out[cleanKey] = cleanVal;
    }
  }
  return out;
}

export function parseAppSkillMarkdown(
  rawContent: string,
  meta: { sourcePath: string; origin: "builtin" | "user" },
): AppSkill {
  const normalized = rawContent.replace(/\r\n/g, "\n");
  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!fmMatch) {
    throw new Error(
      `Missing YAML frontmatter delimited by --- in ${meta.sourcePath}`,
    );
  }
  const frontmatter = parseSimpleYamlFrontmatter(fmMatch[1]);
  const body = fmMatch[2].trim();

  const id = typeof frontmatter.id === "string" ? frontmatter.id.trim() : "";
  if (!id || !/^[a-z0-9][a-z0-9._-]{1,64}$/i.test(id)) {
    throw new Error(`Invalid or missing skill "id" in ${meta.sourcePath}`);
  }
  const title =
    typeof frontmatter.title === "string" && frontmatter.title.trim()
      ? frontmatter.title.trim()
      : id;

  const rawStrategy =
    typeof frontmatter.preferredStrategy === "string"
      ? frontmatter.preferredStrategy.trim()
      : "";
  if (!VALID_STRATEGIES.has(rawStrategy as AppSkillStrategy)) {
    throw new Error(
      `Invalid "preferredStrategy" ("${rawStrategy}") in ${meta.sourcePath}`,
    );
  }

  const rawMatch =
    frontmatter.match &&
    typeof frontmatter.match === "object" &&
    !Array.isArray(frontmatter.match)
      ? (frontmatter.match as Record<string, unknown>)
      : {};

  const match: AppSkillMatchRule = {
    appNames: asStringArray(rawMatch.appNames),
    bundleIds: asStringArray(rawMatch.bundleIds),
    processNames: asStringArray(rawMatch.processNames),
    domains: asStringArray(rawMatch.domains).map((d) =>
      d.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""),
    ),
  };

  if (
    match.appNames.length === 0 &&
    match.bundleIds.length === 0 &&
    match.processNames.length === 0 &&
    match.domains.length === 0
  ) {
    throw new Error(
      `Skill "${id}" must define at least one match rule (appNames, bundleIds, processNames, or domains).`,
    );
  }

  return {
    id,
    title,
    match,
    preferredStrategy: rawStrategy as AppSkillStrategy,
    shortcuts: asStringRecord(frontmatter.shortcuts),
    verificationInvariants: asStringArray(frontmatter.verificationInvariants),
    confirmRequiredActions: asStringArray(frontmatter.confirmRequiredActions),
    blockedActions: asStringArray(frontmatter.blockedActions),
    body,
    sourcePath: meta.sourcePath,
    origin: meta.origin,
  };
}

function resolveDefaultBuiltinSkillsDirs(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const candidates: string[] = [];
  if (env.UNAPP_BUILTIN_SKILLS_DIR?.trim()) {
    candidates.push(resolve(env.UNAPP_BUILTIN_SKILLS_DIR.trim()));
  }
  const thisDir = dirname(fileURLToPath(import.meta.url));
  // Repo layout: bridge/computerUse/appSkills.ts -> ../../skills/apps
  candidates.push(resolve(thisDir, "../../skills/apps"));
  // Bundled desktop layout: desktop/app-bundle/server.mjs -> ./assets/skills/apps
  candidates.push(resolve(thisDir, "assets/skills/apps"));
  // Working directory fallback
  candidates.push(resolve(process.cwd(), "skills/apps"));

  const seen = new Set<string>();
  const existing: string[] = [];
  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    if (existsSync(dir)) {
      existing.push(dir);
    }
  }
  return existing;
}

function resolveDefaultUserSkillsDirs(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const dirs: string[] = [];
  const rawUserDirs = env.UNAPP_USER_SKILLS_DIR?.trim();
  if (rawUserDirs) {
    for (const part of rawUserDirs.split(delimiter)) {
      const clean = part.trim();
      if (clean) dirs.push(resolve(clean));
    }
  }
  if (env.UNAPP_DISABLE_HOME_SKILLS !== "1") {
    const homeDir = join(homedir(), ".unapp", "skills", "apps");
    if (existsSync(homeDir)) {
      dirs.push(homeDir);
    }
  }
  return dirs;
}

function scanSkillDirectory(
  rootDir: string,
  origin: "builtin" | "user",
): { skills: AppSkill[]; errors: AppSkillLoadError[] } {
  const skills: AppSkill[] = [];
  const errors: AppSkillLoadError[] = [];
  if (!existsSync(rootDir)) return { skills, errors };

  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch (err) {
    errors.push({
      sourcePath: rootDir,
      reason: err instanceof Error ? err.message : "Failed to read skills directory",
    });
    return { skills, errors };
  }

  for (const entry of entries) {
    const fullPath = join(rootDir, entry.name);
    let skillFile: string | null = null;
    if (entry.isDirectory()) {
      const candidate = join(fullPath, "SKILL.md");
      if (existsSync(candidate)) {
        skillFile = candidate;
      }
    } else if (entry.isFile() && entry.name.toLowerCase() === "skill.md") {
      skillFile = fullPath;
    } else if (entry.isSymbolicLink()) {
      try {
        const st = statSync(fullPath);
        if (st.isDirectory()) {
          const candidate = join(fullPath, "SKILL.md");
          if (existsSync(candidate)) skillFile = candidate;
        }
      } catch {
        /* ignore broken symlink */
      }
    }

    if (!skillFile) continue;
    try {
      const raw = readFileSync(skillFile, "utf8");
      const parsed = parseAppSkillMarkdown(raw, {
        sourcePath: skillFile,
        origin,
      });
      skills.push(parsed);
    } catch (err) {
      errors.push({
        sourcePath: skillFile,
        reason: err instanceof Error ? err.message : "Invalid SKILL.md",
      });
    }
  }

  return { skills, errors };
}

function normalizeToken(raw: string | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

function stripExeSuffix(raw: string): string {
  return raw.replace(/\.exe$/i, "");
}

function extractDomainsFromQuery(query: AppSkillMatchQuery): string[] {
  const domains = new Set<string>();
  const addDomain = (raw: string | undefined) => {
    const s = normalizeToken(raw);
    if (!s) return;
    try {
      const withScheme = /^[a-z]+:\/\//i.test(s) ? s : `https://${s}`;
      const u = new URL(withScheme);
      if (u.hostname && u.hostname.includes(".")) {
        domains.add(u.hostname.toLowerCase());
      }
    } catch {
      /* ignore non-URL tokens */
    }
  };

  addDomain(query.domain);
  addDomain(query.url);

  // Extract domain-like tokens embedded in windowTitle or free-text query
  for (const text of [query.windowTitle, query.query]) {
    if (!text) continue;
    const matches = text.match(
      /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,16}\b/gi,
    );
    if (matches) {
      for (const m of matches) domains.add(m.toLowerCase());
    }
  }

  return [...domains];
}

function domainMatchesRule(candidateDomain: string, ruleDomain: string): boolean {
  const c = candidateDomain.toLowerCase();
  const r = ruleDomain.toLowerCase();
  return c === r || c.endsWith(`.${r}`);
}

/**
 * Purely data-driven matching between a runtime window/URL/query and a declarative AppSkill.
 * Zero app-specific hardcoding.
 */
export function scoreAppSkillMatch(
  skill: AppSkill,
  query: AppSkillMatchQuery,
): AppSkillMatchResult | null {
  let score = 0;
  const matchedBy: string[] = [];

  const qBundle = normalizeToken(query.bundleId);
  const qProc = normalizeToken(query.processName);
  const qApp = normalizeToken(query.appName);
  const qTitle = normalizeToken(query.windowTitle);
  const qText = normalizeToken(query.query);
  const qDomains = extractDomainsFromQuery(query);

  if (qBundle) {
    for (const ruleBundle of skill.match.bundleIds) {
      const rb = ruleBundle.toLowerCase();
      if (qBundle === rb) {
        score += 100;
        matchedBy.push(`bundleId:${ruleBundle}`);
        break;
      }
    }
  }

  if (qProc) {
    const qProcBase = stripExeSuffix(qProc);
    for (const ruleProc of skill.match.processNames) {
      const rp = ruleProc.toLowerCase();
      if (qProc === rp || qProcBase === stripExeSuffix(rp)) {
        score += 90;
        matchedBy.push(`processName:${ruleProc}`);
        break;
      }
    }
  }

  if (qApp) {
    for (const ruleApp of skill.match.appNames) {
      const ra = ruleApp.toLowerCase();
      if (qApp === ra) {
        score += 85;
        matchedBy.push(`appName:${ruleApp}`);
        break;
      }
      if (qApp.includes(ra) || ra.includes(qApp)) {
        score += 60;
        matchedBy.push(`appName~:${ruleApp}`);
        break;
      }
    }
  }

  if (qDomains.length > 0 && skill.match.domains.length > 0) {
    let bestDomainScore = 0;
    let bestRule = "";
    for (const qd of qDomains) {
      for (const rd of skill.match.domains) {
        if (qd === rd.toLowerCase()) {
          bestDomainScore = Math.max(bestDomainScore, 95);
          bestRule = rd;
        } else if (domainMatchesRule(qd, rd)) {
          bestDomainScore = Math.max(bestDomainScore, 80);
          if (!bestRule) bestRule = rd;
        }
      }
    }
    if (bestDomainScore > 0) {
      score += bestDomainScore;
      matchedBy.push(`domain:${bestRule}`);
    }
  }

  if (qTitle) {
    for (const ruleApp of skill.match.appNames) {
      const ra = ruleApp.toLowerCase();
      if (ra.length >= 2 && qTitle.includes(ra)) {
        score += 55;
        matchedBy.push(`windowTitle:${ruleApp}`);
        break;
      }
    }
  }

  if (qText) {
    for (const ruleApp of skill.match.appNames) {
      const ra = ruleApp.toLowerCase();
      if (ra.length >= 2 && qText.includes(ra)) {
        score += 40;
        matchedBy.push(`query:${ruleApp}`);
        break;
      }
    }
    if (qText.includes(skill.id.toLowerCase())) {
      score += 50;
      matchedBy.push(`id:${skill.id}`);
    }
  }

  if (score <= 0) return null;
  return { skill, score, matchedBy };
}

export function buildAppSkillMatchSummary(
  match: AppSkillMatchResult,
): AppSkillMatchSummary {
  const snippet = match.skill.body
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);
  return {
    id: match.skill.id,
    title: match.skill.title,
    preferredStrategy: match.skill.preferredStrategy,
    matchedBy: [...match.matchedBy],
    score: match.score,
    shortcuts: { ...match.skill.shortcuts },
    verificationInvariants: [...match.skill.verificationInvariants],
    confirmRequiredActions: [...match.skill.confirmRequiredActions],
    blockedActions: [...match.skill.blockedActions],
    ...(snippet ? { guideSnippet: snippet } : {}),
  };
}

export class AppSkillRegistry {
  private readonly builtinDirs: string[];
  private readonly userDirs: string[];
  private skills = new Map<string, AppSkill>();
  private loadErrors: AppSkillLoadError[] = [];

  constructor(opts?: {
    builtinDirs?: string[];
    userDirs?: string[];
    env?: NodeJS.ProcessEnv;
  }) {
    const env = opts?.env ?? process.env;
    this.builtinDirs = opts?.builtinDirs ?? resolveDefaultBuiltinSkillsDirs(env);
    this.userDirs = opts?.userDirs ?? resolveDefaultUserSkillsDirs(env);
    this.reload();
  }

  reload(): void {
    const nextSkills = new Map<string, AppSkill>();
    const nextErrors: AppSkillLoadError[] = [];

    for (const dir of this.builtinDirs) {
      const { skills, errors } = scanSkillDirectory(dir, "builtin");
      for (const s of skills) {
        if (!nextSkills.has(s.id)) {
          nextSkills.set(s.id, s);
        }
      }
      nextErrors.push(...errors);
    }

    // User custom skills cleanly extend or override built-in skills by ID
    for (const dir of this.userDirs) {
      const { skills, errors } = scanSkillDirectory(dir, "user");
      for (const s of skills) {
        nextSkills.set(s.id, s);
      }
      nextErrors.push(...errors);
    }

    this.skills = nextSkills;
    this.loadErrors = nextErrors;
  }

  list(): AppSkill[] {
    return [...this.skills.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): AppSkill | undefined {
    return this.skills.get(id);
  }

  getLoadErrors(): AppSkillLoadError[] {
    return [...this.loadErrors];
  }

  matchAll(query: AppSkillMatchQuery): AppSkillMatchResult[] {
    const matches: AppSkillMatchResult[] = [];
    for (const skill of this.skills.values()) {
      const scored = scoreAppSkillMatch(skill, query);
      if (scored) matches.push(scored);
    }
    return matches.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.skill.origin !== b.skill.origin) {
        return a.skill.origin === "user" ? -1 : 1;
      }
      return a.skill.id.localeCompare(b.skill.id);
    });
  }

  match(query: AppSkillMatchQuery): AppSkillMatchResult | null {
    return this.matchAll(query)[0] ?? null;
  }

  matchSummary(query: AppSkillMatchQuery): AppSkillMatchSummary | undefined {
    const top = this.match(query);
    return top ? buildAppSkillMatchSummary(top) : undefined;
  }
}
