import { useRef } from "react";
import { tr } from "./i18n.ts";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { Workspace } from "./model";
import type { ViewportClass } from "./ui/responsive";
import { useViewport } from "./useViewport";

export type Update = (edit: (state: Workspace) => void) => void;
export function IconButton({
  label,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          className={"icon " + className}
          {...props}
        />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tip" sideOffset={5}>
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
export function Modal({
  title,
  close,
  children,
  kind = "",
  viewport: viewportProp,
  presentation,
  contentProps,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  kind?: string;
  viewport?: ViewportClass;
  presentation?: "modal" | "drawer" | "bottom-sheet" | "confirm";
  contentProps?: Record<string, string | undefined>;
}) {
  const origin = useRef(document.activeElement);
  const detectedViewport = useViewport();
  const viewport = viewportProp ?? detectedViewport;
  const resolvedPresentation =
    presentation ??
    (viewport === "mobile" && !kind.split(/\s+/).includes("drawer")
      ? "bottom-sheet"
      : kind.includes("drawer")
        ? "drawer"
        : "modal");
  const isBottomSheet = resolvedPresentation === "bottom-sheet";
  const isDrawer = kind.split(/\s+/).includes("drawer");
  const isConfirm =
    resolvedPresentation === "confirm" ||
    kind.split(/\s+/).includes("deleteConfirmModal");
  const shadeClass =
    "shade" +
    (isDrawer ? " drawerShade" : "") +
    (isConfirm ? " confirmShade" : "");
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className={shadeClass} />
        <Dialog.Content
          onEscapeKeyDown={(e) => {
            if (e.repeat || e.isComposing || e.keyCode === 229) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (
              document.querySelector('[role="dialog"]') ||
              document.activeElement !== document.body
            )
              return;
            const el = origin.current;
            if (el instanceof HTMLElement && el.isConnected)
              el.focus({ preventScroll: true });
            if (document.activeElement === document.body)
              document.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
          }}
          aria-describedby={undefined}
          {...contentProps}
          data-viewport={viewport}
          data-overlay-presentation={resolvedPresentation}
          className={
            "modal " +
            kind +
            (isBottomSheet && !kind.includes("stBottomSheet") ? " stBottomSheet" : "")
          }
        >
          {isBottomSheet && (
            <div className="stSheetHandle" aria-hidden="true">
              <span />
            </div>
          )}
          <div className="row between modalHead">
            <Dialog.Title>{title}</Dialog.Title>
            <button
              className="icon"
              type="button"
              aria-label={tr("关闭")}
              title={tr("关闭")}
              onClick={close}
            >
              <X />
            </button>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
