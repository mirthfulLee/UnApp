import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import tls from "node:tls";
import {
  DEFAULT_ENABLED_PLUGIN_IDS,
  SERVICE_PLUGIN_CATEGORY_IDS,
} from "../src/servicePluginTypes.ts";
import type { Command } from "../src/protocol.ts";
import {
  BUILTIN_SERVICE_PLUGINS,
  invokeServicePlugin,
  listServicePlugins,
  resetPluginWriteTokens,
  updateServicePlugins,
} from "../bridge/servicePlugins.ts";
import {
  PluginDriverError,
  assertSafeExternalUrl,
} from "../bridge/pluginDrivers/httpSafe.ts";
import { decodeMimeHeader } from "../bridge/pluginDrivers/imapDriver.ts";
import {
  RuntimeConfigError,
  effectiveAllowedLocalDirs,
  migrateRuntimeConfig,
  resolveAuthorizedLocalDir,
  updateRuntimeSettings,
  validateLocalFilesRoot,
} from "../bridge/runtimeConfig.ts";
import {
  buildCodexThreadStartParams,
  buildCodexTurnStartParams,
} from "../bridge/codexAppServer.ts";
import {
  CLAUDE_READONLY_TOOLS,
  READONLY_ACP_CLIENT_CAPABILITIES,
  buildAcpSessionNewParams,
  buildClaudeCliArgs,
} from "../bridge/acp.ts";
import { resolveReadOnlyWorkspaceCwd } from "../bridge/sandboxRunner.ts";
import {
  MAX_DATASET_DIGEST_CHARS,
  MAX_SURFACE_OUTLINE_CHARS,
  STATIC_STREAM_PREFIX,
  buildPrefixStablePrompt,
  buildUnoptimizedFullInjectionBaseline,
  detectClassicArchetypeHint,
  projectDatasetDigest,
  selectRelevantPluginsForIntent,
  summarizeSurfaceOutline,
} from "../bridge/promptOptimizer.ts";
import { allowedPlugins, isPluginsUrl } from "../bridge/http.ts";
import { getVaultSummary } from "../bridge/sessionVault.ts";

