import { useState, useRef } from "react";
import { scoped } from "./identity";
import { preparation, prepare, matches, type Preparation } from "./progressive";
import type { Job } from "./queue";

const key = scoped("personal-agent.preparing.1");
function recover() {
  try {
    return preparation
      .array()
      .max(24)
      .parse(JSON.parse(sessionStorage.getItem(key) ?? "[]"));
  } catch {
    return [];
  }
}
export function usePreparations() {
  const [active, set] = useState<Preparation>();
  const [drafts, save] = useState(recover);
  const latest = useRef(drafts);
  const [temporary, warn] = useState(false);
  function persist(next: Preparation[]) {
    latest.current = next;
    save(next);
    try {
      if (next.length) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
      warn(false);
    } catch {
      warn(true);
    }
  }
  function drop(id: string) {
    persist(latest.current.filter((d) => d.id !== id));
  }
  function find(j: Job) {
    return latest.current.find((d) => matches(d, j));
  }
  return {
    active,
    drafts,
    find,
    drop,
    temporary,
    start: (j: Job) => set(find(j) ?? prepare(j)),
    end: () => set(undefined),
    clear: () => {
      set(undefined);
      persist([]);
    },
    update: (d: Preparation) => {
      set(d);
      persist([d, ...latest.current.filter((x) => x.id !== d.id)]);
    },
    detach: (j: Job) =>
      persist(
        latest.current.map((x) =>
          matches(x, j) ? { ...x, id: crypto.randomUUID() } : x,
        ),
      ),
    transfer: (d: Preparation, j: Job) =>
      persist(
        latest.current.map((x) => (x.id === d.id ? { ...d, id: j.id } : x)),
      ),
  };
}
