// Compare two built bundles with the same intercepted intent and zero live traffic.
// node tests/progressiveBench.mjs <P0-dist> <P1-dist>
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { bind } from "../src/blueprints.ts";
const origin = "http://127.0.0.1:4217",
  delay = 1200;
const browser = await chromium.launch();
const roots = process.argv.slice(2);
assert.equal(roots.length, 2);
try {
  for (let i = 1; i <= 5; i++)
    for (const index of [i % 2, 1 - (i % 2)]) {
      const page = await browser.newPage({
        serviceWorkers: "block",
        viewport: { width: 1420, height: 960 },
      });
      let calls = 0;
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", async (r) => {
        const u = new URL(r.request().url());
        if (u.origin === origin && u.pathname === "/api/intent") {
          calls++;
          await new Promise((ok) => setTimeout(ok, delay));
          return r.fulfill({
            json: {
              intent: { action: "design", spec: bind({ subject: "reading" }) },
            },
          });
        }
        if (
          u.origin === origin &&
          /^\/(?:assets\/[\w.-]+|mark\.svg)?$/.test(u.pathname)
        )
          return r.fulfill({
            path: resolve(roots[index], u.pathname.slice(1) || "index.html"),
          });
        errors.push(u.pathname);
        return r.abort();
      });
      await page.addInitScript(() =>
        localStorage.setItem("personal-agent.model.2", "codex"),
      );
      await page.goto(origin);
      await page
        .locator("[data-pa]")
        .fill(
          "Build a reading tracker with the title Reading progress and a chart of books by state.",
        );
      const result = await page.locator(".composer .send").evaluate(
        (el) =>
          new Promise((resolve, reject) => {
            const start = performance.now();
            let firstMs;
            el.click();
            function read() {
              const ms = Number((performance.now() - start).toFixed(1));
              const early = document.querySelector(
                ".prepFields select:enabled",
              );
              const ready = document.querySelector(
                ".studio .stTop .primary:enabled",
              );
              if (!firstMs && early && early.getBoundingClientRect().width) {
                early.value = "table";
                early.dispatchEvent(new Event("change", { bubbles: true }));
                firstMs = ms;
              }
              if (
                ready &&
                ready.getBoundingClientRect().width &&
                !sessionStorage.getItem("personal-agent.outbox.1")
              ) {
                resolve({
                  firstMs: firstMs ?? ms,
                  completeMs: ms,
                  editedDuringWait: !!firstMs,
                  table: !!document.querySelector(".studio.table"),
                });
              } else if (ms > 6500) reject(Error("timeout"));
              else requestAnimationFrame(read);
            }
            read();
          }),
      );
      assert.deepEqual(errors, []);
      assert.equal(calls, 1);
      assert.equal(result.table, index === 1);
      assert.equal(result.editedDuringWait, index === 1);
      console.log(
        JSON.stringify({
          round: i,
          bundle: index ? "P1" : "P0",
          delay,
          calls,
          ...result,
        }),
      );
      await page.close();
    }
} finally {
  await browser.close();
}