function makeTempEnv(prefix: string, opts: { enableVault?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_RUNTIME_CONFIG: join(dir, "runtime.json"),
    UNAPP_VAULT_DIR: join(dir, "vault"),
    UNAPP_VAULT_DISABLE: opts.enableVault ? "" : "1",
    UNAPP_LOCAL_FILES_ROOT: "",
    UNAPP_OFFLINE_PLUGINS: "",
    UNAPP_PLUGIN_TEST_BASE_URL: "",
  };
  return {
    dir,
    env,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeSampleCommand(overrides: Partial<Command> = {}): Command {
  return {
    lang: "zh",
    provider: "codex",
    text: "帮我对比一下 500 元以内的降噪耳机参数和价格",
    today: "2026-12-26",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    ...overrides,
  };
}

test("Phase 4A: 7 categories & 26 built-in plugins register completely, disabled gate returns 403, secrets encrypt via AES-256-GCM Vault with zero plaintext echo", async () => {
  const { dir, env, cleanup } = makeTempEnv("unapp-p4a-reg-", { enableVault: true });
  try {
    const initial = listServicePlugins(env);
    assert.equal(initial.categories.length, 7);
    assert.deepEqual(
      initial.categories.map((c) => c.id),
      [...SERVICE_PLUGIN_CATEGORY_IDS],
    );
    assert.ok(
      BUILTIN_SERVICE_PLUGINS.length >= 26,
      `Expected >= 26 built-in plugins, got ${BUILTIN_SERVICE_PLUGINS.length}`,
    );
    // Every category has at least 1 registered plugin
    for (const catId of SERVICE_PLUGIN_CATEGORY_IDS) {
      assert.ok(
        initial.plugins.some((p) => p.category === catId),
        `Category ${catId} must have registered plugins`,
      );
    }
    assert.deepEqual(
      new Set(initial.enabledPluginIds),
      new Set(DEFAULT_ENABLED_PLUGIN_IDS),
    );

    // Disable weather -> invoke MUST fail with 403 plugin_disabled
    await updateServicePlugins({ toggle: { pluginId: "weather", enabled: false } }, env);
    await assert.rejects(
      () =>
        invokeServicePlugin(
          { pluginId: "weather", method: "forecast", args: { city: "Shanghai" } },
          new AbortController().signal,
          env,
        ),
      (err: unknown) =>
        err instanceof PluginDriverError &&
        err.code === "plugin_disabled" &&
        err.status === 403,
    );

    // Attempt to sneak a secret field via plaintext prefs -> rejected!
    await assert.rejects(
      () =>
        updateServicePlugins(
          {
            configure: {
              pluginId: "notion",
              prefs: { apiKey: "ntn_should_not_be_in_prefs" },
            },
          },
          env,
        ),
      (err: unknown) =>
        err instanceof PluginDriverError && err.code === "invalid_input",
    );

    // Save real secrets via vault-encrypted `secrets`
    const notionSecret = "ntn_super_secret_token_424242";
    const imapPassword = "qq_auth_code_99887766";
    const updated = await updateServicePlugins(
      {
        configure: {
          pluginId: "notion",
          secrets: { apiKey: notionSecret },
        },
      },
      env,
    );
    await updateServicePlugins(
      {
        configure: {
          pluginId: "imap-mail",
          prefs: { imapPreset: "qq", imapUser: "tester@qq.com" },
          secrets: { password: imapPassword },
        },
      },
      env,
    );

    const listed = listServicePlugins(env);
    const listedJson = JSON.stringify(listed);
    // Zero plaintext secret echo in API response!
    assert.equal(listedJson.includes(notionSecret), false);
    assert.equal(listedJson.includes(imapPassword), false);

    const notionInfo = listed.plugins.find((p) => p.id === "notion")!;
    assert.equal(notionInfo.configured, true);
    assert.equal(notionInfo.hasSecret, true);
    assert.equal(notionInfo.secretFields.apiKey, true);

    const imapInfo = listed.plugins.find((p) => p.id === "imap-mail")!;
    assert.equal(imapInfo.configured, true);
    assert.equal(imapInfo.hasSecret, true);
    assert.equal(imapInfo.secretFields.password, true);

    // Verify encrypted vault.enc.json on disk with 0600 mode and ZERO plaintext
    const vaultFile = join(dir, "vault", "vault.enc.json");
    const runtimeFile = join(dir, "runtime.json");
    assert.ok(existsSync(vaultFile), "vault.enc.json must be written");
    assert.equal(statSync(vaultFile).mode & 0o777, 0o600);
    const rawVault = readFileSync(vaultFile, "utf8");
    const rawRuntime = readFileSync(runtimeFile, "utf8");
    assert.equal(rawVault.includes(notionSecret), false);
    assert.equal(rawVault.includes(imapPassword), false);
    assert.equal(rawRuntime.includes(notionSecret), false);
    assert.equal(rawRuntime.includes(imapPassword), false);
    assert.ok(getVaultSummary(env).persistedPluginSecrets >= 2);
    assert.ok(updated.plugins.length >= 26);
  } finally {
    cleanup();
  }
});

test("Phase 4A: Offline mock HTTP server verifies web-search, read_article, maps-routing (polyline), weather, shopping-compare (JSON-LD), feishu two-phase confirm, github gh-cli reuse, custom plugins & SSRF blocks", async () => {
  const { env, cleanup } = makeTempEnv("unapp-p4a-http-", { enableVault: false });
  resetPluginWriteTokens();
  const webhookDeliveries: Array<{ path: string; body: unknown }> = [];
  let customAuthHeader = "";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    let rawBody = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      rawBody += chunk;
    });
    req.on("end", () => {
      if (url.pathname === "/ddg/html") {
        const targetArticle = `${baseUrl}/article/clean-test`;
        const targetProduct = `${baseUrl}/product/sony-xm5`;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`
          <html><body>
            <div class="result">
              <a class="result__a" href="/l/?uddg=${encodeURIComponent(targetArticle)}">UnApp Architecture Deep Dive</a>
              <a class="result__snippet">Read how UnApp separates data from view cleanly.</a>
            </div>
            <div class="result">
              <a class="result__a" href="${targetProduct}">Sony WH-1000XM5 ANC Headphones ¥2199</a>
              <div class="result__snippet">Flagship ANC 30小时 蓝牙5.2 USB-C wireless headphones ¥2199</div>
            </div>
          </body></html>
        `);
        return;
      }

      if (url.pathname === "/article/clean-test") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`
          <!doctype html><html><head>
            <title>Clean Article Title</title>
            <meta property="og:site_name" content="TechJournal" />
            <style>.ad { display:block; }</style>
            <script>window.__EVIL_SCRIPT__ = "should_not_appear";</script>
          </head><body>
            <nav>Navigation Menu Noise Should Be Stripped</nav>
            <article>
              <h1>Clean Article Title</h1>
              <p>First clean paragraph explaining the dual-layer detail drill-down architecture.</p>
              <p>Second clean paragraph verifying zero scripts and zero ad banners remain.</p>
            </article>
            <footer>Footer Copyright Noise</footer>
          </body></html>
        `);
        return;
      }

      if (url.pathname === "/maps/photon") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [121.4737, 31.2304] },
                properties: {
                  name: "Blue Bottle Coffee",
                  osm_type: "N",
                  osm_id: 551234,
                  osm_value: "cafe",
                  city: "Shanghai",
                  street: "Chang'an Rd",
                },
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/maps/detail") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            {
              osm_id: 551234,
              osm_type: "node",
              name: "Blue Bottle Coffee",
              display_name: "Blue Bottle Coffee, Chang'an Rd, Jing'an, Shanghai, China",
              type: "cafe",
              lat: "31.2304",
              lon: "121.4737",
              address: { city: "Shanghai", suburb: "Jing'an" },
              extratags: {
                opening_hours: "Mo-Su 08:00-20:00",
                phone: "+86 21 5555 0100",
                website: "https://bluebottlecoffee.com",
              },
            },
          ]),
        );
        return;
      }

      if (url.pathname.startsWith("/maps/osrm/")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            routes: [
              {
                distance: 3420,
                duration: 615,
                geometry: {
                  type: "LineString",
                  // GeoJSON [lng, lat] coordinates
                  coordinates: [
                    [121.4737, 31.2304],
                    [121.481, 31.2355],
                    [121.4907, 31.2418],
                  ],
                },
                legs: [
                  {
                    steps: [
                      {
                        distance: 1400,
                        duration: 240,
                        name: "Nanjing East Rd",
                        maneuver: { type: "depart", modifier: "east" },
                      },
                      {
                        distance: 2020,
                        duration: 375,
                        name: "Zhongshan East 1st Rd",
                        maneuver: { type: "arrive" },
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/weather/geocode") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            results: [{ name: "Tokyo", latitude: 35.6762, longitude: 139.6503, country: "Japan" }],
          }),
        );
        return;
      }

      if (url.pathname === "/weather/forecast") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            current: {
              temperature_2m: 14.5,
              apparent_temperature: 13.0,
              relative_humidity_2m: 58,
              wind_speed_10m: 9.2,
              weather_code: 1,
            },
            daily: {
              time: ["2026-12-26", "2026-12-27"],
              temperature_2m_min: [8, 7],
              temperature_2m_max: [16, 15],
              weather_code: [1, 2],
              precipitation_probability_max: [10, 20],
            },
          }),
        );
        return;
      }

      if (url.pathname === "/product/sony-xm5") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`
          <!doctype html><html><head>
            <title>Sony WH-1000XM5 Wireless Headphones</title>
            <meta property="og:image" content="https://cdn.example.com/xm5.jpg" />
            <script type="application/ld+json">${JSON.stringify({
              "@context": "https://schema.org",
              "@type": "Product",
              name: "Sony WH-1000XM5",
              brand: { "@type": "Brand", name: "Sony" },
              sku: "WH1000XM5-B",
              description: "Industry-leading noise cancellation with 8 microphones.",
              image: ["https://cdn.example.com/xm5-main.jpg"],
              offers: {
                "@type": "Offer",
                price: "2199",
                priceCurrency: "CNY",
                availability: "https://schema.org/InStock",
              },
              aggregateRating: {
                "@type": "AggregateRating",
                ratingValue: 4.8,
                reviewCount: 3420,
              },
            })}</script>
          </head><body>
            <table>
              <tr><th>续航时间</th><td>30 小时 (ANC 开启)</td></tr>
              <tr><th>重量</th><td>250g</td></tr>
            </table>
            <h3>优点</h3><ul><li>降噪深度业界领先</li><li>佩戴轻盈舒适</li></ul>
            <h3>缺点</h3><ul><li>不可折叠收纳</li></ul>
          </body></html>
        `);
        return;
      }

      if (url.pathname === "/webhook/feishu") {
        webhookDeliveries.push({
          path: url.pathname,
          body: rawBody ? JSON.parse(rawBody) : null,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: 0, msg: "ok" }));
        return;
      }

      if (url.pathname === "/custom/api") {
        customAuthHeader = String(req.headers.authorization || "");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, query: url.searchParams.get("q"), items: [{ id: 1, label: "Live Custom Item" }] }));
        return;
      }

      if (url.pathname === "/search/repositories") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            items: [
              {
                full_name: "mirthfulLee/UnApp",
                description: "Intent-first malleable UI runtime",
                language: "TypeScript",
                stargazers_count: 1024,
                forks_count: 88,
                open_issues_count: 3,
                updated_at: "2026-12-25T12:00:00Z",
                html_url: "https://github.com/mirthfulLee/UnApp",
              },
            ],
          }),
        );
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found", path: url.pathname }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  env.UNAPP_PLUGIN_TEST_BASE_URL = baseUrl;

  try {
    const signal = new AbortController().signal;

    // 1. web-search: search + read_article
    const searchRes = (await invokeServicePlugin(
      { pluginId: "web-search", method: "search", args: { query: "UnApp" } },
      signal,
      env,
    )) as { items: Array<{ title: string; url: string }> };
    assert.ok(searchRes.items.length >= 1);
    assert.equal(searchRes.items[0].url, `${baseUrl}/article/clean-test`);

    const article = (await invokeServicePlugin(
      {
        pluginId: "web-search",
        method: "read_article",
        args: { url: `${baseUrl}/article/clean-test` },
      },
      signal,
      env,
    )) as { title: string; paragraphs: string[]; siteName?: string };
    assert.equal(article.title, "Clean Article Title");
    assert.equal(article.siteName, "TechJournal");
    assert.ok(article.paragraphs.length >= 2);
    assert.equal(article.paragraphs.join(" ").includes("__EVIL_SCRIPT__"), false);
    assert.equal(article.paragraphs.join(" ").includes("Navigation Menu Noise"), false);

    // 2. maps-routing: search_places + place_detail + plan_route (with [lat, lng] polyline)
    const placesRes = (await invokeServicePlugin(
      { pluginId: "maps-routing", method: "search_places", args: { query: "Blue Bottle" } },
      signal,
      env,
    )) as { items: Array<{ name: string; osmId?: string; lat: number; lng: number }> };
    assert.equal(placesRes.items[0].name, "Blue Bottle Coffee");
    assert.equal(placesRes.items[0].osmId, "551234");

    const placeDetail = (await invokeServicePlugin(
      {
        pluginId: "maps-routing",
        method: "place_detail",
        args: { osmId: "551234", osmType: "N" },
      },
      signal,
      env,
    )) as { openingHours?: string; phone?: string; navigationLinks: { amap: string } };
    assert.equal(placeDetail.openingHours, "Mo-Su 08:00-20:00");
    assert.equal(placeDetail.phone, "+86 21 5555 0100");
    assert.ok(placeDetail.navigationLinks.amap.startsWith("https://uri.amap.com/"));

    const routeRes = (await invokeServicePlugin(
      {
        pluginId: "maps-routing",
        method: "plan_route",
        args: {
          from: { lat: 31.2304, lng: 121.4737 },
          to: { lat: 31.2418, lng: 121.4907 },
          mode: "walking",
        },
      },
      signal,
      env,
    )) as {
      mode: string;
      distanceMeters: number;
      durationSeconds: number;
      geometry: [number, number][];
      steps: unknown[];
    };
    assert.equal(routeRes.mode, "walking");
    assert.equal(routeRes.distanceMeters, 3420);
    assert.equal(routeRes.durationSeconds, 615);
    assert.equal(routeRes.geometry.length, 3);
    // GeoJSON [lng, lat] MUST be converted to Leaflet [lat, lng]
    assert.deepEqual(routeRes.geometry[0], [31.2304, 121.4737]);
    assert.deepEqual(routeRes.geometry[2], [31.2418, 121.4907]);
    assert.equal(routeRes.steps.length, 2);

    // 3. weather: geocoding + forecast
    const weatherRes = (await invokeServicePlugin(
      { pluginId: "weather", method: "forecast", args: { city: "Tokyo" } },
      signal,
      env,
    )) as { city: string; current: { temperature: number }; daily: unknown[] };
    assert.equal(weatherRes.city, "Tokyo, Japan");
    assert.equal(weatherRes.current.temperature, 14.5);
    assert.equal(weatherRes.daily.length, 2);

    // 4. shopping-compare: search_products + product_detail JSON-LD extraction
    const shopSearch = (await invokeServicePlugin(
      { pluginId: "shopping-compare", method: "search_products", args: { query: "Sony XM5" } },
      signal,
      env,
    )) as { items: Array<{ title: string; price?: number; highlights: string[] }> };
    assert.ok(shopSearch.items.some((p) => p.price === 2199));

    const prodDetail = (await invokeServicePlugin(
      {
        pluginId: "shopping-compare",
        method: "product_detail",
        args: { url: `${baseUrl}/product/sony-xm5` },
      },
      signal,
      env,
    )) as {
      title: string;
      brand?: string;
      price?: number;
      currency?: string;
      rating?: number;
      specs: Record<string, string>;
      pros: string[];
      cons: string[];
    };
    assert.equal(prodDetail.title, "Sony WH-1000XM5");
    assert.equal(prodDetail.brand, "Sony");
    assert.equal(prodDetail.price, 2199);
    assert.equal(prodDetail.currency, "CNY");
    assert.equal(prodDetail.rating, 4.8);
    assert.equal(prodDetail.specs["重量"], "250g");
    assert.ok(prodDetail.pros.some((x) => x.includes("降噪")));
    assert.ok(prodDetail.cons.some((x) => x.includes("不可折叠")));

    // 5. Feishu Webhook strict two-phase write confirmation gate
    await updateServicePlugins(
      {
        toggle: { pluginId: "feishu", enabled: true },
        configure: {
          pluginId: "feishu",
          secrets: { webhookUrl: `${baseUrl}/webhook/feishu` },
        },
      },
      env,
    );

    // Direct invoke MUST fail with 403 confirmation_required
    await assert.rejects(
      () =>
        invokeServicePlugin(
          {
            pluginId: "feishu",
            method: "send_webhook",
            op: "invoke",
            args: { title: "Alert", text: "Unconfirmed message" },
          },
          signal,
          env,
        ),
      (err: unknown) =>
        err instanceof PluginDriverError &&
        err.code === "confirmation_required" &&
        err.status === 403,
    );
    assert.equal(webhookDeliveries.length, 0);

    // Phase 1: write_preview
    const preview = (await invokeServicePlugin(
      {
        pluginId: "feishu",
        method: "send_webhook",
        op: "write_preview",
        args: { title: "Daily Digest", text: "Hello Feishu!" },
      },
      signal,
      env,
    )) as { requiresConfirmation: boolean; confirmToken: string };
    assert.equal(preview.requiresConfirmation, true);
    assert.ok(preview.confirmToken.length > 10);
    assert.equal(webhookDeliveries.length, 0);

    // Phase 2: confirm -> sends once
    const confirmRes = (await invokeServicePlugin(
      {
        pluginId: "feishu",
        method: "send_webhook",
        op: "confirm",
        confirmToken: preview.confirmToken,
      },
      signal,
      env,
    )) as { sent: boolean };
    assert.equal(confirmRes.sent, true);
    assert.equal(webhookDeliveries.length, 1);

    // Replay of consumed token MUST fail with 409 confirmation_expired
    await assert.rejects(
      () =>
        invokeServicePlugin(
          {
            pluginId: "feishu",
            method: "send_webhook",
            op: "confirm",
            confirmToken: preview.confirmToken,
          },
          signal,
          env,
        ),
      (err: unknown) =>
        err instanceof PluginDriverError &&
        err.code === "confirmation_expired" &&
        err.status === 409,
    );

    // 6. GitHub plugin with useLocalGhCli reuse
    env.UNAPP_TEST_GH_TOKEN = "gho_test_memory_only_token_777";
    await updateServicePlugins(
      {
        toggle: { pluginId: "github", enabled: true },
        configure: { pluginId: "github", prefs: { useLocalGhCli: true } },
      },
      env,
    );
    const ghRes = (await invokeServicePlugin(
      { pluginId: "github", method: "search", args: { query: "unapp" } },
      signal,
      env,
    )) as { tokenSource: string; items: Array<{ fullName: string }> };
    assert.equal(ghRes.tokenSource, "gh-cli");
    assert.equal(ghRes.items[0].fullName, "mirthfulLee/UnApp");
    assert.equal(JSON.stringify(listServicePlugins(env)).includes("gho_test_memory_only_token_777"), false);

    // 7. Custom plugin add -> invoke -> remove
    const afterAdd = await updateServicePlugins(
      {
        addCustomPlugin: {
          name: "Internal Metrics API",
          category: "developer-custom",
          endpointUrl: `${baseUrl}/custom/api`,
          kind: "json",
          bearerToken: "custom_bearer_secret_999",
        },
      },
      env,
    );
    const customEntry = afterAdd.customPlugins.find((c) => c.name === "Internal Metrics API")!;
    assert.ok(customEntry);
    assert.equal(JSON.stringify(afterAdd).includes("custom_bearer_secret_999"), false);

    const customResult = (await invokeServicePlugin(
      { pluginId: customEntry.id, method: "search", args: { query: "latency" } },
      signal,
      env,
    )) as { data: { ok: boolean; query: string } };
    assert.equal(customResult.data.ok, true);
    assert.equal(customResult.data.query, "latency");
    assert.equal(customAuthHeader, "Bearer custom_bearer_secret_999");

    const afterRemove = await updateServicePlugins(
      { removeCustomPluginId: customEntry.id },
      env,
    );
    assert.equal(
      afterRemove.customPlugins.some((c) => c.id === customEntry.id),
      false,
    );

    // 8. SSRF protection blocks file://, metadata IP, loopback, RFC1918 & credentials
    const cleanEnv = { ...env, UNAPP_PLUGIN_TEST_BASE_URL: "" };
    const blockedUrls = [
      "file:///etc/passwd",
      "http://169.254.169.254/latest/meta-data/",
      "https://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:4217/api/status",
      "http://localhost:4217/api/status",
      "https://10.0.0.1/internal",
      "https://192.168.1.10/admin",
      "https://[::1]/secret",
      "https://user:pass@example.com/data",
    ];
    for (const bad of blockedUrls) {
      await assert.rejects(
        () => assertSafeExternalUrl(bad, { env: cleanEnv, skipDnsCheck: true }),
        (err: unknown) => err instanceof PluginDriverError && err.code === "ssrf_blocked",
        `Expected SSRF block for ${bad}`,
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup();
  }
});

