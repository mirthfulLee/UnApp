import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testPort = Number(process.env.UNAPP_TEST_PORT?.trim() || "4299");
if (!Number.isInteger(testPort) || testPort < 1024 || testPort > 65535) {
  throw new Error(`Invalid UNAPP_TEST_PORT: ${process.env.UNAPP_TEST_PORT}`);
}
if (testPort === 4217 && process.env.UNAPP_ALLOW_PROD_PORT_TEST !== "1") {
  throw new Error(
    "Refusing to run Playwright against production port 4217. Set UNAPP_TEST_PORT (e.g. 4299) to protect ~/.config/unapp and the live service.",
  );
}

const baseURL = `http://127.0.0.1:${testPort}`;
const isolatedDir =
  process.env.UNAPP_TEST_TMP_DIR?.trim() ||
  mkdtempSync(join(tmpdir(), `unapp-pw-${testPort}-`));

const enableTestDemo =
  process.env.UNAPP_ENABLE_TEST_DEMO === undefined
    ? "1"
    : process.env.UNAPP_ENABLE_TEST_DEMO;

const skipWebServer = process.env.UNAPP_PW_NO_WEBSERVER === "1";

export default defineConfig({
  testDir: "./tests",
  testMatch: /\.spec\.ts$/,
  timeout: 45_000,
  retries: 0,
  workers: 1,
  use: {
    baseURL,
    viewport: { width: 1440, height: 920 },
  },
  ...(skipWebServer
    ? {}
    : {
        webServer: {
          command: `npx vite preview --host 127.0.0.1 --port ${testPort} --strictPort`,
          url: baseURL,
          reuseExistingServer: false,
          timeout: 30_000,
          env: {
            ...process.env,
            UNAPP_PORT: String(testPort),
            UNAPP_WORKSPACE_DB:
              process.env.UNAPP_WORKSPACE_DB ||
              join(isolatedDir, "workspace.sqlite"),
            UNAPP_RUNTIME_CONFIG:
              process.env.UNAPP_RUNTIME_CONFIG ||
              join(isolatedDir, "runtime.json"),
            UNAPP_VAULT_DISABLE: "1",
            UNAPP_ENABLE_TEST_DEMO: enableTestDemo,
          },
        },
      }),
});
