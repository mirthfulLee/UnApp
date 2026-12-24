import { tr } from "./i18n.ts";
import { useState } from "react";
import { Check, CircleCheckBig, Pencil, Plus, Star, Trash2, X } from "lucide-react";
import { active, addItem, type List, type Todo } from "./model";
import { IconButton, Modal, type Update } from "./ui";

export function Checklist({ list, update }: { list: List; update: Update }) {
  const [remove, setRemove] = useState<Todo>();
  const edit = (fn: (l: List) => void) => update((s) => fn(active(s) as List));
  const change = (item: Todo, fields: Partial<Todo>) =>
    edit((l) =>
      Object.assign(
        l.items.find((i) => i.id === item.id)!,
        fields,
      ),
    );
  const total = list.items.length;
  const done = list.items.filter((i) => i.done).length;
  const rows = list.items.filter(
    (i) =>
      list.filter === "全部" ||
      (list.filter === "重要" ? i.important : i.done === (list.filter === "已完成")),
  );
  return (
    <div className="checklist">
      <div className="row title">
        <h1>{list.title}</h1>
        <span className="status confirmed">
          {done} / {total}
        </span>
      </div>
      <progress aria-label={tr("待办完成度")} value={done} max={total || 1} />
      <form
        className="entry"
        onSubmit={(e) => {
          e.preventDefault();
          edit((l) => {
            addItem(l, l.entry);
            l.entry = "";
          });
        }}
      >
        <Plus />
        <input
          placeholder={tr("添加待办")}
          aria-label={tr("添加待办")}
          maxLength={180}
          value={list.entry}
          onChange={(e) =>
            edit((l) => {
              l.entry = e.target.value;
            })
          }
        />
        <button className="primary" disabled={!list.entry.trim()}>
          {tr("添加")}{" "}
        </button>
      </form>
      <div className="filters">
        {(["全部", "未完成", "已完成", "重要"] as const).map((f) => (
          <button
            key={tr(f)}
            aria-pressed={list.filter === f}
            onClick={() =>
              edit((l) => {
                l.filter = f;
              })
            }
          >
            {tr(f)}
          </button>
        ))}
      </div>
      {rows.map((item) =>
        list.edit?.id === item.id ? (
          <form
            className="todo"
            key={item.id}
            onSubmit={(e) => {
              e.preventDefault();
              edit((l) => {
                if (!l.edit?.value.trim()) return;
                l.items.find((i) => i.id === item.id)!.label = l.edit.value.trim();
                delete l.edit;
              });
            }}
          >
            <input
              className="field"
              autoFocus
              aria-label={tr("待办名称")}
              value={list.edit.value}
              maxLength={180}
              onChange={(e) =>
                edit((l) => {
                  l.edit!.value = e.target.value;
                })
              }
            />
            <IconButton label={tr("保存修改")} type="submit" disabled={!list.edit.value.trim()}>
              <Check />
            </IconButton>
            <IconButton
              label={tr("放弃修改")}
              onClick={() =>
                edit((l) => {
                  delete l.edit;
                })
              }
            >
              <X />
            </IconButton>
          </form>
        ) : (
          <div key={item.id} className={"todo" + (item.done ? " done" : "")}>
            <label>
              <input
                type="checkbox"
                checked={item.done}
                onChange={(e) => change(item, { done: e.target.checked })}
              />
              <span>{item.label}</span>
            </label>
            <IconButton
              label={item.important ? tr("取消重要") : tr("标为重要")}
              aria-pressed={item.important}
              className={item.important ? "star" : ""}
              onClick={() => change(item, { important: !item.important })}
            >
              <Star />
            </IconButton>
            <IconButton
              label={tr("编辑待办")}
              onClick={() =>
                edit((l) => {
                  l.edit = { id: item.id, value: item.label };
                })
              }
            >
              <Pencil />
            </IconButton>
            <IconButton label={tr("删除待办")} onClick={() => setRemove(item)}>
              <Trash2 />
            </IconButton>
          </div>
        ),
      )}
      {!rows.length && (
        <div className="empty">
          <CircleCheckBig />
          {tr("暂无")}
          {list.filter === "全部" ? "" : tr(list.filter) + " "}
          {tr("待办")}{" "}
        </div>
      )}
      {remove && (
        <Modal title={tr("删除这条待办？")} close={() => setRemove(undefined)}>
          <p>{remove.label}</p>
          <div className="actions">
            <button className="secondary" onClick={() => setRemove(undefined)}>
              {tr("取消")}{" "}
            </button>
            <button
              className="danger"
              onClick={() => {
                edit((l) => {
                  l.items = l.items.filter((i) => i.id !== remove.id);
                });
                setRemove(undefined);
              }}
            >
              {tr("确认删除")}{" "}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