test("Phase 4A: Pure node:tls IMAP client runs strictly read-only EXAMINE INBOX against mock TLS server and decodes UTF-8 Base64 subjects", async () => {
  const { dir, env, cleanup } = makeTempEnv("unapp-p4a-imap-", { enableVault: false });
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");

  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );

  const issuedCommands: string[] = [];
  const zhSubjectB64 = Buffer.from("项目周报与里程碑同步", "utf8").toString("base64");
  const headerPayload = [
    `Subject: =?UTF-8?B?${zhSubjectB64}?=`,
    "From: Lin Chen <lin@example.com>",
    "Date: Fri, 26 Dec 2026 09:30:00 +0800",
    "",
  ].join("\r\n");
  const bodyPayload = "Hello from read-only TLS IMAP!\r\nSecond line of message.";

  const imapServer = tls.createServer(
    {
      key: readFileSync(keyPath),
      cert: readFileSync(certPath),
    },
    (socket) => {
      socket.setEncoding("utf8");
      socket.write("* OK Mock Read-Only IMAP Server Ready\r\n");
      let buf = "";
      socket.on("data", (chunk: string) => {
        buf += chunk;
        for (let idx = buf.indexOf("\r\n"); idx !== -1; idx = buf.indexOf("\r\n")) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const m = line.match(/^(\S+)\s+(.+)$/);
          if (!m) continue;
          const [, tag, cmd] = m;
          issuedCommands.push(cmd);
          if (/^LOGIN\b/i.test(cmd)) {
            socket.write(`${tag} OK LOGIN completed\r\n`);
          } else if (/^EXAMINE\s+INBOX$/i.test(cmd)) {
            socket.write("* 2 EXISTS\r\n* FLAGS (\\Seen)\r\n");
            socket.write(`${tag} OK [READ-ONLY] EXAMINE completed\r\n`);
          } else if (/^FETCH\b/i.test(cmd)) {
            const bytes = Buffer.byteLength(headerPayload, "utf8");
            socket.write(
              `* 2 FETCH (UID 502 BODY[HEADER.FIELDS (SUBJECT FROM DATE)] {${bytes}}\r\n${headerPayload})\r\n`,
            );
            socket.write(`${tag} OK FETCH completed\r\n`);
          } else if (/^UID\s+FETCH\b/i.test(cmd)) {
            const hBytes = Buffer.byteLength(headerPayload, "utf8");
            const bBytes = Buffer.byteLength(bodyPayload, "utf8");
            socket.write(
              `* 2 FETCH (UID 502 BODY[HEADER.FIELDS (SUBJECT FROM TO DATE CONTENT-TRANSFER-ENCODING)] {${hBytes}}\r\n${headerPayload} BODY[TEXT] {${bBytes}}\r\n${bodyPayload})\r\n`,
            );
            socket.write(`${tag} OK UID FETCH completed\r\n`);
          } else if (/^LOGOUT$/i.test(cmd)) {
            socket.write("* BYE Logging out\r\n");
            socket.write(`${tag} OK LOGOUT completed\r\n`);
            socket.end();
          } else {
            socket.write(`${tag} BAD Unexpected command\r\n`);
          }
        }
      });
    },
  );

  await new Promise<void>((resolve) => imapServer.listen(0, "127.0.0.1", resolve));
  const addr = imapServer.address() as { port: number };
  env.UNAPP_IMAP_TEST_HOST = "127.0.0.1";
  env.UNAPP_IMAP_ALLOW_INSECURE_TEST_TLS = "1";

  try {
    await updateServicePlugins(
      {
        toggle: { pluginId: "imap-mail", enabled: true },
        configure: {
          pluginId: "imap-mail",
          prefs: {
            imapPreset: "custom",
            imapHost: "127.0.0.1",
            imapPort: addr.port,
            imapUser: "tester@example.com",
          },
          secrets: { password: "mock_imap_password" },
        },
      },
      env,
    );

    const signal = new AbortController().signal;

    const connRes = (await invokeServicePlugin(
      { pluginId: "imap-mail", method: "test_connection" },
      signal,
      env,
    )) as { ok: boolean; readOnly: boolean; exists: number };
    assert.equal(connRes.ok, true);
    assert.equal(connRes.readOnly, true);
    assert.equal(connRes.exists, 2);

    const listRes = (await invokeServicePlugin(
      { pluginId: "imap-mail", method: "list_messages", args: { limit: 5 } },
      signal,
      env,
    )) as { readOnly: boolean; items: Array<{ uid: number; subject: string; from: string }> };
    assert.equal(listRes.readOnly, true);
    assert.equal(listRes.items.length, 1);
    assert.equal(listRes.items[0].uid, 502);
    assert.equal(listRes.items[0].subject, "项目周报与里程碑同步");
    assert.ok(listRes.items[0].from.includes("Lin Chen"));

    const readRes = (await invokeServicePlugin(
      { pluginId: "imap-mail", method: "read_message", args: { uid: 502 } },
      signal,
      env,
    )) as { subject: string; bodyText: string; truncated: boolean };
    assert.equal(readRes.subject, "项目周报与里程碑同步");
    assert.ok(readRes.bodyText.includes("Hello from read-only TLS IMAP!"));
    assert.equal(readRes.truncated, false);

    // Strictly verify read-only protocol compliance
    assert.ok(issuedCommands.some((c) => /^EXAMINE INBOX$/i.test(c)));
    assert.equal(
      issuedCommands.some((c) => /^(SELECT|STORE|EXPUNGE|DELETE|APPEND|COPY|MOVE)\b/i.test(c)),
      false,
      `Found forbidden mutating IMAP command in: ${issuedCommands.join(", ")}`,
    );

    // Verify RFC 2047 decoder directly
    assert.equal(decodeMimeHeader(`=?UTF-8?B?${zhSubjectB64}?=`), "项目周报与里程碑同步");
  } finally {
    await new Promise<void>((resolve) => imapServer.close(() => resolve()));
    cleanup();
  }
});

