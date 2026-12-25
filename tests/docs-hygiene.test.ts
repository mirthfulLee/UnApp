import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

const ROOT_DOCS = [
  "README.md",
  "README.zh-CN.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "CHANGELOG.md",
  "LICENSE",
];

const GITHUB_FILES = [
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/feature_request.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/workflows/ci.yml",
];

function listActiveDocs(): string[] {
  return readdirSync(resolve("docs"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => `docs/${entry.name}`)
    .sort();
}

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/^```[\s\S]*?^```/gm, "");
}

function githubHeadingSlugs(markdown: string): Set<string> {
  const clean = stripFencedCodeBlocks(markdown);
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  for (const line of clean.split(/\r?\n/)) {
    const match = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (!match) continue;
    const raw = match[1]
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[`*_~]/g, "")
      .trim()
      .toLowerCase();
    const base = raw
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .replace(/\s+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!base) continue;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

function assertCleanText(file: string, content: string): void {
  assert.ok(
    !/(?:\/Users\/|\/home\/[a-zA-Z0-9._-]+\/|[A-Za-z]:\\Users\\)/.test(content),
    `Personal absolute path leaked in ${file}`,
  );
  assert.ok(
    !/\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/.test(
      content,
    ),
    `Private RFC1918 IP leaked in ${file}`,
  );
  assert.ok(!/\bssh\s+win\b/i.test(content), `Personal host alias leaked in ${file}`);
  assert.ok(!/<backup-dir>/i.test(content), `Internal backup placeholder leaked in ${file}`);
  assert.ok(!/copilotkit/i.test(content), `Outdated CopilotKit reference in ${file}`);

  assert.ok(
    !/\b(?:W(?:[0-9]|1[0-9])[a-z]?|P[01])\b/.test(content),
    `Internal sprint code leaked in ${file}`,
  );
}

test("Open-source governance files, GitHub templates, and offline CI exist and stay clean", () => {
  for (const file of [...ROOT_DOCS, ...GITHUB_FILES]) {
    const abs = resolve(file);
    assert.ok(existsSync(abs), `Missing required open-source file: ${file}`);
    const content = readFileSync(abs, "utf8");
    assertCleanText(file, content);
  }

  const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.homepage, "https://github.com/mirthfulLee/UnApp#readme");
  assert.equal(pkg.repository?.url, "https://github.com/mirthfulLee/UnApp.git");
  assert.equal(pkg.bugs?.url, "https://github.com/mirthfulLee/UnApp/issues");
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.length >= 6);

  const ci = readFileSync(resolve(".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /node-version:\s*["']?24["']?/);
  assert.match(ci, /\bnpm ci\b/);
  assert.match(ci, /\bnpm run build\b/);
  assert.match(ci, /\bnpm test\b/);
  assert.ok(!/secrets\./i.test(ci), "Offline CI workflow must not require external secrets");
});

test("Active docs maintain bilingual parity, breadcrumbs, zero leaks, and zero dead links or anchors", () => {
  const activeDocs = listActiveDocs();
  assert.ok(activeDocs.includes("docs/README.md"), "Missing docs/README.md");
  assert.ok(activeDocs.includes("docs/README.zh-CN.md"), "Missing docs/README.zh-CN.md");
  assert.ok(activeDocs.includes("docs/ARCHITECTURE.md"), "Missing docs/ARCHITECTURE.md");
  assert.ok(activeDocs.includes("docs/ARCHITECTURE.zh-CN.md"), "Missing docs/ARCHITECTURE.zh-CN.md");

  const activeSet = new Set(activeDocs);
  for (const doc of activeDocs) {
    if (doc.endsWith(".zh-CN.md")) {
      const enTwin = doc.replace(/\.zh-CN\.md$/, ".md");
      assert.ok(activeSet.has(enTwin), `Missing English mirror for ${doc}: ${enTwin}`);
    } else {
      const zhTwin = doc.replace(/\.md$/, ".zh-CN.md");
      assert.ok(activeSet.has(zhTwin), `Missing Chinese mirror for ${doc}: ${zhTwin}`);
    }
  }

  const allMarkdown = [
    ...ROOT_DOCS.filter((f) => f.endsWith(".md")),
    ".github/PULL_REQUEST_TEMPLATE.md",
    ...activeDocs,
  ];
  const slugCache = new Map<string, Set<string>>();
  const getSlugs = (absPath: string): Set<string> => {
    let cached = slugCache.get(absPath);
    if (!cached) {
      cached = githubHeadingSlugs(readFileSync(absPath, "utf8"));
      slugCache.set(absPath, cached);
    }
    return cached;
  };

  const linkRegex = /!?\[[^\]]*\]\(([^)]+)\)/g;

  for (const doc of allMarkdown) {
    const absDoc = resolve(doc);
    const content = readFileSync(absDoc, "utf8");
    assertCleanText(doc, content);

    // Check unified breadcrumbs for active docs
    if (doc.startsWith("docs/")) {
      const name = basename(doc);
      if (name === "README.md") {
        assert.match(content, /\.\.\/README\.md/);
        assert.match(content, /README\.zh-CN\.md/);
      } else if (name === "README.zh-CN.md") {
        assert.match(content, /\.\.\/README\.zh-CN\.md/);
        assert.match(content, /README\.md/);
      } else if (name.endsWith(".zh-CN.md")) {
        const enName = name.replace(/\.zh-CN\.md$/, ".md");
        assert.match(content, /\.\.\/README\.zh-CN\.md/, `Missing README breadcrumb in ${doc}`);
        assert.match(content, /README\.zh-CN\.md/, `Missing Docs Index breadcrumb in ${doc}`);
        assert.ok(content.includes(`(${enName})`), `Missing English link in ${doc}`);
      } else {
        const zhName = name.replace(/\.md$/, ".zh-CN.md");
        assert.match(content, /\.\.\/README\.md/, `Missing README breadcrumb in ${doc}`);
        assert.match(content, /\(README\.md\)/, `Missing Docs Index breadcrumb in ${doc}`);
        assert.ok(content.includes(`(${zhName})`), `Missing Chinese link in ${doc}`);
      }
    }

    const stripped = stripFencedCodeBlocks(content);
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(stripped)) !== null) {
      const target = match[1].trim().split(/\s+/)[0];
      if (/^(https?:|mailto:)/i.test(target)) continue;

      const [rawPath, rawAnchor] = target.split("#");
      const cleanPath = rawPath.split("?")[0];
      const targetAbs = cleanPath
        ? resolve(dirname(absDoc), cleanPath)
        : absDoc;

      assert.ok(existsSync(targetAbs), `Broken relative link in ${doc}: ${target}`);

      if (rawAnchor && targetAbs.endsWith(".md")) {
        const decodedAnchor = decodeURIComponent(rawAnchor).toLowerCase();
        const slugs = getSlugs(targetAbs);
        assert.ok(
          slugs.has(decodedAnchor),
          `Broken heading anchor in ${doc}: ${target} (resolved to ${targetAbs})`,
        );
      }
    }
  }

  // Verify storefront README cross-links, Supported Agents kbd pills, and architecture diagrams in docs/ARCHITECTURE*
  const readmeEn = readFileSync(resolve("README.md"), "utf8");
  const readmeZh = readFileSync(resolve("README.zh-CN.md"), "utf8");
  const archEn = readFileSync(resolve("docs/ARCHITECTURE.md"), "utf8");
  const archZh = readFileSync(resolve("docs/ARCHITECTURE.zh-CN.md"), "utf8");
  assert.ok(archEn.includes("```mermaid"), "docs/ARCHITECTURE.md missing mermaid diagram");
  assert.ok(archZh.includes("```mermaid"), "docs/ARCHITECTURE.zh-CN.md missing mermaid diagram");
  for (const required of [
    "<kbd>",
    "docs/README.md",
    "docs/ARCHITECTURE.md",
    "docs/MCP_CONNECTORS.md",
    "docs/DEPLOYMENT.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "CODE_OF_CONDUCT.md",
    "CHANGELOG.md",
    "LICENSE",
  ]) {
    assert.ok(readmeEn.includes(required), `README.md missing required reference: ${required}`);
  }
  for (const required of [
    "<kbd>",
    "docs/README.zh-CN.md",
    "docs/ARCHITECTURE.zh-CN.md",
    "docs/MCP_CONNECTORS.zh-CN.md",
    "docs/DEPLOYMENT.zh-CN.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "CODE_OF_CONDUCT.md",
    "CHANGELOG.md",
    "LICENSE",
  ]) {
    assert.ok(readmeZh.includes(required), `README.zh-CN.md missing required reference: ${required}`);
  }

  // Ensure every active doc (except README*) is linked from docs/README.md / docs/README.zh-CN.md
  const docsIndexEn = readFileSync(resolve("docs/README.md"), "utf8");
  const docsIndexZh = readFileSync(resolve("docs/README.zh-CN.md"), "utf8");
  for (const doc of activeDocs) {
    const name = basename(doc);
    if (name === "README.md" || name === "README.zh-CN.md") continue;
    if (name.endsWith(".zh-CN.md")) {
      assert.ok(docsIndexZh.includes(`(${name})`), `docs/README.zh-CN.md missing entry for ${name}`);
      assert.ok(docsIndexEn.includes(`(${name})`), `docs/README.md missing Chinese link for ${name}`);
    } else {
      assert.ok(docsIndexEn.includes(`(${name})`), `docs/README.md missing entry for ${name}`);
      assert.ok(docsIndexZh.includes(`(${name})`), `docs/README.zh-CN.md missing English link for ${name}`);
    }
  }
});
