import { tr, locale } from "./i18n.ts";
import { Minus, Plus, Trash2, ExternalLink, ShoppingBag } from "lucide-react";
import { stores, sorted, term, total, type Product, type Store, type Panel } from "./discover";
import { IconButton } from "./ui";
import type { Controls } from "./Explorer";

const price = (n: number) => "$" + (n / 100).toFixed(2);
const time = (item: Product) => new Date(item.at).toLocaleString(locale);
const amount = (item: Product) =>
  price(item.cents) + (item.range ? (locale === "zh-CN" ? " 起" : "+") : "");
export function Shopping({ p, mock, edit }: Controls) {
  const rows = sorted(p);
  function title(item: Product) {
    return mock ? (
      item.title
    ) : (
      <a href={item.url} target="_blank" rel="noopener noreferrer">
        {item.title} <ExternalLink />
      </a>
    );
  }
  function add(item: Product) {
    edit((x) => {
      const line = x.basket.find((row) => row.url === item.url);
      if (line) {
        line.qty = Math.min(99, line.qty + 1);
        return;
      }
      x.basket.push({ ...item, qty: 1 });
    });
  }
  return (
    <>
      <div className="habitBar">
        <label>
          {tr("品牌店")}{" "}
          <select
            value={p.store}
            onChange={(e) =>
              edit((x) => {
                x.store = e.target.value as Store;
                delete x.results;
              }, true)
            }
          >
            {stores.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          {tr("单价上限 USD")}{" "}
          <input
            type="number"
            min={0}
            max={1000000}
            step={0.01}
            className="field"
            value={p.budget}
            placeholder={tr("不限")}
            onChange={(e) => edit((x) => (x.budget = e.target.value))}
          />
        </label>
        <label>
          {tr("排序")}{" "}
          <select
            aria-label={tr("商品排序")}
            value={p.sort}
            onChange={(e) =>
              edit((x) => (x.sort = e.target.value as Panel["sort"]), false, e.target.value)
            }
          >
            <option value="默认">{tr("默认")}</option>
            <option value="低价优先">{tr("低价优先")}</option>
            <option value="高价优先">{tr("高价优先")}</option>
          </select>
        </label>
      </div>
      <small>
        {mock ? tr("示例目录") : p.store + " · Shopify"} ·{" "}
        {term(p.query).q || tr("英文品名或常用中文词")}{" "}
        {p.results && " · " + new Date(p.results.at).toLocaleString(locale)}
      </small>
      {p.budgetNotice && !p.budget && <p>{p.budgetNotice}</p>}
      {!p.results && (
        <div className="habitBar">
          {[tr("键盘"), tr("鼠标"), tr("耳机"), tr("充电器"), tr("背包")].map((q) => (
            <button
              className="secondary"
              key={q}
              onClick={() =>
                edit((x) => {
                  x.query = q;
                  x.store = term(q).store;
                }, true)
              }
            >
              {q}
            </button>
          ))}
        </div>
      )}
      <h2>
        <ShoppingBag />
        {tr("本任务购物清单 ·")} {p.basket.reduce((n, item) => n + item.qty, 0)} {tr("件")}{" "}
      </h2>
      {p.basket.map((item) => (
        <div className="exRow" key={item.url}>
          <div>
            {title(item)}
            <small>
              {item.store} · {amount(item)} × {item.qty} · {time(item)}
            </small>
          </div>
          <div className="habitBar">
            <IconButton
              label={tr("减少数量")}
              disabled={item.qty <= 1}
              onClick={() => edit((x) => x.basket.find((r) => r.url === item.url)!.qty--)}
            >
              <Minus />
            </IconButton>
            <strong>{item.qty}</strong>
            <IconButton label={tr("增加数量")} disabled={item.qty >= 99} onClick={() => add(item)}>
              <Plus />
            </IconButton>
            <IconButton
              label={tr("移出清单")}
              onClick={() => edit((x) => (x.basket = x.basket.filter((r) => r.url !== item.url)))}
            >
              <Trash2 />
            </IconButton>
          </div>
        </div>
      ))}
      <strong>
        {tr("合计估算 USD")} {price(total(p))}
      </strong>{" "}
      <small>{tr("按首次加入时的起价")}</small>
      {!!p.compare.length && (
        <>
          <h2>
            {tr("商品对比 ·")} {p.compare.length} / 3
          </h2>
          <div className="exCompare">
            {p.compare.map((item) => (
              <article key={item.url}>
                <strong>{title(item)}</strong>
                <p>
                  {item.store} · {item.category}
                </p>
                <p>{item.detail}</p>
                <strong>USD {amount(item)}</strong>
                <small>{time(item)}</small>
                <button
                  className="secondary"
                  onClick={() =>
                    edit((x) => (x.compare = x.compare.filter((r) => r.url !== item.url)))
                  }
                >
                  {tr("取消对比")}{" "}
                </button>
              </article>
            ))}
          </div>
        </>
      )}
      {p.results && (
        <>
          <h2>
            {tr("匹配商品 ·")} {rows.length}
          </h2>
          {!rows.length && (
            <p>
              {p.results.items.length
                ? tr("没有符合预算的商品，请调整单价上限。")
                : tr("店铺未返回在售商品，请更换店铺或英文关键词。")}
            </p>
          )}
          {rows.map((item) => {
            const selected = p.compare.some((r) => r.url === item.url);
            const inList = p.basket.find((r) => r.url === item.url);
            return (
              <article key={item.url}>
                <h3>{title(item)}</h3>
                <p>
                  {item.category} · {item.detail}
                </p>
                <div className="habitBar">
                  <strong>USD {amount(item)}</strong>
                  <button
                    className="secondary"
                    aria-pressed={selected}
                    disabled={!selected && p.compare.length >= 3}
                    onClick={() =>
                      edit(
                        (x) =>
                          (x.compare = selected
                            ? x.compare.filter((r) => r.url !== item.url)
                            : [...x.compare, item]),
                      )
                    }
                  >
                    {selected ? tr("已选对比") : tr("加入对比")}
                  </button>
                  <button
                    className="primary"
                    disabled={inList ? inList.qty >= 99 : p.basket.length >= 60}
                    onClick={() => add(item)}
                  >
                    <Plus />
                    {inList ? tr("再加一件") : tr("加入清单")}
                  </button>
                </div>
              </article>
            );
          })}
        </>
      )}
    </>
  );
}