test("Phase 4A (R13): Authorized local dirs migrate losslessly, enforce security boundaries, and construct strict read-only params for Codex, Claude & ACP", async () => {
  const { dir, env, cleanup } = makeTempEnv("unapp-p4a-r13-", { enableVault: false });
  const allowedDir = join(dir, "my-notes");
  const subDir = join(allowedDir, "sub");
  const outsideDir = join(dir, "other-folder");
  mkdirSync(subDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(allowedDir, "readme.md"), "# Notes\n", "utf8");

  try {
    // Legacy migration: localFilesRoot -> allowedLocalDirs[0]
    const migrated = migrateRuntimeConfig({ localFilesRoot: allowedDir });
    assert.deepEqual(migrated.allowedLocalDirs, [allowedDir]);

    // Persist allowedLocalDirs
    updateRuntimeSettings({ allowedLocalDirs: [allowedDir] }, env);
    const effectiveDirs = effectiveAllowedLocalDirs(env);
    assert.equal(effectiveDirs.length, 1);

    // Authorized dir and nested subdir succeed
    const resolvedRoot = resolveAuthorizedLocalDir(allowedDir, env);
    const resolvedSub = resolveAuthorizedLocalDir(subDir, env);
    assert.ok(resolvedRoot);
    assert.ok(resolvedSub && resolvedSub.startsWith(resolvedRoot));

    // Unlisted directory is rejected fail-closed!
    assert.throws(
      () => resolveAuthorizedLocalDir(outsideDir, env),
      (err: unknown) => err instanceof RuntimeConfigError && err.code === "invalid_root",
    );

    // Sensitive & system dirs are blocked
    for (const badPath of ["/", "~", "/etc", join(dir, ".ssh"), join(dir, ".aws"), join(dir, ".config")]) {
      if (badPath.startsWith(dir)) mkdirSync(badPath, { recursive: true });
      assert.throws(
        () => validateLocalFilesRoot(badPath),
        (err: unknown) => err instanceof RuntimeConfigError && err.code === "invalid_root",
        `Expected block on ${badPath}`,
      );
    }

    // 1. Codex App Server read-only params
    const codexThread = buildCodexThreadStartParams({ cwd: resolvedRoot, model: "gpt-5.4" });
    assert.equal(codexThread.cwd, resolvedRoot);
    assert.equal(codexThread.sandbox, "read-only");
    assert.equal(codexThread.approvalPolicy, "never");

    const codexTurn = buildCodexTurnStartParams({
      threadId: "thr-1",
      cwd: resolvedRoot,
      promptText: "Summarize notes",
      effort: "medium",
    });
    assert.equal(codexTurn.cwd, resolvedRoot);
    assert.equal(codexTurn.approvalPolicy, "never");
    assert.deepEqual(codexTurn.sandboxPolicy, { type: "readOnly", networkAccess: false });

    // 2. Claude CLI: without authorizedDir -> --tools ""; with authorizedDir -> Read,Glob,Grep + --add-dir ONLY
    const claudeLocked = buildClaudeCliArgs({ prompt: "hi", schemaJson: "{}" });
    assert.equal(claudeLocked[claudeLocked.indexOf("--tools") + 1], "");
    assert.equal(claudeLocked.includes("--add-dir"), false);

    const claudeReadOnly = buildClaudeCliArgs({
      prompt: "inspect notes",
      schemaJson: "{}",
      authorizedDir: resolvedRoot,
    });
    assert.equal(claudeReadOnly[claudeReadOnly.indexOf("--tools") + 1], CLAUDE_READONLY_TOOLS);
    assert.equal(claudeReadOnly[claudeReadOnly.indexOf("--add-dir") + 1], resolvedRoot);
    const toolsArg = claudeReadOnly[claudeReadOnly.indexOf("--tools") + 1];
    for (const forbidden of ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"]) {
      assert.equal(toolsArg.includes(forbidden), false, `Forbidden tool ${forbidden} must never appear`);
    }

    // 3. ACP session params & client capabilities stay strictly read-only fail-closed
    const acpParams = buildAcpSessionNewParams(resolvedRoot);
    assert.equal(acpParams.cwd, resolvedRoot);
    assert.deepEqual(acpParams.mcpServers, []);
    assert.equal(READONLY_ACP_CLIENT_CAPABILITIES.fs?.writeTextFile, false);
    assert.equal(READONLY_ACP_CLIENT_CAPABILITIES.terminal, false);

    // 4. resolveReadOnlyWorkspaceCwd NEVER deletes user's authorized directory on cleanup
    const mounted = await resolveReadOnlyWorkspaceCwd(resolvedRoot, "unapp-test-");
    assert.equal(mounted.isAuthorizedDir, true);
    assert.equal(mounted.cwd, resolvedRoot);
    await mounted.cleanup();
    assert.ok(existsSync(join(allowedDir, "readme.md")), "Authorized dir files must remain untouched");
  } finally {
    cleanup();
  }
});

