import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight, ChevronRight } from "lucide-react";
import { hint } from "./Commands.tsx";
import { local } from "./i18n.ts";
import "./pappRouteBar.css";

export type PAppRouteCrumbItem = {
  title: string;
  index: number;
  isCurrent?: boolean;
};

export function PAppRouteBar({
  breadcrumbs,
  canGoBack,
  canGoForward,
  hasHistory,
  onBack,
  onForward,
  onBreadcrumb,
  rightSlot,
  className,
  backClassName,
  crumbsClassName,
  crumbBtnClassName,
  backAriaLabel,
}: {
  breadcrumbs: readonly PAppRouteCrumbItem[];
  canGoBack: boolean;
  canGoForward: boolean;
  hasHistory?: boolean;
  onBack: () => void;
  onForward: () => void;
  onBreadcrumb: (index: number) => void;
  rightSlot?: ReactNode;
  className?: string;
  backClassName?: string;
  crumbsClassName?: string;
  crumbBtnClassName?: string;
  backAriaLabel?: string;
}) {
  const visible = canGoBack || canGoForward || breadcrumbs.length > 1 || Boolean(hasHistory);
  if (!visible) return null;

  const backHint = hint("[");
  const forwardHint = hint("]");
  const backLabel = local("Previous screen", "上一个界面");
  const forwardLabel = local("Next screen", "下一个界面");

  return (
    <div
      className={"pappRouteBar" + (className ? " " + className : "")}
      data-papp-route-bar=""
      data-drilldown-navbar=""
    >
      <div className="pappRouteNavGroup">
        <button
          type="button"
          className={"pappRouteNavBtn" + (backClassName ? " " + backClassName : "")}
          data-papp-nav-back=""
          data-drilldown-back=""
          disabled={!canGoBack}
          aria-label={backAriaLabel ?? local("Back", "返回")}
          title={`${backLabel} · ${backHint}`}
          onClick={(e) => {
            e.currentTarget.blur();
            onBack();
          }}
        >
          <ArrowLeft size={15} />
        </button>
        <button
          type="button"
          className="pappRouteNavBtn"
          data-papp-nav-forward=""
          disabled={!canGoForward}
          aria-label={forwardLabel}
          title={`${forwardLabel} · ${forwardHint}`}
          onClick={(e) => {
            e.currentTarget.blur();
            onForward();
          }}
        >
          <ArrowRight size={15} />
        </button>
      </div>
      <nav
        className={"pappRouteCrumbs" + (crumbsClassName ? " " + crumbsClassName : "")}
        aria-label={local("Screen breadcrumbs", "界面导航路径")}
      >
        {breadcrumbs.map((crumb, pos) => {
          const isCurrent = crumb.isCurrent ?? pos === breadcrumbs.length - 1;
          return (
            <span key={`${crumb.index}:${crumb.title}`} className="pappRouteCrumbItem">
              {pos > 0 && (
                <ChevronRight
                  size={13}
                  className="pappRouteCrumbSep"
                  aria-hidden="true"
                />
              )}
              {isCurrent ? (
                <strong
                  className="pappRouteCrumbCurrent"
                  data-papp-breadcrumb={String(crumb.index)}
                  aria-current="page"
                >
                  {crumb.title}
                </strong>
              ) : (
                <button
                  type="button"
                  className={
                    "pappRouteCrumbBtn" +
                    (crumbBtnClassName ? " " + crumbBtnClassName : "")
                  }
                  data-papp-breadcrumb={String(crumb.index)}
                  onClick={() => onBreadcrumb(crumb.index)}
                >
                  {crumb.title}
                </button>
              )}
            </span>
          );
        })}
      </nav>
      {rightSlot && <div className="pappRouteRight">{rightSlot}</div>}
    </div>
  );
}
