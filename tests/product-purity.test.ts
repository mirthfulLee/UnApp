import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activeAgentId,
  activeProviderId,
  allProviderStatuses,
  isTestDemoEnabled,
  probeUnifiedAgentCatalog,
  resolveAgentProvider,
  resolveFallbackRealProvider,
  resolveProvider,
} from "../bridge/providers/index.ts";
import {
  RuntimeConfigError,
  updateRuntimeSettings,
} from "../bridge/runtimeConfig.ts";
import { statuses } from "../src/protocol.ts";

function makeIsolatedEnv(extra: NodeJS.ProcessEnv = {}): {
  dir: string;
  cfgPath: string;
  env: NodeJS.ProcessEnv;
} {
  const dir = mkdtempSync(join(tmpdir(), "unapp-purity-test-"));
  const cfgPath = join(dir, "runtime.json");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UNAPP_RUNTIME_CONFIG: cfgPath,
    UNAPP_VAULT_DISABLE: "1",
    ...extra,
  };
  delete env.UNAPP_ENABLE_TEST_DEMO;
  delete env.UNAPP_AGENT;
  delete env.UNAPP_PROVIDER;
  if (extra.UNAPP_ENABLE_TEST_DEMO !== undefined) {
    env.UNAPP_ENABLE_TEST_DEMO = extra.UNAPP_ENABLE_TEST_DEMO;
  }
  if (extra.UNAPP_AGENT !== undefined) env.UNAPP_AGENT = extra.UNAPP_AGENT;
  if (extra.UNAPP_PROVIDER !== undefined) env.UNAPP_PROVIDER = extra.UNAPP_PROVIDER;
  return { dir, cfgPath, env };
}

test("Product mode (without UNAPP_ENABLE_TEST_DEMO=1) hides demo-stream from /api/status catalog and providers", async () => {
  const { dir, env } = makeIsolatedEnv();
  try {
    assert.equal(isTestDemoEnabled(env), false);

    const catalog = await probeUnifiedAgentCatalog(AbortSignal.timeout(10000), {
      env,
    });
    assert.equal(catalog.length, 18);
    assert.equal(
      catalog.some((a) => a.id === "demo-stream" || a.category === "demo"),
      false,
      "Product catalog must not expose demo-stream or category=demo",
    );

    const status = await allProviderStatuses(AbortSignal.timeout(10000), env);
    assert.equal(status.agents.length, 18);
    assert.equal(
      status.agents.some((a) => a.id === "demo-stream" || a.category === "demo"),
      false,
    );
    assert.equal("demo-stream" in status.providers, false);
    assert.notEqual(status.activeAgentId, "demo-stream");
    assert.notEqual(status.provider.id, "demo-stream");
    assert.equal(statuses.safeParse(status).success, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Product mode migrates legacy demo-stream config to real backend and never serves synthetic demo responses", async () => {
  const { dir, cfgPath, env } = makeIsolatedEnv();
  try {
    writeFileSync(
      cfgPath,
      JSON.stringify({
        activeAgentId: "demo-stream",
        activeProvider: "demo-stream",
      }),
      { mode: 0o600 },
    );

    assert.notEqual(activeAgentId(env), "demo-stream");
    assert.notEqual(activeProviderId(env), "demo-stream");
    assert.notEqual(resolveProvider("demo-stream", env).id, "demo-stream");
    assert.notEqual(resolveAgentProvider("demo-stream", env).id, "demo-stream");

    const status = await allProviderStatuses(AbortSignal.timeout(10000), env);
    assert.notEqual(status.activeAgentId, "demo-stream");
    assert.notEqual(status.provider.id, "demo-stream");
    const firstAvailableReal = status.agents.find(
      (a) => a.category !== "demo" && a.available,
    );
    if (firstAvailableReal) {
      assert.equal(status.activeAgentId, firstAvailableReal.id);
    }

    // Reject saving demo-stream in product mode
    assert.throws(
      () => updateRuntimeSettings({ activeAgentId: "demo-stream" }, env),
      (err: unknown) => err instanceof RuntimeConfigError,
    );
    assert.throws(
      () => updateRuntimeSettings({ activeProvider: "demo-stream" }, env),
      (err: unknown) => err instanceof RuntimeConfigError,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Product mode returns clear guidance when legacy demo-stream config has zero ready real backends", async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), "unapp-empty-prod-"));
  const cfgPath = join(emptyDir, "runtime.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      activeAgentId: "demo-stream",
      activeProvider: "demo-stream",
    }),
    { mode: 0o600 },
  );
  const env: NodeJS.ProcessEnv = {
    PATH: emptyDir,
    HOME: emptyDir,
    UNAPP_RUNTIME_CONFIG: cfgPath,
    UNAPP_VAULT_DISABLE: "1",
  };
  try {
    const baseline = await probeUnifiedAgentCatalog(AbortSignal.timeout(10000), {
      env,
    });
    const noneReady = () =>
      Promise.resolve(
        baseline.map((a) => ({
          ...a,
          available: false,
          detectedTransport: null,
          detail: `${a.name} not installed`,
        })),
      );

    const status = await allProviderStatuses(AbortSignal.timeout(10000), env, {
      probeAgents: noneReady,
    });
    assert.equal(status.agents.length, 18);
    assert.equal(status.activeAgentId, "codex");
    assert.equal(status.codex.available, false);
    assert.match(status.codex.detail, /Runtime Settings|CLI|endpoint|未检测到已就绪/i);
    assert.equal(status.provider.available, false);
    assert.match(status.provider.detail, /Runtime Settings|CLI|endpoint|未检测到已就绪/i);

    await assert.rejects(
      () =>
        resolveFallbackRealProvider(AbortSignal.timeout(10000), env, {
          probeAgents: noneReady,
        }),
      /Runtime Settings|CLI|endpoint|未检测到已就绪/i,
    );
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("Test demo mode (UNAPP_ENABLE_TEST_DEMO=1) restores demo-stream for internal automated tests", async () => {
  const { dir, env } = makeIsolatedEnv({ UNAPP_ENABLE_TEST_DEMO: "1" });
  try {
    assert.equal(isTestDemoEnabled(env), true);
    const status = await allProviderStatuses(AbortSignal.timeout(10000), env);
    assert.equal(status.agents.length, 19);
    assert.ok(status.agents.some((a) => a.id === "demo-stream"));
    assert.ok(status.providers["demo-stream"]?.available);
    assert.equal(resolveProvider("demo-stream", env).id, "demo-stream");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
