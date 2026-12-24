// In-memory Chromium bundle. No server, user profile, real credentials or model APIs.
import { build } from "esbuild";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { positive, negative } from "./semanticCacheCases.ts";
const { outputFiles } = await build({
  stdin: {
    contents: [
      "semanticCache",
      "identity",
      "model",
      "templates",
      "blueprints",
      "i18n",
    ]
      .map((name) => 'export * from "./src/' + name + '.ts"')
      .join("\n"),
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "app",
  write: false,
  minify: true,
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const stray = [];
  const origin = "https://cache.invalid/";
  await page.route("**/*", async (r) => {
    if (r.request().isNavigationRequest() && r.request().url() === origin)
      return r.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Fixture</title>",
      });
    stray.push(r.request().resourceType());
    await r.abort();
  });
  async function boot() {
    await page.goto(origin);
    await page.addScriptTag({ content: outputFiles[0].text });
  }
  await boot();
  const alternate = await page.evaluate(() => {
    const d = app.initialDirectory();
    const alt = crypto.randomUUID();
    d.profiles.push({ id: alt, name: "Synthetic", role: "Synthetic" });
    localStorage.setItem(app.directoryKey, JSON.stringify(d));
    return alt;
  });
  const report = await page.evaluate(
    async ({ positive, negative }) => {
      const workspace = app.blankWorkspace();
      const signal = new AbortController().signal;
      const scope = await app.scopeKey(workspace, "demo");
      const lookup = (text) => app.semanticLookup(text, scope, signal);
      const route = (text) => app.route(workspace, "demo", text, signal);
      const probe = positive[0][0];
      const unseeded = await lookup(probe);
      for (const cmd of ["Create a reading tracker", "Create a home budget"]) {
        const plan = await route(cmd);
        await app.remember(plan, plan.intent, signal);
      }
      const start = performance.now();
      const cold = await lookup(probe);
      const coldMs = performance.now() - start;
      let total = 0;
      for (const [text, expected] of positive) {
        const plan = await route(text);
        if (
          plan?.semantic &&
          !plan.existing &&
          JSON.stringify(plan.intent.spec) ===
            JSON.stringify(app.bind(expected))
        )
          total++;
      }
      let unsafe = 0;
      for (const text of negative) if ((await route(text))?.semantic) unsafe++;
      // Measure batches to avoid 0.1ms timer rounding dominating microsecond calls.
      async function time(fn, size) {
        const samples = [];
        for (let round = 0; round < 50; round++) {
          const start = performance.now();
          for (let i = 0; i < size; i++)
            await fn(positive[(round * size + i) % positive.length][0]);
          samples.push((performance.now() - start) / size);
        }
        samples.sort((a, b) => a - b);
        return {
          batches: samples.length,
          size,
          medianMs: samples[24],
          p95Ms: samples[47],
        };
      }
      return {
        scope,
        language: app.lang,
        unseededMiss: !unseeded,
        coldHit: !!cold,
        coldMs,
        matched: total,
        positive: positive.length,
        rejected: negative.length - unsafe,
        negative: negative.length,
        lookup: await time(lookup, 100),
        route: await time(route, 10),
      };
    },
    { positive, negative },
  );
  const scope = report.scope;
  delete report.scope;
  assert.equal(report.language, "en");
  assert.ok(report.unseededMiss && report.coldHit);
  assert.equal(report.matched, positive.length);
  assert.equal(report.rejected, negative.length);
  const check = async (id, hit, lang = "en") => {
    await page.evaluate(
      ({ id, lang }) => {
        sessionStorage.setItem("personal-agent.selected.1", id);
        localStorage.setItem(app.languageKey, lang);
      },
      { id, lang },
    );
    await boot();
    const actual = await page.evaluate(
      async ({ scope, text }) => ({
        id: app.currentId,
        lang: app.lang,
        routed: !!(await app.route(app.blankWorkspace(), "demo", text))
          ?.semantic,
        // Reuse the original digest deliberately to exercise PA key namespacing separately.
        direct: !!(await app.semanticLookup(
          text,
          scope,
          new AbortController().signal,
        )),
      }),
      { scope, text: positive[4][0] },
    );
    assert.deepEqual(actual, {
      id,
      lang,
      routed: hit,
      direct: id === "default",
    });
  };
  await check(alternate, false);
  await check("default", false, "zh");
  await check("default", true);
  assert.deepEqual(stray, []);
  console.log(
    JSON.stringify(
      {
        chromium: browser.version(),
        ...report,
        otherPAMiss: true,
        languageChangeMiss: true,
        restoredHit: true,
        unexpectedRequests: stray.length,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