test("Phase 4A (R22): Prompt optimizer cuts >= 55% bytes/tokens with 15+ enabled plugins, keeps Prefix Cache 100% byte-identical, and enforces Dataset/Surface bounds", async () => {
  const { env, cleanup } = makeTempEnv("unapp-p4a-r22-", { enableVault: false });
  try {
    // Enable 18 plugins across all 7 categories
    const eighteenIds = BUILTIN_SERVICE_PLUGINS.slice(0, 18).map((p) => p.id);
    const updated = await updateServicePlugins({ enabledPluginIds: eighteenIds }, env);
    const enabledPlugins = updated.plugins.filter((p) => p.enabled);
    assert.equal(enabledPlugins.length, 18);

    // Rich 30-row dataset (including sensitive keys that must be stripped)
    const bigRows = Array.from({ length: 30 }, (_, i) => ({
      id: `item-${i + 1}`,
      title: `Wireless Noise Cancelling Headphone Model ${i + 1} with Long Marketing Description Repeating Specs`,
      brand: i % 2 === 0 ? "Sony" : "Bose",
      price: 1299 + i * 50,
      rating: 4.5,
      summary: "Detailed review text ".repeat(12),
      apiKey: "should_be_stripped_secret",
    }));

    const digest = projectDatasetDigest({
      datasetId: "ds:shopping-results",
      source: "shopping-compare",
      rows: bigRows,
    });
    assert.equal(digest.totalRows, 30);
    assert.ok(digest.samples.length <= 2);
    assert.equal(digest.fields.includes("apiKey"), false);
    assert.ok(
      JSON.stringify(digest).length <= MAX_DATASET_DIGEST_CHARS,
      `Dataset digest exceeded ${MAX_DATASET_DIGEST_CHARS} chars`,
    );

    const richSurface = {
      taskKind: "mini" as const,
      archetypeId: "explore" as const,
      title: "Headphones Comparison",
      activeView: { viewId: "main", overlayKind: "drawer" as const, overlayViewId: "detail" },
      selected: { id: "row-1", title: "Sony WH-1000XM5", fieldNames: ["name", "price", "score"] },
      filters: { category: "ANC", status: "In Stock" },
      layout: "cards" as const,
      density: "compact" as const,
      recentTurns: [
        { user: "Show ANC headphones", answer: "Created explore view with 12 models." },
        { user: "Sort by price", answer: "Sorted ascending by price." },
        { user: "Add battery spec", answer: "Added battery column." },
        { user: "Highlight top 3", answer: "Highlighted top rated models." },
      ],
    };

    const outline = summarizeSurfaceOutline(richSurface);
    assert.ok(outline);
    assert.ok(outline.nodes.length >= 1);
    assert.ok(outline.nodes[0].nodeId);
    assert.ok(outline.nodes[0].kind);
    assert.ok(
      JSON.stringify(outline).length <= MAX_SURFACE_OUTLINE_CHARS,
      `Surface outline exceeded ${MAX_SURFACE_OUTLINE_CHARS} chars`,
    );

    // Intent router selects only top 1-3 relevant plugins out of 18 enabled
    const selectedShop = selectRelevantPluginsForIntent(
      "帮我比价 2000 元以内的降噪耳机，看京东淘宝参数",
      enabledPlugins,
    );
    assert.ok(selectedShop.length >= 1 && selectedShop.length <= 3);
    assert.ok(selectedShop.some((p) => p.id === "shopping-compare" || p.id === "cn-shopping"));

    // Disabled plugin is NEVER projected
    const disabledCheck = selectRelevantPluginsForIntent(
      "查一下 GitHub repo issues",
      enabledPlugins, // github is plugin #26, not in first 18!
    );
    assert.equal(disabledCheck.some((p) => p.id === "github"), false);

    // Classic archetype hint detection
    const hint = detectClassicArchetypeHint("帮我建一个读书进度打卡追踪");
    assert.equal(hint.matched, true);
    if (hint.matched) assert.equal(hint.archetypeId, "progress");

    const cmd1 = makeSampleCommand({
      text: "帮我比价 2000 元以内的降噪耳机并按评分排序",
      today: "2026-12-26",
      surfaceContext: richSurface,
    });
    const cmd2 = makeSampleCommand({
      text: "帮我查一下从上海静安寺到外滩的步行路线和今天天气",
      today: "2026-12-27",
      lang: "en",
    });

    const opt1 = buildPrefixStablePrompt({
      mode: "stream",
      data: cmd1,
      enabledPlugins,
      datasets: [{ datasetId: "ds:shopping-results", source: "shopping-compare", rows: bigRows }],
    });
    const opt2 = buildPrefixStablePrompt({
      mode: "stream",
      data: cmd2,
      enabledPlugins,
    });

    // Prefix Cache Invariance: 100% byte-identical static prefix across distinct turns!
    assert.equal(opt1.staticPrefix, STATIC_STREAM_PREFIX);
    assert.equal(
      Buffer.compare(Buffer.from(opt1.staticPrefix, "utf8"), Buffer.from(opt2.staticPrefix, "utf8")),
      0,
      "Static prefix MUST be 100% byte-identical for Prefix Cache hits",
    );
    // Dynamic timestamps/user text MUST NOT leak into staticPrefix
    assert.equal(opt1.staticPrefix.includes("2026-12-26"), false);
    assert.equal(opt1.staticPrefix.includes("降噪耳机"), false);

    // Quantitative benchmark vs naive full-injection baseline (with datasets): MUST save >= 55%!
    const baseline = buildUnoptimizedFullInjectionBaseline({
      staticPrefix: STATIC_STREAM_PREFIX,
      data: cmd1,
      enabledPlugins,
      datasets: [{ datasetId: "ds:shopping-results", source: "shopping-compare", rows: bigRows }],
    });
    const byteSaving = 1 - opt1.bytes / baseline.bytes;
    const tokenSaving = 1 - opt1.estimatedTokens / baseline.estimatedTokens;
    assert.ok(
      byteSaving >= 0.55,
      `Expected >= 55% byte reduction, got ${(byteSaving * 100).toFixed(1)}% (opt=${opt1.bytes}B vs base=${baseline.bytes}B)`,
    );
    assert.ok(
      tokenSaving >= 0.55,
      `Expected >= 55% token reduction, got ${(tokenSaving * 100).toFixed(1)}% (opt=${opt1.estimatedTokens} vs base=${baseline.estimatedTokens})`,
    );

    // Plugins-only benchmark (no dataset rows, 18 enabled plugins): MUST ALSO save >= 55%!
    const baselineNoDs = buildUnoptimizedFullInjectionBaseline({
      staticPrefix: STATIC_STREAM_PREFIX,
      data: cmd2,
      enabledPlugins,
    });
    const noDsTokenSaving = 1 - opt2.estimatedTokens / baselineNoDs.estimatedTokens;
    assert.ok(
      noDsTokenSaving >= 0.55,
      `Expected >= 55% plugins-only token reduction, got ${(noDsTokenSaving * 100).toFixed(1)}%`,
    );
  } finally {
    cleanup();
  }
});

