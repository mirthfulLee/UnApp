import { useEffect } from "react";

export type Action = {
  id: string;
  label: string;
  run: () => void;
  key?: string;
  disabled?: boolean;
  showWhenDisabled?: boolean;
  group?: string;
};
const mac = /Mac|iPhone|iPad/i.test(navigator.platform);
export function hint(key?: string) {
  if (!key) return "";
  if (key === "K") return mac ? "⌘ K" : "Ctrl + K";
  if (key === ",") return mac ? "⌘ ," : "Ctrl + ,";
  if (key === "[") return mac ? "⌘ [" : "Alt + ←";
  if (key === "]") return mac ? "⌘ ]" : "Alt + →";
  if (key === "/" || key === "?") return key;
  return (
    (mac ? "⌥ ⇧ " : "Alt + Shift + ") +
    (key === "ArrowUp" ? "↑" : key === "ArrowDown" ? "↓" : key)
  );
}
function composing(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229;
}
function hasOpenLayer() {
  return Boolean(
    document.querySelector('[role="dialog"],[role="menu"],[role="alertdialog"]'),
  );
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
        hasOpenLayer()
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
      else if (el.closest("input,textarea,select")) return;
      else if (
        e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        (e.code === "BracketLeft" || e.key === "[")
      )
        key = "[";
      else if (
        e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        (e.code === "BracketRight" || e.key === "]")
      )
        key = "]";
      else if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        e.key === "ArrowLeft"
      )
        key = "[";
      else if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        e.key === "ArrowRight"
      )
        key = "]";
      else if (e.ctrlKey || e.metaKey) return;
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
    function mouseUp(e: MouseEvent) {
      if (blocked || (e.button !== 3 && e.button !== 4) || hasOpenLayer()) return;
      const el = e.target;
      if (!(el instanceof HTMLElement) || !el.closest(".board")) return;
      const key = e.button === 3 ? "[" : "]";
      const a = actions.find((x) => x.key === key);
      if (!a || a.disabled) return;
      e.preventDefault();
      a.run();
    }
    window.addEventListener("keydown", down);
    window.addEventListener("mouseup", mouseUp);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("mouseup", mouseUp);
    };
  }, [actions, blocked]);
  return null;
}
