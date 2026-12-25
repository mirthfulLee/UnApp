import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Settings } from "lucide-react";
import { agentDisplayName } from "./agentCatalogUi";
import { local } from "./i18n";
import type { UnifiedAgentStatusInfo } from "./protocol";

export type WindowAgentPickerProps = {
  candidates: UnifiedAgentStatusInfo[];
  selectedAgentId?: string;
  selectedAgent?: UnifiedAgentStatusInfo;
  disabled?: boolean;
  onSelectAgent: (agentId: string) => void;
  onManageAgents: () => void;
};

export function WindowAgentPicker({
  candidates,
  selectedAgentId,
  selectedAgent,
  disabled,
  onSelectAgent,
  onManageAgents,
}: WindowAgentPickerProps) {
  const displayName = selectedAgent
    ? agentDisplayName(selectedAgent)
    : selectedAgentId || local("Select agent", "选择 Agent");
  const isReady = selectedAgent ? selectedAgent.available : true;

  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <button
          type="button"
          className="windowAgentBtn"
          disabled={disabled}
          data-window-agent-picker=""
          data-selected-agent={selectedAgentId ?? ""}
          aria-label={
            local("Window agent", "当前窗口 Agent") + ": " + displayName
          }
          title={local("Switch agent for this window", "切换当前窗口使用的 Agent")}
        >
          <span
            className={"agentDot" + (isReady ? " ready" : " warn")}
            aria-hidden="true"
          />
          <span className="windowAgentName">{displayName}</span>
          <ChevronDown size={13} />
        </button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="start"
          sideOffset={6}
          className="drop windowAgentMenu"
          data-window-agent-menu=""
        >
          <div className="windowAgentHead">
            {local("Agent for this window", "当前窗口使用的 Agent")}
          </div>
          {candidates.length === 0 ? (
            <div className="windowAgentEmpty">
              {local("No enabled agents yet", "暂无已启用的候选 Agent")}
            </div>
          ) : (
            candidates.map((agent) => {
              const active = agent.id === selectedAgentId;
              return (
                <Dropdown.Item
                  key={agent.id}
                  className="windowAgentItem"
                  data-window-agent-option={agent.id}
                  data-selected={String(active)}
                  onSelect={() => onSelectAgent(agent.id)}
                >
                  <span
                    className={
                      "agentDot" + (agent.available ? " ready" : " warn")
                    }
                    aria-hidden="true"
                  />
                  <span className="windowAgentOptionLabel">
                    {agentDisplayName(agent)}
                  </span>
                  {active && <Check size={14} className="windowAgentCheck" />}
                </Dropdown.Item>
              );
            })
          )}
          <Dropdown.Separator className="dropSep" />
          <Dropdown.Item
            className="windowAgentItem windowAgentManage"
            data-window-agent-manage="true"
            onSelect={onManageAgents}
          >
            <Settings size={14} />
            <span>{local("Manage agents…", "管理候选 Agent…")}</span>
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
