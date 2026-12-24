import { local, locale, tr } from "./i18n.ts";
import type { Field, Row, Spec } from "./studio.ts";

export const formatStudioNumber = (n: number, type?: Field["type"]) =>
  n.toLocaleString(
    locale,
    type === "money"
      ? { style: "currency", currency: "CNY" }
      : { maximumFractionDigits: 2 },
  ) + (type === "percent" ? "%" : "");

export const displayStudioValue = (f: Field, v?: string) =>
  !v
    ? tr("暂无")
    : ["money", "number", "integer", "percent"].includes(f.type)
      ? formatStudioNumber(Number(v), f.type)
      : v;

export function RowDetailList({ spec, row }: { spec: Spec; row: Row }) {
  return (
    <dl className="stDetailList">
      {spec.fields.slice(1).map((f) => (
        <div key={f.id}>
          <dt>{f.label}</dt>
          <dd>{displayStudioValue(f, row.values[f.id])}</dd>
        </div>
      ))}
    </dl>
  );
}

export function StudioFieldInput({
  field: f,
  value,
  defaultValue,
  onChange,
}: {
  field: Field;
  value?: string;
  defaultValue?: string;
  onChange?: (val: string) => void;
}) {
  const valProps = value !== undefined ? { value } : { defaultValue };
  const handle = onChange
    ? (e: { target: { value: string } }) => onChange(e.target.value)
    : undefined;
  const base = {
    className: "field",
    name: f.id,
    "aria-label": f.label,
    required: f.required,
    ...valProps,
    onChange: handle,
  };
  const numProps =
    f.type === "integer"
      ? { type: "number", step: "1", min: "-999999999", max: "999999999" }
      : f.type === "percent"
        ? { type: "number", step: "0.01", min: "0", max: "100" }
        : f.type === "money"
          ? { type: "number", step: "0.01", min: "0", max: "999999999" }
          : { type: "number", step: "0.01", min: "-999999999", max: "999999999" };

  return (
    <label>
      {f.label}
      {!f.required && <small> {tr("· 选填")}</small>}
      {f.type === "choice" ? (
        <select {...base}>
          <option value="">{tr("请选择")}</option>
          {f.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      ) : f.type === "text" ? (
        <input {...base} maxLength={80} />
      ) : f.type === "date" ? (
        <input {...base} type="date" min="1900-01-01" max="2199-12-31" />
      ) : (
        <input {...base} {...numProps} />
      )}
    </label>
  );
}

export function TriageButtons({
  row,
  statusField,
  onTriageRow,
  labelled,
}: {
  row: Row;
  statusField: Field;
  onTriageRow: (row: Row, status: string) => void;
  labelled?: boolean;
}) {
  return (
    <div
      className="stTriageBar"
      aria-label={labelled ? local("Triage actions", "快速分诊操作") : undefined}
    >
      {statusField.options.map((opt) => (
        <button
          key={opt}
          type="button"
          className={"stTab" + (row.values[statusField.id] === opt ? " on" : "")}
          onClick={() => onTriageRow(row, opt)}
        >
          {opt}
        </button>
      ))}
    </div>
  );
}
