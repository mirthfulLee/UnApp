import "./csp";
import { createRoot } from "react-dom/client";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AgentProvider } from "./runtime/agentContext";
import { LocalAgent, boot } from "./agent";
import { App } from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import "./app.css";
import "./controls.css";
import "./workspace.css";

const CHUNK_RELOAD_KEY = "unapp.chunk_reload_at";
const CHUNK_RELOAD_WINDOW_MS = 15_000;

if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    try {
      const lastRaw = sessionStorage.getItem(CHUNK_RELOAD_KEY);
      const last = lastRaw ? Number(lastRaw) : 0;
      const now = Date.now();
      if (!Number.isFinite(last) || now - last > CHUNK_RELOAD_WINDOW_MS) {
        event.preventDefault();
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
        window.location.reload();
      }
    } catch {
      /* ignore storage errors */
    }
  });
}

const agents = { personal: new LocalAgent(boot()) };
createRoot(document.getElementById("root")!).render(
  <ErrorBoundary scope="root">
    <AgentProvider agentId="personal" agents={agents}>
      <Tooltip.Provider delayDuration={400}>
        <App />
      </Tooltip.Provider>
    </AgentProvider>
  </ErrorBoundary>,
);
