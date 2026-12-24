import { useEffect, useMemo, useState } from "react";
import { currentId, readDirectory, initialDirectory } from "./identity";
import { inbox, plans, draftKey, type Thread } from "./team";
import { recover } from "./delegation";

export function useTeam() {
  const [version, refresh] = useState(0);
  useEffect(() => {
    const invalidate = () => refresh((n) => n + 1);
    const sync = (e: StorageEvent) => {
      if (
        !e.key ||
        /^(?:personal-agent\.(?:directory|mail|agenda|private-result)\.)/.test(
          e.key,
        )
      )
        invalidate();
    };
    window.addEventListener("storage", sync);
    window.addEventListener("pa-change", invalidate);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("pa-change", invalidate);
    };
  }, []);
  const { directory, threads, agenda, broken } = useMemo(() => {
    let directory = initialDirectory(),
      threads: Thread[] = [],
      agenda: ReturnType<typeof plans> = [],
      broken = false;
    try {
      directory = readDirectory();
      threads = inbox();
      agenda = plans();
    } catch {
      broken = true;
    }
    return { directory, threads, agenda, broken };
  }, [version]);
  useEffect(() => {
    if (!navigator.locks) return;
    for (const t of threads) {
      if (t.status === "running" && t.to === currentId)
        void recover(t).catch(() => {});
      if (
        t.to === currentId &&
        ["cancelled", "returned", "declined", "failed"].includes(t.status)
      )
        localStorage.removeItem(draftKey(t));
    }
  }, [version]);
  const me =
    directory.profiles.find((p) => p.id === currentId) ?? directory.profiles[0];
  const [seen, markSeen] = useState(() => {
    try {
      return Number(
        localStorage.getItem("personal-agent.seen." + currentId) || 0,
      );
    } catch {
      return 0;
    }
  });
  const read = () => {
    const latest = Math.max(0, ...threads.map((t) => t.updated));
    if (latest > seen) {
      markSeen(latest);
      try {
        localStorage.setItem(
          "personal-agent.seen." + currentId,
          String(latest),
        );
      } catch {}
    }
  };
  const attention = threads.filter(
    (t) =>
      (t.to === currentId &&
        ["pending", "review", "failed"].includes(t.status)) ||
      (t.updated > seen && (t.replies.at(-1)?.by ?? t.from) !== currentId),
  ).length;
  return { directory, threads, agenda, me, attention, broken, read };
}
