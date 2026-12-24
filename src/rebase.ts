import { active, type Workspace } from "./model.ts";
import { forRun, commitRun, type Job } from "./queue.ts";
import { preview } from "./intents.ts";
import { type PatchIntent } from "./studioPatch.ts";
import { local } from "./i18n.ts";

// Patch operations cannot alter records. Replay the verified operations on
// the latest source, but never against a replacement schema or a conflicting
// interactive choice. This is local validation only, not a second model call.
export function rebase(
  live: Workspace,
  base: Workspace,
  job: Job,
  patch: PatchIntent,
) {
  const latest = forRun(live, job),
    a = active(base),
    b = active(latest);
  const fail = () =>
    Error(
      local(
        "The app changed. Your edits were kept. Review the request before retrying.",
        "应用发生变化。已保留你的编辑，请核对后重试。",
      ),
    );
  if (
    a.kind !== "mini" ||
    b.kind !== "mini" ||
    a.id !== b.id ||
    JSON.stringify(a.surface) !== JSON.stringify(b.surface) ||
    Reflect.get(a, "patchRevision") !== Reflect.get(b, "patchRevision")
  )
    throw fail();
  for (const op of patch.ops) {
    switch (op.op) {
      case "layout":
        if (a.layout !== b.layout) throw fail();
        break;
      case "sort":
      case "order":
        if (a.order !== b.order) throw fail();
        break;
      case "month":
        if (a.month !== b.month) throw fail();
        break;
      case "budget":
        if (a.limit !== b.limit) throw fail();
        break;
      case "search":
        if (a.search !== b.search) throw fail();
        break;
      case "clearFilters":
        if (
          a.search !== b.search ||
          JSON.stringify(a.filter) !== JSON.stringify(b.filter)
        )
          throw fail();
        break;
      case "filter":
        if (a.filter[op.field] !== b.filter[op.field]) throw fail();
        break;
    }
  }
  return commitRun(live, latest, preview(latest, patch, false).next, job);
}
