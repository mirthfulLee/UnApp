import {
  ExternalLink,
  GitFork,
  LayoutGrid,
  List,
  RefreshCw,
  Star,
} from "lucide-react";
import { local, locale } from "./i18n";
import { topic, projectDefaults as defaults } from "./discover";
import type { Controls } from "./Explorer";
import { IconButton } from "./ui";
export function Repositories({
  p,
  edit,
  busy,
  mock,
  refresh,
}: Controls & { refresh: () => void }) {
  const d = p.display ?? defaults;
  function change(patch: Partial<typeof defaults>) {
    edit((x) => (x.display = { ...d, ...patch }));
  }
  const items = p.repos?.items ?? [];
  const languages = Array.from(
    new Set([...items.map((x) => x.language), d.language].filter(Boolean)),
  ).sort();
  const list = items
    .filter(
      (x) =>
        (!d.language || x.language === d.language) &&
        (x.name + " " + x.description)
          .toLowerCase()
          .includes(d.filter.trim().toLowerCase()),
    )
    .sort((a, b) =>
      d.sort === "pushed"
        ? b.pushed.localeCompare(a.pushed)
        : b[d.sort] - a[d.sort],
    );
  const valid = topic.safeParse(p.query).success;
  return (
    <>
      <form
        className="exForm"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) refresh();
        }}
      >
        <label htmlFor="topic">{local("Topic", "主题")}</label>
        <input
          className="field"
          id="topic"
          maxLength={50}
          value={p.query}
          onChange={(e) =>
            edit((x) => {
              x.query = e.target.value.toLowerCase();
              delete x.repos;
            }, true)
          }
        />
        <button className="primary" disabled={!valid || busy}>
          <RefreshCw />
          {local("Refresh", "刷新")}
        </button>
      </form>
      {!valid && (
        <p>
          {local(
            "Use a GitHub topic such as ai-agents.",
            "请输入 GitHub 主题，例如 ai-agents。",
          )}
        </p>
      )}
      <small>
        {!mock && valid && (
          <a
            href={
              "https://github.com/search?type=repositories&s=stars&o=desc&q=" +
              encodeURIComponent("topic:" + p.query + " archived:false")
            }
            target="_blank"
            rel="noreferrer"
          >
            GitHub Search <ExternalLink />
          </a>
        )}{" "}
        {local(
          "Top 30 by lifetime stars, excluding archived repositories. Not GitHub Trending.",
          "按累计星标取前 30，排除归档项目。非 GitHub 趋势榜。",
        )}
      </small>
      {p.repos && (
        <>
          <div className="repoTools">
            <input
              className="field"
              placeholder={local("Filter projects", "筛选项目")}
              aria-label={local("Filter projects", "筛选项目")}
              maxLength={90}
              value={d.filter}
              onChange={(e) => change({ filter: e.target.value })}
            />
            <select
              aria-label={local("Programming language", "编程语言")}
              value={d.language}
              onChange={(e) => change({ language: e.target.value })}
            >
              <option value="">{local("All languages", "全部语言")}</option>
              {languages.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <select
              aria-label={local("Sort projects", "项目排序")}
              value={d.sort}
              onChange={(e) =>
                change({ sort: e.target.value as typeof d.sort })
              }
            >
              <option value="stars">{local("Most stars", "星标最多")}</option>
              <option value="forks">{local("Most forks", "分叉最多")}</option>
              <option value="pushed">{local("Last push", "最近推送")}</option>
            </select>
            <IconButton
              aria-pressed={d.layout === "cards"}
              label={local("Cards", "卡片")}
              onClick={() => change({ layout: "cards" })}
            >
              <LayoutGrid />
            </IconButton>
            <IconButton
              aria-pressed={d.layout === "list"}
              label={local("List", "列表")}
              onClick={() => change({ layout: "list" })}
            >
              <List />
            </IconButton>
          </div>
          <small>
            {list.length} / {items.length} · {local("Updated", "更新于")}{" "}
            {new Date(p.repos.at).toLocaleString(locale)}
          </small>
          {!list.length && (
            <p>{local("No matching projects.", "没有匹配的项目。")}</p>
          )}
          <div className={"repos " + d.layout}>
            {list.map((r) => (
              <article key={r.name}>
                <h3>
                  {mock ? (
                    r.name
                  ) : (
                    <a
                      target="_blank"
                      rel="noreferrer"
                      href={"https://github.com/" + r.name}
                    >
                      {r.name} <ExternalLink />
                    </a>
                  )}
                </h3>
                <p>{r.description}</p>
                <div>
                  <Star />
                  {r.stars.toLocaleString(locale)} <GitFork />
                  {r.forks.toLocaleString(locale)} <b>{r.language}</b>
                  <time>{r.pushed.slice(0, 10)}</time>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </>
  );
}