test("Phase 4A: /api/plugins HTTP route policy enforces same-origin & X-Personal-Agent guards", () => {
  assert.equal(isPluginsUrl("/api/plugins"), true);
  assert.equal(isPluginsUrl("/api/plugins/update"), true);
  assert.equal(isPluginsUrl("/api/plugins/invoke"), true);
  assert.equal(isPluginsUrl("/api/plugins/unknown"), false);

  assert.equal(
    allowedPlugins({
      url: "/api/plugins",
      method: "GET",
      headers: {
        host: "127.0.0.1:4217",
        "sec-fetch-site": "same-origin",
        "x-personal-agent": "1",
      },
    }),
    true,
  );
  assert.equal(
    allowedPlugins({
      url: "/api/plugins",
      method: "GET",
      headers: {
        host: "127.0.0.1:4217",
        "sec-fetch-site": "cross-site",
        "x-personal-agent": "1",
      },
    }),
    false,
  );
  assert.equal(
    allowedPlugins({
      url: "/api/plugins/invoke",
      method: "POST",
      headers: {
        host: "127.0.0.1:4217",
        origin: "http://127.0.0.1:4217",
        "sec-fetch-site": "same-origin",
        "x-personal-agent": "1",
        "content-type": "application/json",
        "content-length": "64",
      },
    }),
    true,
  );
});
