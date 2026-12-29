import { invokeZeroTokenPlugin } from "../pluginClient.ts";
import {
  captureComputerUseWindow,
  fetchComputerUseWindows,
  inspectComputerUseWindow,
} from "../computerUseClient.ts";
import {
  submitTaskMutation,
  type PendingApprovalProposalDto,
} from "../taskRunnerClient.ts";

export type OpenUIToolFn = (args: Record<string, unknown>) => Promise<unknown>;

export interface UnAppToolProviderOptions {
  taskId?: string;
  onMutationProposal?: (proposal: PendingApprovalProposalDto) => void;
  onMutationExecuted?: (toolName: string, result: Record<string, unknown>) => void;
}

const MUTATION_TOOL_NAMES = [
  "local_files.save_file",
  "local_files.create_draft",
  "local_files.append_file",
  "local_files.organize_rename",
  "github.comment_issue",
  "github.create_issue",
  "clipboard_or_export",
  "webhook_post",
  "computer_use.click_element",
  "computer_use.set_value",
  "computer_use.scroll",
  "computer_use.press_key",
  "computer_use.hotkey",
  "computer_use.type_text",
  "computer_use.click_xy",
  "computer_use.submit",
] as const;

/**
 * Builds the policy-aware `toolProvider` passed to OpenUI `<Renderer>`:
 * - Safe read-only `Query(...)` tools (`weather`, `web_search`, `github`, `local_files`) execute directly with 0 LLM tokens.
 * - Action `Mutation(toolName, args)` tools route through `/api/tasks/mutations`:
 *   Tier 1 allowed actions run immediately; Tier 2 gated actions return a pending proposal
 *   which renders an inline `ActionConfirmCard` for explicit human approval.
 */
export function createUnAppToolProvider(
  opts: UnAppToolProviderOptions = {},
): Record<string, OpenUIToolFn> {
  const provider: Record<string, OpenUIToolFn> = {
    async weather(args) {
      const location = String(args.location ?? args.city ?? "").trim();
      if (!location) return { location: "", summary: "", days: [] };
      const days =
        typeof args.days === "number" && Number.isFinite(args.days)
          ? Math.max(1, Math.min(7, Math.round(args.days)))
          : 3;
      const res = await invokeZeroTokenPlugin<Record<string, unknown>>(
        "weather",
        "forecast",
        { location, days },
      );
      if (!res.ok) throw new Error(res.error || "Weather unavailable");
      return res.data;
    },

    async web_search(args) {
      const query = String(args.query ?? args.q ?? "").trim();
      if (!query) return { query: "", items: [] };
      const limit =
        typeof args.limit === "number" && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(12, Math.round(args.limit)))
          : 6;
      const res = await invokeZeroTokenPlugin<Record<string, unknown>>(
        "web-search",
        "search",
        { query, limit },
      );
      if (!res.ok) throw new Error(res.error || "Web search unavailable");
      return res.data;
    },

    async github(args) {
      const query = String(args.query ?? args.q ?? "").trim();
      const repo = String(args.repo ?? "").trim();
      const kind = String(args.kind ?? "repos").trim();
      const method =
        kind === "issues"
          ? "list_issues"
          : kind === "prs"
            ? "list_prs"
            : "search_repos";
      const res = await invokeZeroTokenPlugin<Record<string, unknown>>(
        "github",
        method,
        {
          ...(query ? { query } : {}),
          ...(repo ? { repo } : {}),
        },
      );
      if (!res.ok) throw new Error(res.error || "GitHub lookup unavailable");
      return res.data;
    },

    async local_files(args) {
      const query = String(args.query ?? "").trim();
      const path = String(args.path ?? "").trim();
      const res = await invokeZeroTokenPlugin<Record<string, unknown>>(
        "local-files",
        "list_files",
        {
          ...(query ? { query } : {}),
          ...(path ? { path } : {}),
        },
      );
      if (!res.ok) throw new Error(res.error || "Local files lookup unavailable");
      return res.data;
    },

    async computer_use(args) {
      const op = String(args.op ?? args.mode ?? "windows").trim().toLowerCase();
      if (op === "inspect" || op === "inspect_window") {
        return await inspectComputerUseWindow({
          ...args,
          ...(opts.taskId ? { taskId: opts.taskId } : {}),
        });
      }
      if (op === "screenshot" || op === "capture" || op === "capture_window") {
        return await captureComputerUseWindow({
          ...args,
          ...(opts.taskId ? { taskId: opts.taskId } : {}),
        });
      }
      const windows = await fetchComputerUseWindows(
        typeof args.app === "string" ? args.app : undefined,
      );
      return { windows };
    },
  };

  for (const toolName of MUTATION_TOOL_NAMES) {
    provider[toolName] = async (args) => {
      const res = await submitTaskMutation({
        taskId: opts.taskId || "default",
        toolName,
        args: args ?? {},
      });
      if (res.status === "executed") {
        opts.onMutationExecuted?.(toolName, res.result);
        return res.result;
      }
      opts.onMutationProposal?.(res.proposal);
      return {
        status: "requires_approval",
        proposalId: res.proposal.proposalId,
        title: res.proposal.title,
      };
    };
  }

  return provider;
}
