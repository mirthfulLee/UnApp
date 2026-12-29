import { useMemo, useState } from "react";

export interface ChartSeriesItem {
  name: string;
  values: number[];
  color?: string;
}

const DEFAULT_PALETTE = [
  "var(--oui-accent, #0f766e)",
  "#2563eb",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#059669",
];

function fmtVal(n: number, unit?: string): string {
  const formatted = Number.isInteger(n)
    ? n.toLocaleString()
    : Number(n.toFixed(2)).toLocaleString();
  return unit ? `${formatted}${unit}` : formatted;
}

export function ChartSvg({
  kind,
  labels,
  series,
  title,
  unit,
}: {
  kind: "bar" | "line" | "area" | "donut";
  labels: string[];
  series: ChartSeriesItem[];
  title?: string;
  unit?: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const safeSeries = useMemo(
    () =>
      series
        .filter((s) => s && typeof s.name === "string" && Array.isArray(s.values))
        .map((s, idx) => ({
          name: s.name,
          values: s.values.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : 0)),
          color: s.color?.trim() || DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length],
        })),
    [series],
  );

  const count = Math.max(
    labels.length,
    ...safeSeries.map((s) => s.values.length),
    0,
  );

  if (count === 0 || safeSeries.length === 0) return null;

  if (kind === "donut") {
    const primary = safeSeries[0];
    const total = primary.values.reduce((acc, v) => acc + Math.max(0, v), 0) || 1;
    const radius = 64;
    const stroke = 24;
    const circ = 2 * Math.PI * radius;
    let offset = 0;

    const slices = labels.map((label, idx) => {
      const val = Math.max(0, primary.values[idx] ?? 0);
      const frac = val / total;
      const dash = frac * circ;
      const sliceOffset = offset;
      offset += dash;
      return {
        label,
        val,
        pct: Math.round(frac * 100),
        dash,
        offset: sliceOffset,
        color: DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length],
      };
    });

    const active = hoverIdx !== null ? slices[hoverIdx] : null;

    return (
      <figure className="ouiChartCard" data-openui-chart="donut">
        {title && <figcaption className="ouiChartTitle">{title}</figcaption>}
        <div className="ouiDonutWrap">
          <svg viewBox="0 0 180 180" className="ouiDonutSvg" role="img" aria-label={title || "Donut chart"}>
            <g transform="translate(90 90) rotate(-90)">
              {slices.map((sl, i) => (
                <circle
                  key={i}
                  r={radius}
                  cx={0}
                  cy={0}
                  fill="transparent"
                  stroke={sl.color}
                  strokeWidth={hoverIdx === i ? stroke + 4 : stroke}
                  strokeDasharray={`${sl.dash} ${circ - sl.dash}`}
                  strokeDashoffset={-sl.offset}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                  style={{ cursor: "pointer", transition: "stroke-width 120ms ease" }}
                />
              ))}
            </g>
            <text x="90" y="86" textAnchor="middle" className="ouiDonutCenterVal">
              {active ? fmtVal(active.val, unit) : fmtVal(total, unit)}
            </text>
            <text x="90" y="104" textAnchor="middle" className="ouiDonutCenterLbl">
              {active ? `${active.pct}%` : primary.name}
            </text>
          </svg>
          <ul className="ouiChartLegendList">
            {slices.map((sl, i) => (
              <li
                key={i}
                className={hoverIdx === i ? "ouiLegendItem active" : "ouiLegendItem"}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
              >
                <span className="ouiLegendDot" style={{ background: sl.color }} />
                <span className="ouiLegendName">{sl.label}</span>
                <strong className="ouiLegendVal">
                  {fmtVal(sl.val, unit)} ({sl.pct}%)
                </strong>
              </li>
            ))}
          </ul>
        </div>
      </figure>
    );
  }

  // Bar, Line, or Area chart
  const W = 560;
  const H = 220;
  const padL = 48;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const allVals = safeSeries.flatMap((s) => s.values);
  const rawMax = Math.max(...allVals, 1);
  const rawMin = Math.min(0, ...allVals);
  const span = rawMax - rawMin || 1;
  const yOf = (v: number) => padT + plotH - ((v - rawMin) / span) * plotH;
  const zeroY = yOf(0);
  const xStep = plotW / Math.max(1, count);
  const xCenter = (i: number) =>
    kind === "bar"
      ? padL + i * xStep + xStep / 2
      : count === 1
        ? padL + plotW / 2
        : padL + (i / (count - 1)) * plotW;

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const val = rawMin + f * span;
    return { val, y: yOf(val) };
  });

  return (
    <figure className="ouiChartCard" data-openui-chart={kind}>
      <div className="ouiChartHead">
        {title && <figcaption className="ouiChartTitle">{title}</figcaption>}
        {safeSeries.length > 1 && (
          <div className="ouiChartLegendInline">
            {safeSeries.map((s, i) => (
              <span key={i} className="ouiLegendChip">
                <span className="ouiLegendDot" style={{ background: s.color }} />
                {s.name}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="ouiChartSvgWrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="ouiChartSvg" role="img" aria-label={title || `${kind} chart`}>
          {ticks.map((t, i) => (
            <g key={i}>
              <line
                x1={padL}
                x2={W - padR}
                y1={t.y}
                y2={t.y}
                className="ouiChartGridLine"
              />
              <text x={padL - 8} y={t.y + 4} textAnchor="end" className="ouiChartAxisText">
                {fmtVal(Math.round(t.val * 10) / 10)}
              </text>
            </g>
          ))}

          {kind === "bar" &&
            Array.from({ length: count }).map((_, i) => {
              const groupW = Math.min(48, xStep * 0.72);
              const barW = Math.max(6, groupW / safeSeries.length - 2);
              const startX = xCenter(i) - groupW / 2;
              return (
                <g
                  key={i}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                  style={{ cursor: "pointer" }}
                >
                  {safeSeries.map((s, si) => {
                    const v = s.values[i] ?? 0;
                    const top = Math.min(yOf(v), zeroY);
                    const h = Math.max(2, Math.abs(yOf(v) - zeroY));
                    return (
                      <rect
                        key={si}
                        x={startX + si * (barW + 2)}
                        y={top}
                        width={barW}
                        height={h}
                        rx={3}
                        fill={s.color}
                        opacity={hoverIdx === null || hoverIdx === i ? 0.92 : 0.45}
                      />
                    );
                  })}
                </g>
              );
            })}

          {(kind === "line" || kind === "area") &&
            safeSeries.map((s, si) => {
              const pts = Array.from({ length: count }, (_, i) => ({
                x: xCenter(i),
                y: yOf(s.values[i] ?? 0),
              }));
              const linePath = pts
                .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
                .join(" ");
              const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${zeroY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${zeroY.toFixed(1)} Z`;
              return (
                <g key={si}>
                  {kind === "area" && (
                    <path d={areaPath} fill={s.color} opacity={0.14} />
                  )}
                  <path
                    d={linePath}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {pts.map((p, i) => (
                    <circle
                      key={i}
                      cx={p.x}
                      cy={p.y}
                      r={hoverIdx === i ? 5 : 3.2}
                      fill={s.color}
                      stroke="#fff"
                      strokeWidth={1.5}
                      onMouseEnter={() => setHoverIdx(i)}
                      onMouseLeave={() => setHoverIdx(null)}
                      style={{ cursor: "pointer" }}
                    />
                  ))}
                </g>
              );
            })}

          {Array.from({ length: count }).map((_, i) => {
            const rawLbl = labels[i] ?? String(i + 1);
            const compact = rawLbl.length > 10 ? rawLbl.slice(0, 9) + "…" : rawLbl;
            return (
              <text
                key={i}
                x={xCenter(i)}
                y={H - 10}
                textAnchor="middle"
                className="ouiChartAxisText"
              >
                {compact}
              </text>
            );
          })}
        </svg>
        {hoverIdx !== null && (
          <div className="ouiChartTooltip" role="status">
            <strong>{labels[hoverIdx] ?? `#${hoverIdx + 1}`}</strong>
            {safeSeries.map((s, si) => (
              <span key={si} className="ouiChartTooltipRow">
                <span className="ouiLegendDot" style={{ background: s.color }} />
                {s.name}: <b>{fmtVal(s.values[hoverIdx] ?? 0, unit)}</b>
              </span>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
