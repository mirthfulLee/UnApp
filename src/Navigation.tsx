import { tr, locale, local } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import { ArrowDownUp, Search, Route, ExternalLink } from "lucide-react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Controls } from "./Explorer";
import type { Panel, Place } from "./discover";
const coord = ([lon, lat]: number[]) => [lat, lon] as [number, number];
const dist = (m: number) =>
  m < 1000 ? Math.round(m) + " " + tr("米") : (m / 1000).toFixed(2) + " " + tr("公里");
const stamp = (iso: string) => new Date(iso).toLocaleString(locale);

function MapView({ p, mock, online }: { p: Panel; mock: boolean; online: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const [failed, fail] = useState(false);
  const path =
    p.trip?.path ?? [p.from.choice, p.to.choice].flatMap((place) => (place ? [place.point] : []));
  const key = JSON.stringify(path);
  useEffect(() => {
    if (!el.current || !path.length) return;
    fail(false);
    const map = L.map(el.current, {
      scrollWheelZoom: false,
      attributionControl: true,
      zoomControl: true,
    });
    map.attributionControl.setPrefix(false);
    if (!mock && online)
      L.tileLayer("https://tile.openstreetmap.de/{z}/{x}/{y}.png", {
        maxZoom: 18,
        referrerPolicy: "origin",
        attribution:
          '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a> · <a href="https://www.openstreetmap.de/" target="_blank" rel="noreferrer">FOSSGIS</a>',
      })
        .on("tileerror", () => fail(true))
        .addTo(map);
    const points = path.map(coord);
    if (p.trip) {
      L.polyline(points, { color: "white", weight: 9 }).addTo(map);
      L.polyline(points, { color: "#2059bf", weight: 5 }).addTo(map);
    }
    const mark = (i: number, name: string, color: string) =>
      L.circleMarker(points[i], {
        radius: 9,
        fillColor: color,
        fillOpacity: 1,
        weight: 3,
        color: "white",
      })
        .addTo(map)
        .bindTooltip(name, { permanent: true, direction: "top" });
    if (p.from.choice) mark(0, tr("起"), "#126851");
    if (p.to.choice) mark(points.length - 1, tr("终"), "#aa4628");
    const fit = () => {
      map.invalidateSize();
      map.fitBounds(L.latLngBounds(points), { padding: [42, 46], maxZoom: 16, animate: false });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      map.remove();
    };
  }, [key, online, mock, !!p.from.choice, !!p.trip]);
  return (
    <>
      <div className="exMap" aria-label={tr("路线地图")} ref={el} />
      <small>
        {mock
          ? tr("模拟路线示意")
          : failed
            ? tr("底图部分加载失败，保留路线示意。")
            : !online
              ? tr("离线示意 · 未请求底图")
              : "© OpenStreetMap contributors"}
      </small>
    </>
  );
}

export function Navigation({ p, mock, busy, run, edit }: Controls) {
  const [online, show] = useState(false);
  const a = p.from.choice,
    b = p.to.choice;
  const same = a && b && String(a.point) === String(b.point);
  const maps = (place: Place) =>
    "https://www.google.com/maps/search/?api=1&query=" + coord(place.point).join(",");
  function end(k: "from" | "to") {
    const e = p[k],
      label = k === "from" ? tr("起点") : tr("终点");
    return (
      <div key={k}>
        <form
          className="exForm"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!busy && e.q.trim())
              void run(
                "findPlace",
                { q: e.q },
                (x, r) => {
                  x[k].matches = r;
                  x[k].choice = r.items.length === 1 ? r.items[0] : undefined;
                  delete x.trip;
                },
                k === "from" ? "fromMatches" : "toMatches",
              );
          }}
        >
          <label>{label}</label>
          <input
            className="field"
            aria-label={label}
            maxLength={140}
            placeholder={(k === "from" ? tr("人民广场") : tr("外滩")) + " " + tr("或 纬度,经度")}
            value={e.q}
            onChange={(ev) =>
              edit((x) => {
                x[k] = { q: ev.target.value };
                delete x.trip;
              }, true)
            }
          />
          <button
            className="secondary"
            disabled={busy || !e.q.trim()}
            aria-label={local("Find ", "查找") + label}
          >
            <Search />
            {tr("查找")}{" "}
          </button>
        </form>
        {e.matches && !e.choice && (
          <>
            <small>
              {e.matches.items.length
                ? local("Select ", "请选择") + label
                : tr("没有找到地点，试试城市和地名之间加空格。")}{" "}
              · {stamp(e.matches.at)}
            </small>
            <div className="exChoices">
              {e.matches.items.map((item, i) => (
                <button
                  key={i}
                  onClick={() =>
                    edit((x) => {
                      x[k].choice = item;
                      delete x.trip;
                    }, true)
                  }
                >
                  <strong>{item.name}</strong>
                  <small>
                    {item.address} ·{" "}
                    {coord(item.point)
                      .map((n) => n.toFixed(5))
                      .join(", ")}
                  </small>
                </button>
              ))}
            </div>
          </>
        )}
        {e.choice && (
          <div className="exChosen">
            <strong>{e.choice.name}</strong>
            <small>
              {e.choice.address} · {coord(e.choice.point).join(", ")} ·{" "}
              {e.matches && stamp(e.matches.at)}
            </small>
            {e.matches && e.matches.items.length > 1 && (
              <button
                onClick={() =>
                  edit((x) => {
                    delete x[k].choice;
                    delete x.trip;
                  }, true)
                }
              >
                {tr("重新选择")}{" "}
              </button>
            )}
            {!mock && (
              <a target="_blank" rel="noopener noreferrer" href={maps(e.choice)}>
                {tr("查看地点")} <ExternalLink />
              </a>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <>
      {end("from")}
      {end("to")}
      <div className="habitBar">
        <button
          className="secondary"
          onClick={() =>
            edit((x) => {
              [x.from, x.to] = [x.to, x.from];
              delete x.trip;
            }, true)
          }
        >
          <ArrowDownUp />
          {tr("交换起终点")}{" "}
        </button>
        <button
          className="primary"
          disabled={busy || !a || !b || same}
          onClick={() => {
            if (a && b)
              void run("planRoute", { from: a.point, to: b.point }, (x, r) => {
                x.trip = r;
                show(true);
              });
          }}
        >
          <Route />
          {tr("规划驾车路线")}{" "}
        </button>
        {!online && !mock && (a || b) && (
          <button className="secondary" onClick={() => show(true)}>
            {tr("加载底图")}{" "}
          </button>
        )}
      </div>
      {same && <p>{tr("起终点相同，请选择不同地点。")}</p>}
      {p.trip && a && b && (
        <>
          <h2>
            {dist(p.trip.meters)} {tr("· 约")} {Math.ceil(p.trip.seconds / 60)} {tr("分钟")}{" "}
          </h2>
          <small>
            {mock ? tr("模拟") : "OSRM"} · {stamp(p.trip.at)} {tr("· 驾车规划，非实时导航")}{" "}
          </small>
          {!mock && (
            <p>
              <a
                target="_blank"
                rel="noopener noreferrer"
                href={
                  "https://www.google.com/maps/dir/?api=1&travelmode=driving&dir_action=navigate&origin=" +
                  coord(a.point).join(",") +
                  "&destination=" +
                  coord(b.point).join(",")
                }
              >
                {tr("打开 Google 地图继续导航")} <ExternalLink />
              </a>
            </p>
          )}
        </>
      )}
      {(a || b) && <MapView p={p} mock={mock} online={online} />}
      {p.trip && (
        <>
          <h2>{tr("分步指引")}</h2>
          <ol>
            {p.trip.steps.map((s, i) => (
              <li key={i}>
                {s.text} · {dist(s.meters)}
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  );
}
