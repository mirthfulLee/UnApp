import { scoped } from "./identity.ts";
import { uid } from "./model.ts";
import { post } from "./protocol.ts";
import {
  tools,
  type ControlledWritePreview,
  type ControlledWriteTool,
  type Output,
  type ReadTool,
  type Service,
  type Status,
} from "./services/contracts.ts";

const identity = scoped("unapp.mcp.browser.1");

export async function mcpRpc<T>(action: object): Promise<T> {
  let workspace = localStorage.getItem(identity);
  if (!workspace) {
    workspace = uid();
    localStorage.setItem(identity, workspace);
  }
  const reply = (await post(
    "mcp",
    { workspace, action },
    AbortSignal.timeout(26000),
  )) as {
    problem?: string;
    value: T;
  };
  if (reply.problem) throw Error(reply.problem);
  return reply.value;
}

export async function callMcpTool<T extends ReadTool>(
  tool: T,
  args: object,
): Promise<Output<T> & { html?: string }> {
  const response = await mcpRpc<Output<T> & { html?: string }>({
    op: "call",
    tool,
    args,
  });
  tools[tool].output.parse(
    tool === "table" ? { rows: (response as Output<"table">).rows } : response,
  );
  return response;
}

export async function previewMcpWrite(
  tool: ControlledWriteTool,
  args: Record<string, unknown>,
): Promise<ControlledWritePreview> {
  return mcpRpc<ControlledWritePreview>({
    op: "write_preview",
    tool,
    args,
  });
}

export async function confirmMcpWrite<T extends ControlledWriteTool>(
  tool: T,
  token: string,
): Promise<Output<T>> {
  const response = await mcpRpc<Output<T>>({
    op: "confirm",
    token,
  });
  return tools[tool].output.parse(response) as Output<T>;
}

export async function cancelMcpWrite(token: string): Promise<void> {
  await mcpRpc<boolean>({ op: "cancel", token }).catch(() => {});
}

export async function ensureMcpReadGrant(id: Service): Promise<Status[]> {
  let list = await mcpRpc<Status[]>({ op: "status" });
  let link = list.find((item) => item.id === id);
  if (!link?.connected) {
    list = await mcpRpc<Status[]>({ op: "connect", id });
    link = list.find((item) => item.id === id);
  }
  if (!link || link.grant === "none") {
    list = await mcpRpc<Status[]>({ op: "grant", id, scope: "read" });
  }
  return list;
}

export async function revokeMcpService(id: Service): Promise<Status[]> {
  const list = await mcpRpc<Status[]>({ op: "status" });
  const link = list.find((item) => item.id === id);
  if (!link?.connected) return list;
  return mcpRpc<Status[]>({ op: "revoke", id });
}
