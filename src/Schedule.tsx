import { tr } from "./i18n.ts";
import { addDays, format, parseISO, startOfWeek } from "date-fns";
import {
  ArrowRight,
  CalendarDays,
  CalendarCheck2,
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock3,
  ClockAlert,
  RotateCcw,
  XCircle,
} from "lucide-react";
import {
  active,
  clock,
  duration,
  finish,
  iso,
  issue,
  mins,
  options,
  original,
  overlap,
  propose,
  range,
  relative,
  same,
  shift,
  startPlan,
  valid,
  type Plan,
  type Slot,
  type Workspace,
} from "./model";
import { IconButton, type Update } from "./ui";
type Props = { s: Workspace; p: Plan; update: Update; close?: () => void; open?: () => void };
export function Schedule({ s, p, update, open }: Props) {
  const prev = original(s, p);
  const conflict = overlap(s, p.id, p.request);
  const choices = options(s, p);
  const error = issue(s, p);
  const draft = p.status === "draft";
  const ok = p.status === "confirmed";
  const d = p.choice;
  function change(values: Partial<Slot>) {
    update((n) => {
      const next = active(n) as Plan;
      next.choice = { ...d, ...values };
      if (values.start && duration(d) > 0 && !values.end)
        next.choice.end = clock(mins(values.start) + duration(d));
      if (values.date && valid({ ...next.choice, start: "00:00", end: "01:00" }))
        next.date = values.date;
      next.note = "";
    });
  }
  function finalize(accept: boolean) {
    update((n) => finish(n, active(n) as Plan, accept));
  }
  return (
    <>
      <div className="row title">
        <h1>{p.title}</h1>
        <span className={"status " + p.status}>
          {draft ? tr("待确认") : ok ? tr("已确认") : tr("已取消")}
        </span>
      </div>
      <div className="meta">
        <Clock3 size={16} />
        {draft && prev ? tr("原定") : !prev ? tr("新增日程") : tr("当前日程")}
        {prev && (
          <span>
            {relative(prev.date)} {range(prev)}
          </span>
        )}
      </div>
      {!draft ? (
        <div className="summary">
          {ok ? <CircleCheck /> : <XCircle />}
          <div>
            <h2>{ok ? tr("已更新本地日程") : prev ? tr("已保留原定时间") : tr("未添加到日程")}</h2>
            {prev && (
              <p>
                {format(parseISO(prev.date), tr("yyyy 年 M 月 d 日"))}　{range(prev)}
              </p>
            )}
          </div>
          <button
            className="secondary"
            onClick={() => update((n) => propose(n, active(n) as Plan, p.request))}
          >
            <RotateCcw />
            {ok ? tr("再次调整") : tr("重新安排")}
          </button>
        </div>
      ) : (
        <>
          <div className={conflict ? "notice warn" : "notice"}>
            {conflict ? <ClockAlert /> : <CalendarCheck2 />}
            <div>
              <strong>
                {relative(p.request.date)} {p.request.start}
                {conflict ? " " + tr("有时间冲突") : " " + tr("的时间安排")}
              </strong>
              <div>
                {conflict
                  ? tr("与「") + conflict.title + tr("」") + " " + range(conflict)
                  : choices.length
                    ? tr("已找到可用时段，等待确认。")
                    : tr("暂无合适的时段，请手动调整。")}
              </div>
            </div>
          </div>
          {choices.length > 0 && (
            <section className="suggestions">
              <h2>{tr("备选时间")}</h2>
              <div className="options" role="group" aria-label={tr("备选时间")}>
                {choices.map((v, i) => (
                  <button
                    key={v.start + v.date}
                    aria-pressed={same(d, v)}
                    className="option"
                    onClick={() => change(v)}
                  >
                    <div className="row">
                      <span className="dot" />
                      {relative(v.date)}
                      {!i && <b>{tr("推荐")}</b>}
                    </div>
                    <strong>{range(v)}</strong>
                  </button>
                ))}
              </div>
            </section>
          )}
          <section className="manual">
            <h2>{tr("调整时间")}</h2>
            <div className="fields">
              <label>
                {tr("日期")}{" "}
                <input
                  className="field"
                  type="date"
                  aria-label={tr("日期")}
                  min="0001-01-01"
                  value={d.date}
                  max="9999-12-31"
                  onChange={(e) => change({ date: e.target.value })}
                />
              </label>
              <label>
                {tr("开始")}{" "}
                <input
                  className="field"
                  type="time"
                  aria-label={tr("开始")}
                  value={d.start}
                  onChange={(e) => change({ start: e.target.value })}
                />
              </label>
              <label>
                {tr("结束")}{" "}
                <input
                  className="field"
                  type="time"
                  aria-label={tr("结束")}
                  value={d.end}
                  onChange={(e) => change({ end: e.target.value })}
                />
              </label>
            </div>
            {error && (
              <div className="error validation" role="alert">
                {error}
              </div>
            )}
          </section>
          <div className="review">
            <CalendarRange />
            {relative(d.date)}{" "}
            {valid(d) && (
              <>
                <b>{d.start}</b>
                <ArrowRight size={15} />
                <b>{d.end}</b>
                <span>
                  {tr("共")} {duration(d)} {tr("分钟")}
                </span>
              </>
            )}
          </div>
          <div className="actions">
            <button className="primary" disabled={!!error} onClick={() => finalize(true)}>
              <Check />
              {prev ? tr("确认改期") : tr("确认添加")}
            </button>
            <button className="secondary" onClick={() => finalize(false)}>
              {tr("取消")}{" "}
            </button>
          </div>
        </>
      )}
      <button className="seeDay narrow" onClick={open}>
        <CalendarDays />
        {tr("查看日程")} <ChevronRight />
      </button>
    </>
  );
}

