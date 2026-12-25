import { Modal } from "./ui";
import { useEffect, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Columns2,
  ExternalLink,
  LoaderCircle,
  Maximize2,
  Pencil,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from "lucide-react";
import { local, tr } from "./i18n.ts";
import { SubSurfaceStream } from "./SubSurfaceStream.tsx";
import type { ReasoningEffort } from "./protocol.ts";
import type { ProductDetailResult } from "./servicePluginTypes.ts";
import {
  fetchProductDetailZeroToken,
  isSafeExternalHref,
} from "./pluginClient.ts";
import type { Field, Row, Spec } from "./studio.ts";
import { RowDetailList, StudioFieldInput, TriageButtons } from "./studioFields.tsx";
import type { ArchetypeId, HostConfirmAction } from "./ui/protocol.ts";
import { resolveAdaptivePresentation, type ViewportClass } from "./ui/responsive.ts";
import type {
  NavigationConfig,
  NavigationState,
  NavParams,
  OverlayState,
  UiAction,
} from "./ui/navigation.ts";

function resolveCompareRows(allRows: Row[], params?: NavParams): Row[] {
  const raw = params?.compareIds;
  if (typeof raw === "string" && raw.trim()) {
    const matched = raw
      .split(",")
      .map((s) => allRows.find((r) => r.id === s.trim()))
      .filter((r): r is Row => Boolean(r));
    if (matched.length) return matched;
  }
  return allRows.slice(0, 4);
}

const resolveTargetRow = (allRows: Row[], params?: NavParams) =>
  (typeof params?.rowId === "string"
    ? allRows.find((r) => r.id === params.rowId)
    : undefined) ?? allRows[0];

const rowTitle = (spec: Spec, row: Row) =>
  row.values[spec.fields[0].id] || local("Untitled", "未命名");

const removeRowAction = (row: Row, title: string, confirmTitle: string): UiAction => ({
  type: "openOverlay",
  kind: "confirm",
  title: confirmTitle,
  body: title,
  confirmHostAction: "removeRow",
  params: { rowId: row.id },
});

function CompareGrid({
  spec,
  rows,
  statusField,
  onTriageRow,
  onAction,
}: {
  spec: Spec;
  rows: Row[];
  statusField?: Field;
  onTriageRow: (row: Row, statusValue: string) => void;
  onAction: (action: UiAction) => void;
}) {
  if (!rows.length) {
    return (
      <p className="stEmpty">
        {local("No items selected to compare yet.", "暂无可对比的条目。")}
      </p>
    );
  }
  const nums = (k: string) =>
    rows.map((r) => Number(r.values[k])).filter((n) => Number.isFinite(n) && n > 0);
  const prices = nums("price");
  const scores = nums("score");
  const minPrice = prices.length ? Math.min(...prices) : null;
  const maxScore = scores.length ? Math.max(...scores) : null;

  return (
    <div
      className="stCompareGrid"
      data-compare-count={rows.length}
      aria-label={local("Side-by-side comparison", "并排方案对比")}
    >
      {rows.map((row) => {
        const title = rowTitle(spec, row);
        return (
          <article key={row.id} className="stCompareCard" data-compare-row={row.id}>
            <header className="stCompareCardHead">
              <h3>{title}</h3>
              <div className="stCompareBadges">
                {minPrice !== null && Number(row.values.price) === minPrice && (
                  <span className="stBadge stBadgeGood">
                    {local("Lowest price", "最低价")}
                  </span>
                )}
                {maxScore !== null && Number(row.values.score) === maxScore && (
                  <span className="stBadge stBadgeAccent">
                    {local("Top score", "最高分")}
                  </span>
                )}
              </div>
            </header>
            <RowDetailList spec={spec} row={row} />
            <div className="stCompareActions">
              {statusField && (
                <TriageButtons
                  row={row}
                  statusField={statusField}
                  onTriageRow={onTriageRow}
                />
              )}
              <div className="stOverlayRowTools">
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    onAction({
                      type: "openOverlay",
                      kind: "drawer",
                      title,
                      viewId: "detail",
                      params: { rowId: row.id },
                    })
                  }
                >
                  <Maximize2 size={14} />
                  {local("Details", "详情")}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    onAction(
                      removeRowAction(
                        row,
                        title,
                        local("Confirm remove item", "确认移除候选项"),
                      ),
                    )
                  }
                >
                  <Trash2 size={14} />
                  {local("Remove", "删除")}
                </button>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function findRowUrl(spec: Spec, row?: Row): string | undefined {
  if (!row) return undefined;
  for (const f of spec.fields) {
    const val = (row.values[f.id] ?? "").trim();
    if (/^https?:\/\//i.test(val) && isSafeExternalHref(val)) return val;
  }
  return undefined;
}

function DetailCard({
  spec,
  row,
  archetypeId,
  statusField,
  compareIds,
  onToggleCompare,
  onOpenCompare,
  onTriageRow,
  onAction,
  inOverlay,
}: {
  spec: Spec;
  row?: Row;
  archetypeId?: ArchetypeId;
  statusField?: Field;
  compareIds?: string[];
  onToggleCompare?: (rowId: string) => void;
  onOpenCompare?: () => void;
  onTriageRow: (row: Row, statusValue: string) => void;
  onAction: (action: UiAction) => void;
  inOverlay?: boolean;
}) {
  const rowUrl = findRowUrl(spec, row);
  const [enriched, setEnriched] = useState<ProductDetailResult | null>(null);
  const [enrichLoading, setEnrichLoading] = useState(false);

  useEffect(() => {
    setEnriched(null);
    setEnrichLoading(false);
    if (!row || !rowUrl || archetypeId !== "explore" || inOverlay) return;
    const ctrl = new AbortController();
    setEnrichLoading(true);
    void fetchProductDetailZeroToken(
      "shopping-compare",
      rowUrl,
      rowTitle(spec, row),
      ctrl.signal,
    ).then((res) => {
      if (ctrl.signal.aborted) return;
      setEnrichLoading(false);
      if (res.ok) setEnriched(res.data);
    });
    return () => ctrl.abort();
  }, [row?.id, rowUrl, archetypeId, inOverlay]);

  if (!row) {
    return (
      <p className="stEmpty">
        {local("Select a record to view details.", "请选择一条记录查看详情。")}
      </p>
    );
  }
  const title = rowTitle(spec, row);
  const isCompared = Boolean(compareIds?.includes(row.id));
  return (
    <div className="stSubDetailCard" data-detail-row={row.id}>
      <div className="stDetailHead">
        <h3>{title}</h3>
        {statusField && (
          <span className="stBadge">{row.values[statusField.id] || tr("暂无")}</span>
        )}
      </div>
      <RowDetailList spec={spec} row={row} />
      {rowUrl && (
        <div className="stOverlayRowTools">
          <a
            href={rowUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="secondary"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 12px",
              borderRadius: 7,
              textDecoration: "none",
            }}
          >
            {local("Open original link", "打开原链接")}
            <ExternalLink size={14} />
          </a>
        </div>
      )}
      {enrichLoading && (
        <p style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--sub)" }}>
          <LoaderCircle size={14} className="spin" />
          {local("Loading live product specs…", "正在拉取商品规格与优缺点…")}
        </p>
      )}
      {enriched && (
        <div className="stEnrichedDetail" data-studio-product-detail="">
          {enriched.description && <p>{enriched.description}</p>}
          {Object.keys(enriched.specs).length > 0 && (
            <dl className="stDetailList" data-product-specs="">
              {Object.entries(enriched.specs).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {(enriched.pros.length > 0 || enriched.cons.length > 0) && (
            <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))" }}>
              {enriched.pros.length > 0 && (
                <div style={{ padding: 10, borderRadius: 8, background: "#eff9f4" }}>
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "#13684c" }}>
                    <ThumbsUp size={13} /> {local("Pros", "优势")}
                  </strong>
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {enriched.pros.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ul>
                </div>
              )}
              {enriched.cons.length > 0 && (
                <div style={{ padding: 10, borderRadius: 8, background: "#fff6ed" }}>
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "#a35212" }}>
                    <ThumbsDown size={13} /> {local("Cons", "注意")}
                  </strong>
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {enriched.cons.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {statusField && (
        <TriageButtons
          row={row}
          statusField={statusField}
          onTriageRow={onTriageRow}
          labelled
        />
      )}
      <div className="stOverlayRowTools">
        {!inOverlay && onToggleCompare && (
          <button
            type="button"
            className={isCompared ? "primary" : "secondary"}
            onClick={() => onToggleCompare(row.id)}
          >
            <CheckCircle2 size={14} />
            {isCompared
              ? local("Added to compare", "已选对比")
              : local("Add to compare", "加入比价")}
          </button>
        )}
        {!inOverlay && onOpenCompare && (
          <button type="button" className="secondary" onClick={onOpenCompare}>
            <Columns2 size={14} />
            {local("Compare items", "进入比价")}
            {compareIds && compareIds.length > 0 ? ` (${compareIds.length})` : ""}
          </button>
        )}
        {inOverlay && (
          <button
            type="button"
            className="secondary"
            onClick={() =>
              onAction({
                type: "navigate",
                viewId: "detail",
                label: title,
                params: { rowId: row.id },
              })
            }
          >
            <Maximize2 size={14} />
            {local("Full view", "全页详情")}
          </button>
        )}
        <button
          type="button"
          className="secondary"
          onClick={() =>
            onAction({
              type: "openOverlay",
              kind: "modal",
              title: tr("编辑记录"),
              confirmHostAction: "saveRow",
              params: { rowId: row.id },
            })
          }
        >
          <Pencil size={14} />
          {local("Edit", "编辑")}
        </button>
        <button
          type="button"
          className="danger"
          onClick={() => onAction(removeRowAction(row, title, tr("删除这条记录？")))}
        >
          <Trash2 size={14} />
          {local("Delete", "删除")}
        </button>
      </div>
    </div>
  );
}

function DynamicStreamSlot({
  surfaceId,
  slotId,
  prompt,
  rows,
  fields,
  agentId,
  modelId,
  effort,
  isCompare,
  archetypeId,
}: {
  surfaceId: string;
  slotId: string;
  prompt?: string;
  rows: Row[];
  fields: Field[];
  agentId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
  isCompare?: boolean;
  archetypeId?: ArchetypeId;
}) {
  if (!prompt) return null;
  return (
    <SubSurfaceStream
      parentSurfaceId={surfaceId}
      slotId={slotId}
      prompt={prompt}
      rows={rows}
      fields={fields}
      agentId={agentId}
      modelId={modelId}
      effort={effort}
      buttonLabel={
        isCompare
          ? local("Expand dynamic comparison analysis", "展开动态对比分析")
          : archetypeId === "explore"
            ? local("AI Buying Advice", "AI 深度选购建议")
            : local("Expand more details", "展开更多详情")
      }
    />
  );
}

export function StudioSubView({
  surfaceId,
  archetypeId,
  spec,
  navState,
  navConfig,
  allRows,
  statusField,
  compareIds,
  onToggleCompare,
  onOpenCompare,
  agentId,
  modelId,
  effort,
  onAction,
  onBreadcrumb,
  onTriageRow,
}: {
  surfaceId: string;
  archetypeId?: ArchetypeId;
  spec: Spec;
  navState: NavigationState;
  navConfig: NavigationConfig;
  allRows: Row[];
  statusField?: Field;
  compareIds?: string[];
  onToggleCompare?: (rowId: string) => void;
  onOpenCompare?: () => void;
  agentId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
  onAction: (action: UiAction) => void;
  onBreadcrumb: (index: number) => void;
  onTriageRow: (row: Row, statusValue: string) => void;
}) {
  const top = navState.stack[navState.stack.length - 1];
  const viewDef = navConfig.views.find((v) => v.id === top.viewId);
  const targetRow = resolveTargetRow(allRows, top.params);
  const compareRows = resolveCompareRows(allRows, top.params);
  const kind = viewDef?.kind ?? (top.viewId === "compare" ? "compare" : "detail");
  const isCompare = kind === "compare";

  return (
    <section
      className="stSubView"
      data-sub-view={top.viewId}
      data-sub-view-kind={kind}
      aria-label={top.title}
    >
      <div className="stNavBar">
        <button
          type="button"
          className="secondary stBackBtn"
          onClick={() => onAction({ type: "back" })}
        >
          <ArrowLeft size={15} />
          {local("Back", "返回")}
        </button>
        <nav
          className="stBreadcrumbs"
          aria-label={local("View breadcrumb", "视图面包屑")}
        >
          {navState.stack.map((entry, idx) => (
            <span key={entry.viewId + ":" + idx} className="stCrumbItem">
              {idx > 0 && <ChevronRight size={14} className="divider" />}
              {idx === navState.stack.length - 1 ? (
                <strong aria-current="page">{entry.title}</strong>
              ) : (
                <button
                  type="button"
                  className="stCrumbBtn"
                  onClick={() => onBreadcrumb(idx)}
                >
                  {entry.title}
                </button>
              )}
            </span>
          ))}
        </nav>
      </div>
      <div className="stSubViewHead">
        <h2>
          {isCompare && <Columns2 size={18} />}
          {top.title}
        </h2>
        {viewDef?.actions && viewDef.actions.length > 0 && (
          <div className="stSubViewActions">
            {viewDef.actions.map((trig) => (
              <button
                key={trig.id}
                type="button"
                className={trig.variant}
                onClick={() => onAction(trig.action)}
              >
                {trig.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {isCompare ? (
        <CompareGrid
          spec={spec}
          rows={compareRows}
          statusField={statusField}
          onTriageRow={onTriageRow}
          onAction={onAction}
        />
      ) : (
        <DetailCard
          spec={spec}
          row={targetRow}
          archetypeId={archetypeId}
          statusField={statusField}
          compareIds={compareIds}
          onToggleCompare={onToggleCompare}
          onOpenCompare={onOpenCompare}
          onTriageRow={onTriageRow}
          onAction={onAction}
          inOverlay={false}
        />
      )}
      <DynamicStreamSlot
        surfaceId={surfaceId}
        slotId={`view-${top.viewId}`}
        prompt={
          top.dynamicPrompt ??
          viewDef?.dynamicPrompt ??
          (!isCompare
            ? local(
                "Expand more details: provide deeper analysis, context, and actionable next steps for this record",
                "展开更多详情：基于该条目全部字段补充深度解读与实用建议",
              )
            : undefined)
        }
        rows={isCompare ? compareRows : targetRow ? [targetRow] : allRows}
        fields={spec.fields}
        agentId={agentId}
        modelId={modelId}
        effort={effort}
        isCompare={isCompare}
        archetypeId={archetypeId}
      />
    </section>
  );
}

const initialDraft = (spec: Spec, row?: Row): Record<string, string> =>
  Object.fromEntries(
    spec.fields.map((f) => [
      f.id,
      row?.values[f.id] ??
        (f.type === "choice" && f.required ? (f.options[0] ?? "") : ""),
    ]),
  );

function OverlayRowEditor({
  spec,
  row,
  onSaveRow,
  onClose,
}: {
  spec: Spec;
  row?: Row;
  onSaveRow: (values: Record<string, string>, rowId?: string) => string | null;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => initialDraft(spec, row));
  const [error, setError] = useState("");
  useEffect(() => {
    setDraft(initialDraft(spec, row));
    setError("");
  }, [row?.id, spec]);

  return (
    <form
      className="stForm"
      onSubmit={(e) => {
        e.preventDefault();
        const err = onSaveRow(draft, row?.id);
        if (err) setError(err);
        else onClose();
      }}
    >
      {spec.fields.map((f) => (
        <StudioFieldInput
          key={f.id}
          field={f}
          value={draft[f.id] ?? ""}
          onChange={(val) => setDraft((prev) => ({ ...prev, [f.id]: val }))}
        />
      ))}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="secondary" onClick={onClose}>
          {tr("取消")}
        </button>
        <button type="submit" className="primary">
          {tr("保存")}
        </button>
      </div>
    </form>
  );
}

export function StudioOverlayHost({
  surfaceId,
  spec,
  overlay,
  allRows,
  statusField,
  agentId,
  modelId,
  effort,
  viewport = "desktop",
  onClose,
  onAction,
  onTriageRow,
  onSaveRow,
  onConfirmHostAction,
}: {
  surfaceId: string;
  spec: Spec;
  overlay: OverlayState | null;
  allRows: Row[];
  statusField?: Field;
  agentId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
  viewport?: ViewportClass;
  onClose: () => void;
  onAction: (action: UiAction) => void;
  onTriageRow: (row: Row, statusValue: string) => void;
  onSaveRow: (values: Record<string, string>, rowId?: string) => string | null;
  onConfirmHostAction: (action: HostConfirmAction, params?: NavParams) => void;
}) {
  if (!overlay) return null;

  const targetRow = resolveTargetRow(allRows, overlay.params);
  const compareRows = resolveCompareRows(allRows, overlay.params);
  const overlayPresentation = resolveAdaptivePresentation(
    viewport,
    undefined,
    "cards",
    overlay.kind,
  ).overlay;
  const isBottomSheet = overlayPresentation === "bottom-sheet";
  const kindClass = isBottomSheet
    ? "stBottomSheet"
    : overlay.kind === "drawer"
      ? "stOverlayDrawer"
      : overlay.kind === "confirm"
        ? "stOverlayConfirm"
        : "stOverlayModal";
  const isDestructive =
    overlay.confirmHostAction === "removeRow" ||
    overlay.confirmHostAction === "undoPatch";
  const confirmLabel =
    overlay.confirmHostAction === "removeRow"
      ? tr("确认删除")
      : overlay.confirmHostAction === "undoPatch"
        ? tr("确认撤销")
        : local("Confirm", "确认");

  return (
    <Modal
      title={overlay.title}
      close={onClose}
      kind={kindClass}
      viewport={viewport}
      presentation={overlayPresentation}
      contentProps={{
        "data-overlay-kind": overlay.kind,
        "data-overlay-view": overlay.viewId ?? "",
      }}
    >
      <div className="stOverlayBody">
        {overlay.kind === "confirm" ? (
          <>
            {overlay.body && <p className="stConfirmBody">{overlay.body}</p>}
            <div className="actions">
              <button type="button" className="secondary" onClick={onClose}>
                {tr("取消")}
              </button>
              <button
                type="button"
                className={isDestructive ? "danger" : "primary"}
                onClick={() => {
                  if (overlay.confirmHostAction)
                    onConfirmHostAction(overlay.confirmHostAction, overlay.params);
                  onClose();
                }}
              >
                {confirmLabel}
              </button>
            </div>
          </>
        ) : overlay.kind === "modal" && overlay.confirmHostAction === "saveRow" ? (
          <OverlayRowEditor
            spec={spec}
            row={targetRow}
            onSaveRow={onSaveRow}
            onClose={onClose}
          />
        ) : overlay.kind === "modal" && overlay.viewId === "compare" ? (
          <>
            <CompareGrid
              spec={spec}
              rows={compareRows}
              statusField={statusField}
              onTriageRow={onTriageRow}
              onAction={onAction}
            />
            <DynamicStreamSlot
              surfaceId={surfaceId}
              slotId="modal-compare"
              prompt={overlay.dynamicPrompt}
              rows={compareRows}
              fields={spec.fields}
              agentId={agentId}
              modelId={modelId}
              effort={effort}
              isCompare
            />
          </>
        ) : (
          <>
            {overlay.body && <p>{overlay.body}</p>}
            {(overlay.kind === "drawer" || overlay.viewId === "detail") && (
              <DetailCard
                spec={spec}
                row={targetRow}
                statusField={statusField}
                onTriageRow={onTriageRow}
                onAction={onAction}
                inOverlay
              />
            )}
            <DynamicStreamSlot
              surfaceId={surfaceId}
              slotId={`${overlay.kind}-${overlay.viewId ?? (overlay.kind === "drawer" ? "detail" : "panel")}`}
              prompt={overlay.dynamicPrompt}
              rows={overlay.kind === "drawer" && targetRow ? [targetRow] : allRows}
              fields={spec.fields}
              agentId={agentId}
              modelId={modelId}
              effort={effort}
            />
          </>
        )}
      </div>
    </Modal>
  );
}
