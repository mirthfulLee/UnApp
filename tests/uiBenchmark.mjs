// Run from project root with a built dist.
// Explicit --live permits up to one real Codex exec per synthetic request.
// Default mode selects Codex but blocks exec, useful for local-path regressions.
import { chromium } from "@playwright/test";
import { preview } from "vite";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { usageHeader } from "../src/uiMetrics.ts";

const root = resolve(
  process.argv.slice(2).find((x) => !x.startsWith("--")) ?? ".",
);
const live = process.argv.includes("--live");
const rounds = Number(process.env.ROUNDS || 1);
if (
  !Number.isInteger(rounds) ||
  rounds < 1 ||
  rounds > 50 ||
  (live && rounds !== 1)
)
  throw Error("Use one round with --live or 1–50 local rounds");
const prompts = {
  create: "Create a reading progress tracker",
  repeat: "Create a reading progress tracker",
  edit: "Switch to table layout",
  compose: "Create a course progress tracker with a chart",
};
let sample;
const spawn = childProcess.spawn;
// Tap CLI stdout only in this process. The unchanged baseline does not
// expose usage to the browser. Never write JSONL or model text to disk.
childProcess.spawn = function (file, args, ...rest) {
  if (!file.endsWith("/codex") || args[0] !== "exec")
    return spawn(file, args, ...rest);
  const row = sample;
  if (!live || !row || row.calls++) throw Error("Unexpected model call");
  const cp = spawn(file, args, ...rest);
  let output = "";
  cp.stdout.on("data", (chunk) => {
    if (output.length < 262144) output += chunk;
  });
  cp.once("close", () => {
    const header = usageHeader(output);
    row.usage = header === "unknown" ? null : JSON.parse(header);
    output = "";
  });
  return cp;
};
syncBuiltinESMExports();

