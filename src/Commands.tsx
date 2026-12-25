import { useEffect, useState } from "react";
import { Keyboard, Search } from "lucide-react";
import { local } from "./i18n";
import { Modal } from "./ui";

export type Action = {
  id: string;
  label: string;
  run: () => void;
  key?: string;
  disabled?: boolean;
  group?: string;
};
const mac = /Mac|iPhone|iPad/i.test(navigator.platform);
export function hint(key?: string) {
  if (!key) return "";
  if (key === "K") return mac ? "⌘ K" : "Ctrl + K";
  if (key === ",") return mac ? "⌘ ," : "Ctrl + ,";
  if (key === "/" || key === "?") return key;
  return (
    (mac ? "⌥ ⇧ " : "Alt + Shift + ") +
    (key === "ArrowUp" ? "↑" : key === "ArrowDown" ? "↓" : key)
  );
}
function composing(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229;
}
export function Hotkeys({
  actions,
  blocked,
}: {
  actions: Action[];
  blocked: boolean;
}) {
  useEffect(() => {
    function down(e: KeyboardEvent) {
      if (
        blocked ||
        e.defaultPrevented ||
        e.repeat ||
        composing(e) ||
        e.getModifierState("AltGraph") ||
        document.querySelector(
          '[role="dialog"],[role="menu"],[role="alertdialog"]',
        )
      )
        return;
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      let key = "";
      if (
        el.isContentEditable ||
        el.closest('[contenteditable],[role="textbox"],[role="combobox"]')
      )
        return;
      if (
        (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.code === "KeyK"
      )
        key = "K";
      else if (
        (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.code === "Comma"
      )
        key = ",";
      else if (e.ctrlKey || e.metaKey || el.closest("input,textarea,select"))
        return;
      else if (e.altKey && e.shiftKey && e.code !== "KeyK")
        key = e.code.replace(/^Key/, "");
      else if (
        !e.altKey &&
        (e.key === "/" || e.key === "?") &&
        el.closest(".shell")
      )
        key = e.key;
      else return;
      const a = actions.find((x) => x.key === key);
      if (!a || a.disabled) return;
      e.preventDefault();
      a.run();
    }
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [actions, blocked]);
  return null;
}

export function Commands({
  actions,
  help,
  close,
}: {
  actions: Action[];
  help: boolean;
  close: () => void;
}) {
  const [query, set] = useState("");
  const [index, select] = useState(0);
  const rows = actions.filter((a) =>
    help
      ? !!a.key
      : !a.disabled &&
        [a.label, a.group]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
  );
  const current = rows[index];
  useEffect(() => {
    if (!help)
      document
        .getElementById("cmd-" + index)
        ?.scrollIntoView({ block: "nearest" });
  }, [index, query, help]);
  function run(a: Action) {
    close();
    a.run();
  }
  const title = help
    ? local("Keyboard shortcuts", "快捷键")
    : local("Command palette", "命令面板");
  return (
    <Modal title={title} kind="commandModal" close={close}>
      {!help && (
        <div className="cmdSearch">
          <Search size={18} />
          <input
            autoFocus
            role="combobox"
            placeholder={local(
              "Search commands, views, and bookmarks",
              "搜索命令、界面和书签",
            )}
            aria-expanded="true"
            aria-label={local("Search commands and tasks", "搜索命令和任务")}
            aria-controls="actions"
            aria-activedescendant={current ? "cmd-" + index : undefined}
            value={query}
            onChange={(e) => {
              set(e.target.value);
              select(0);
            }}
            onKeyDown={(e) => {
              if (composing(e.nativeEvent) || !rows.length) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                select(
                  (index + (e.key === "ArrowDown" ? 1 : -1) + rows.length) %
                    rows.length,
                );
              }
              if (e.key === "Enter") {
                e.preventDefault();
                if (!e.repeat && current) run(current);
              }
            }}
          />
        </div>
      )}
      <div
        className="cmdList"
        id="actions"
        role={help ? undefined : "listbox"}
        aria-label={title}
      >
        {rows.map((a, i) => (
          <button
            key={a.id}
            id={"cmd-" + i}
            role={help ? undefined : "option"}
            tabIndex={help ? 0 : -1}
            aria-selected={help ? undefined : i === index}
            disabled={a.disabled}
            onClick={() => run(a)}
          >
            {a.group && <small>{a.group}</small>}
            <span>{a.label}</span>
            {a.key && <kbd>{hint(a.key)}</kbd>}
          </button>
        ))}
        {!rows.length && <p>{local("No matches", "没有匹配项")}</p>}
        {help && (
          <>
            <div className="cmdInfo">
              {local("Send request", "发送指令")}
              <kbd>Enter</kbd>
            </div>
            <div className="cmdInfo">
              {local("New line", "换行")}
              <kbd>Shift + Enter</kbd>
            </div>
            <div className="cmdInfo">
              <Keyboard size={16} />
              {local("Dismiss top layer", "退出最上层")}
              <kbd>Esc</kbd>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
