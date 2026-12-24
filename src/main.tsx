import "./csp";
import { createRoot } from "react-dom/client";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AgentProvider } from "./runtime/agentContext";
import { LocalAgent, boot } from "./agent";
import { App } from "./App";
import "./app.css";
import "./controls.css";
import "./workspace.css";

const agents = { personal: new LocalAgent(boot()) };
createRoot(document.getElementById("root")!).render(
  <AgentProvider agentId="personal" agents={agents}>
    <Tooltip.Provider delayDuration={400}>
      <App />
    </Tooltip.Provider>
  </AgentProvider>,
);