export function Timeline({ s, p, update, close }: Props) {
  const days = [tr("一"), tr("二"), tr("三"), tr("四"), tr("五"), tr("六"), tr("日")];
  const date = parseISO(p.date);
  const start = startOfWeek(date, { weekStartsOn: 1 });
  const showDay = (date: string) =>
    update((n) => {
      (active(n) as Plan).date = date;
    });
  const draft = p.status === "draft";
  const conflict = draft && overlap(s, p.id, p.request);
  const events = s.events.filter((e) => e.date === p.date);
  const pending = draft && valid(p.choice) && p.choice.date === p.date && !issue(s, p);
  const sharedTime =
    pending &&
    events.some((e) => e.id === p.id && e.start < p.choice.end && e.end > p.choice.start);
  const visible = pending ? [...events, { ...p.choice, id: "preview", title: p.title }] : events;
  const from = Math.min(11, ...visible.map((e) => Math.floor(mins(e.start) / 60)));
  const until = Math.max(19, ...visible.map((e) => Math.ceil(mins(e.end) / 60)));
  const hours = until - from;
  const focus = p.status === "draft" ? p.choice : original(s, p);
  return (
    <div className="timeline">
      <div className="row between month">
        <h2>{format(date, tr("yyyy 年 M 月"))}</h2>
        <div className="row controls">
          <IconButton label={tr("上一周")} onClick={() => showDay(shift(p.date, -7))}>
            <ChevronLeft />
          </IconButton>
          <button className="today" onClick={() => showDay(iso())}>
            {tr("今天")}{" "}
          </button>
          <IconButton label={tr("下一周")} onClick={() => showDay(shift(p.date, 7))}>
            <ChevronRight />
          </IconButton>
        </div>
      </div>
      <div className="week">
        {days.map((day, index) => {
          const dayDate = addDays(start, index);
          const key = iso(dayDate);
          return (
            <button
              key={key}
              aria-label={key}
              aria-pressed={key === p.date}
              className={key === iso() ? "now" : ""}
              onClick={() => showDay(key)}
            >
              <span>{day}</span>
              <b>{dayDate.getDate()}</b>
              {(s.events.some((e) => e.date === key) || (draft && p.choice.date === key)) && <i />}
            </button>
          );
        })}
      </div>
      <div className="row between daily">
        <h3>{p.date === iso() ? tr("今日日程") : `${relative(p.date)} · ${tr("日程")}`}</h3>
        {focus?.date && focus.date !== p.date ? (
          <button onClick={() => showDay(focus.date)}>
            {tr("回到")}
            {relative(focus.date)}
          </button>
        ) : (
          <span>
            {events.length} {tr("项")}
          </span>
        )}
      </div>
      <div className="dayScroll">
        <div className="grid" style={{ minHeight: hours * 60 }}>
          {Array.from({ length: hours + 1 }, (_, i) => (
            <div key={i} className="line" style={{ top: (i * 100) / hours + "%" }}>
              <span>{clock((i + from) * 60) || "24:00"}</span>
            </div>
          ))}
          {visible.map((e) => {
            const preview = e.id === "preview";
            const color = preview
              ? "preview"
              : p.id === e.id
                ? draft
                  ? "origin"
                  : "fixed"
                : conflict && e.id === conflict.id
                  ? "clash"
                  : mins(e.start) < 720
                    ? "blue"
                    : "violet";
            const split = sharedTime && (preview || e.id === p.id);
            const badge = preview
              ? tr("待确认")
              : color === "origin"
                ? tr("原定")
                : color === "clash"
                  ? tr("冲突")
                  : "";
            return (
              <button
                key={e.id}
                className={"event " + color + (duration(e) < 45 ? " short" : "")}
                aria-label={e.title + " " + range(e) + " " + badge}
                title={e.title + " " + range(e)}
                disabled={preview || e.id === p.id}
                onClick={() => {
                  update((n) => startPlan(n, e));
                  close?.();
                }}
                style={{
                  width: split ? "49%" : undefined,
                  left: split && preview ? "51%" : 0,
                  top: "calc(" + ((mins(e.start) - from * 60) * 100) / (hours * 60) + "% + 2px)",
                  height: "calc(" + (duration(e) * 100) / (hours * 60) + "% - 4px)",
                }}
              >
                <div className="row">
                  <strong>{e.title}</strong>
                  {badge && !split && <small>{badge}</small>}
                </div>
                <span>{range(e)}</span>
              </button>
            );
          })}
          {!visible.length && <span className="emptyDay">{tr("暂无日程")}</span>}
        </div>
      </div>
    </div>
  );
}
