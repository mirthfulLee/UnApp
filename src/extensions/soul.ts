import { tr } from "../i18n.ts";
import { active, type Workspace } from "../model.ts";
import { effective, projection, type Lane } from "../personal.ts";
import { feedback, phrases } from "../evolution.ts";
import { classify, collecting } from "../reflection.ts";
import { sceneOf } from "../scenes.ts";
import type { Mode } from "../protocol.ts";
import type { CoreExtension } from "./types.ts";

const EXPLICIT_FEEDBACK =
  /^(?:人格反馈|偏好反馈|soul feedback|feedback|preference)[：:]\s*/i;
const IMPLICIT_FEEDBACK =
  /^(?:请)?(?:以后|今后|之后|下次|我喜欢|我偏好|我希望以后|太啰嗦|from now on|always|i prefer|please keep)/i;

/**
 * Soul extension: wraps Personal memory, Soul evolution, and background
 * reflection as a pluggable CoreExtension. When omitted, Core runs without
 * Soul injection, preference evolution, or PersonalCenter/Reflection UI slots.
 */
export const soulExtension: CoreExtension = {
  id: "soul",
  name: "Soul & Personal Memory",
  description:
    "Personal soul profile, preference evolution, scene library, and background reflection.",
  slots: {
    personalCenter: true,
    sceneLibrary: true,
    reflection: true,
  },
  projectContext(state, scope) {
    return projection(state.personal.personal, scope);
  },
  resolveMemory(state, lane: Lane) {
    return state.personal[lane];
  },
  resolvePreference(state, lane: Lane, scope: string, key: string) {
    return effective(state.personal[lane], scope, key)?.value;
  },
  handleFeedback(state: Workspace, text: string, mode: Mode, fresh: boolean) {
    const content = text.replace(EXPLICIT_FEEDBACK, "");
    const matched =
      EXPLICIT_FEEDBACK.test(text) ||
      (IMPLICIT_FEEDBACK.test(text) &&
        (phrases(content).length > 0 ||
          (mode === "codex" &&
            collecting(state.personal.personal) &&
            !!classify(content))));
    if (!matched) return null;

    const next: Workspace = structuredClone(state);
    const task = active(next);
    const isPersonal =
      mode === "codex" &&
      (fresh ||
        task.kind === "plan" ||
        task.kind === "list" ||
        sceneOf(task).lane === "personal");
    const message =
      tr(isPersonal ? "个人" : "本地演示") +
      " · " +
      feedback(
        isPersonal ? next.personal.personal : next.personal.demo,
        content,
      );
    if (fresh) {
      next.question = message;
      next.goal = "";
    } else {
      active(next).note = message;
      active(next).input = "";
    }
    return next;
  },
};