const secret = randomUUID();
let origin;
const server = await preview({
  root,
  build: { outDir: process.env.BENCH_DIST || "dist" },
  logLevel: "error",
  preview: { host: "127.0.0.1", port: 0, strictPort: true },
  plugins: [
    {
      name: "isolated-ui-benchmark",
      enforce: "pre",
      configurePreviewServer(server) {
        // The deployment guard pins port 4217. Authenticate this test
        // browser and check the actual ephemeral origin before translation.
        server.middlewares.use((req, res, next) => {
          const api = req.url?.startsWith("/api/");
          if (
            !origin ||
            req.headers["x-benchmark"] !== secret ||
            "http://" + req.headers.host !== origin ||
            (api &&
              (req.headers.origin !== origin ||
                !["/api/status", "/api/intent"].includes(req.url)))
          ) {
            res.writeHead(403).end();
            return;
          }
          if (api) {
            req.headers.host = "127.0.0.1:4217";
            req.headers.origin = "http://127.0.0.1:4217";
            if (req.url === "/api/intent") {
              if (!sample) {
                res.writeHead(403).end();
                return;
              }
              const row = sample;
              row.posts++;
              res.once("finish", () => {
                row.header = res.getHeader("X-Unapp-Usage");
              });
            }
          }
          next();
        });
      },
    },
  ],
});
origin = "http://127.0.0.1:" + server.httpServer.address().port;
let browser;
try {
  browser = await chromium.launch({
    env: {
      ...process.env,
      LD_LIBRARY_PATH: resolve(
        "node_modules/.browser/usr/lib/x86_64-linux-gnu",
      ),
      FONTCONFIG_FILE: resolve("tests/fonts.conf"),
    },
  });
  console.log(
    JSON.stringify({
      node: process.version,
      chromium: browser.version(),
      live,
      rounds,
    }),
  );
  for (let i = 0; i < rounds; i++) {
    const page = await browser.newPage({
      locale: "en-US",
      viewport: { width: 1440, height: 1060 },
      serviceWorkers: "block",
    });
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue({
            headers: { ...route.request().headers(), "x-benchmark": secret },
          })
        : route.abort(),
    );
    await page.goto(origin);
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click();
    await click("Settings");
    await click("Model settings");
    await page
      .getByRole("button", { name: /^Codex/ })
      .click({ timeout: 12000 });
    let previous = {};
    for (const path of ["create", "reopen", "repeat", "edit", "compose"]) {
      if (path !== "edit") await click("New task");
      const reopen = path === "reopen";
      if (!reopen) await page.locator(".composer textarea").fill(prompts[path]);
      const button = page
        .locator(reopen ? "nav button[data-current]" : ".composer .send")
        .first();
      sample = { round: i + 1, path, posts: 0, calls: 0 };
      const timing = await button.evaluate(
        (el, path) =>
          new Promise((resolve) => {
            const t = performance.now();
            el.click();
            function check() {
              const ms = performance.now() - t;
              const add = document.querySelector(
                ".studio .stTop .primary:enabled",
              );
              const busy =
                sessionStorage.getItem("personal-agent.outbox.1") ||
                document.querySelector('[aria-label="Stop generating"]');
              const ready =
                add?.getClientRects().length &&
                !busy &&
                (path !== "edit" || document.querySelector(".studio.table")) &&
                (path !== "compose" ||
                  document.querySelector(".studio .stChart"));
              if (ready || ms > 68000 || (!busy && ms > 1500))
                resolve({
                  interactive: !!ready,
                  ms: Math.round(ms * 10) / 10,
                  table: !!document.querySelector(".studio.table"),
                  chart: !!document.querySelector(".studio .stChart"),
                });
              else requestAnimationFrame(check);
            }
            requestAnimationFrame(check);
          }),
        path,
      );
      const row = sample;
      sample = undefined;
      if (row.header?.startsWith("{")) row.header = JSON.parse(row.header);
      row.tokens =
        row.calls === 0
          ? 0
          : row.usage
            ? row.usage.input_tokens + row.usage.output_tokens
            : null;

      // Give callbacks from this operation a chance to finish before a new sample.
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      const metrics = await page.evaluate(() =>
        JSON.parse(
          localStorage.getItem("personal-agent.ui-metrics.1") || "null",
        ),
      );
      if (metrics) {
        if (process.argv.includes("--check-panel")) {
          const title =
            path === "compose" ? "Course progress" : "Reading progress";
          if (
            (await page.locator(".studio h1").innerText()) !== title ||
            !timing.chart
          )
            throw Error("Unexpected chart or heading at " + path);
        }
        const changed = Object.keys(metrics).filter(
          (key) => metrics[key].operations !== (previous[key]?.operations ?? 0),
        );
        if (changed.length !== 1)
          throw Error("Expected one measured operation at " + path);
        row.route = changed[0];
        const now = metrics[row.route],
          before = previous[row.route];
        row.stages = Object.fromEntries(
          Object.entries(now.time).map(([key, value]) => [
            key,
            Math.round((value - (before?.time[key] ?? 0)) * 10) / 10,
          ]),
        );
        if (now.requests - (before?.requests ?? 0) !== row.calls)
          throw Error("Unexpected request count at " + path);
        previous = metrics;
      }
      console.log(JSON.stringify({ ...row, ...timing }));
      if (!timing.interactive || row.calls > 1 || row.posts !== row.calls)
        throw Error("Benchmark failed at " + path);
    }
    if (process.argv.includes("--check-panel")) {
      if (!Object.keys(previous).length) throw Error("No UI statistics");
      await click("Settings");
      await page.getByText("UI speed & tokens", { exact: true }).waitFor();
      await click("Clear UI statistics");
      await page.getByText("No measurements yet.", { exact: true }).waitFor();
      if (
        await page.evaluate(
          () => localStorage.getItem("personal-agent.ui-metrics.1") !== null,
        )
      )
        throw Error("Statistics were not cleared");
      await page.keyboard.press("Escape");
      await page.locator(".studio .stChart").waitFor();
      // Synthetic headers only, after all timings. Verify a missing report
      // doesn't convert a partial sum to a seemingly complete total.
      let responses = 0;
      await page.route(origin + "/api/intent", (route) => {
        responses++;
        if (responses === 4) return; // Delay until the browser aborts this request.
        if (responses === 3)
          return route.fulfill({
            json: { error: "busy" },
            headers: { "X-Unapp-Usage": "none" },
          });
        return route.fulfill({
          json: { error: "invalid" },
          headers:
            responses === 2
              ? {}
              : {
                  "X-Unapp-Usage": JSON.stringify({
                    input_tokens: 19,
                    output_tokens: 7,
                    cached_input_tokens: 4,
                  }),
                },
        });
      });
      await click("New task");
      for (let count = 1; count <= 4; count++) {
        await page
          .locator(".composer textarea")
          .fill("Explain a synthetic topic " + count);
        const posted = page.waitForRequest(origin + "/api/intent");
        await page.locator(".composer .send").click();
        await posted;
        if (count === 4) await click("Stop generating");
        await page.waitForFunction(
          (n) =>
            JSON.parse(localStorage.getItem("personal-agent.ui-metrics.1"))
              ?.error?.operations === n,
          count,
          { timeout: 3000 },
        );
        const errors = await page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("personal-agent.ui-metrics.1"))
              .error,
        );
        if (
          errors.requests !== [1, 2, 2, 3][count - 1] ||
          errors.unknown !== [0, 1, 1, 2][count - 1]
        )
          throw Error("Model counter mismatch at fixture " + count);
      }
      await click("Settings");
      const panel = page
        .locator("section")
        .filter({ hasText: "UI speed & tokens" });
      const shown = await panel.innerText();
      if (
        !shown.includes("Tokens Unknown") ||
        !shown.includes("Input 19") ||
        !shown.includes("Output 7") ||
        !shown.includes("Model requests 3")
      )
        throw Error("Unknown usage panel mismatch");
      await page.evaluate(() =>
        localStorage.setItem("personal-agent.language.1", "zh"),
      );
      await page.reload();
      await click("设置");
      await page.setViewportSize({ width: 320, height: 720 });
      const zh = page
        .locator("section")
        .filter({ hasText: "界面速度与 Token" });
      if (!(await zh.innerText()).includes("Token 未知"))
        throw Error("Missing Chinese usage");
      await click("清除界面统计");
      await page.getByText("暂无统计。", { exact: true }).waitFor();
      console.log(JSON.stringify({ panel: "ok", fixtures: responses }));
    }
    await page.context().close();
  }
} finally {
  await browser?.close();
  await server.close();
}
