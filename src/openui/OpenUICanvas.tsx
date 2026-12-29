import "./openui.css";
import { useCallback, useMemo, useRef, useState } from "react";
import { Renderer, type ActionEvent, type OpenUIError } from "@openuidev/react-lang";
import { Sparkles } from "lucide-react";
import { ErrorBoundary } from "../ErrorBoundary.tsx";
import { local } from "../i18n.ts";
import { SafeMarkdown } from "../SafeMarkdown.tsx";
import type { PAppRouteHandle } from "../pappRouter.ts";
import { unappLibrary } from "./library.tsx";
import {
  OpenUICanvasProvider,
  type OpenUICanvasPersistedState,
} from "./context.tsx";
import { createUnAppToolProvider } from "./toolProvider.ts";
import { extractOpenUIMeta } from "./runtime.ts";

export interface OpenUICanvasProps {
  mode: "openui" | "markdown";
  program?: string;
  markdown?: string;
  title?: string;
  paNote?: string;
  initialState?: OpenUICanvasPersistedState;
  isStreaming?: boolean;
  onStateChange?: (nextState: OpenUICanvasPersistedState) => void;
  onAskPa?: (prompt: string, context?: Record<string, unknown>) => void;
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
  getScrollTop?: () => number;
  setScrollTop?: (top: number) => void;
}

/**
 * Unified Adaptive Canvas component (Phase 22):
 * - Layer 1 Direct Markdown mode: airy, clean typography with ZERO card box or green `.verdict` wrapper.
 * - OpenUI Lang 1.0 mode: live streaming `<Renderer>` over `unappLibrary` with `$var` reactive bindings,
 *   persisted Checklist/DraftEditor state, intra-canvas Secondary Screen navigation, safe read-only
 *   `Query(...)` tool provider, and `@ToAssistant` follow-up dispatch.
 */
export function OpenUICanvas({
  mode,
  program,
  markdown,
  title,
  paNote,
  initialState,
  isStreaming = false,
  onStateChange,
  onAskPa,
  onRegisterRouteController,
  getScrollTop,
  setScrollTop,
}: OpenUICanvasProps) {
  const [renderErrors, setRenderErrors] = useState<OpenUIError[]>([]);
  const stateRef = useRef<OpenUICanvasPersistedState>(
    initialState ? structuredClone(initialState) : {},
  );
  stateRef.current = initialState ? structuredClone(initialState) : stateRef.current;

  const toolProvider = useMemo(() => createUnAppToolProvider(), []);

  const meta = useMemo(
    () => (mode === "openui" && program ? extractOpenUIMeta(program) : undefined),
    [mode, program],
  );

  const handlePersistPatch = useCallback(
    (patch: Partial<OpenUICanvasPersistedState>) => {
      const merged: OpenUICanvasPersistedState = {
        ...stateRef.current,
        ...patch,
      };
      stateRef.current = merged;
      onStateChange?.(merged);
    },
    [onStateChange],
  );

  const handleRendererStateUpdate = useCallback(
    (rendererState: Record<string, unknown>) => {
      const merged: OpenUICanvasPersistedState = {
        ...rendererState,
        ...(stateRef.current.__checklists
          ? { __checklists: stateRef.current.__checklists }
          : {}),
        ...(stateRef.current.__drafts
          ? { __drafts: stateRef.current.__drafts }
          : {}),
        ...(stateRef.current.__activeScenario !== undefined
          ? { __activeScenario: stateRef.current.__activeScenario }
          : {}),
      };
      stateRef.current = merged;
      onStateChange?.(merged);
    },
    [onStateChange],
  );

  const handleAction = useCallback(
    (event: ActionEvent) => {
      if (event.type === "open_url") {
        const rawUrl = typeof event.params?.url === "string" ? event.params.url : "";
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            window.open(parsed.toString(), "_blank", "noopener,noreferrer");
          }
        } catch {
          /* ignore unsafe URL */
        }
        return;
      }
      const prompt =
        (typeof event.params?.message === "string" && event.params.message.trim()) ||
        (typeof event.params?.context === "string" && event.params.context.trim()) ||
        event.humanFriendlyMessage?.trim();
      if (!prompt) return;
      onAskPa?.(prompt, {
        ...(event.params ?? {}),
        ...(event.formState ? { formState: event.formState } : {}),
        openuiState: stateRef.current,
      });
    },
    [onAskPa],
  );

  // Layer 1 · Direct Narrative Markdown (Minimum Sufficient UI — zero artificial card/green box)
  if (mode === "markdown" || !program?.trim()) {
    const bodyText = markdown?.trim() || "";
    const showHeading =
      Boolean(title?.trim()) && !/^\s*#{1,2}\s+/.test(bodyText);
    return (
      <article
        className="ouiProseCanvas"
        data-openui-mode="markdown"
        data-streaming={isStreaming ? "true" : "false"}
      >
        {showHeading && <h1 className="ouiProseTitle">{title}</h1>}
        {bodyText ? (
          <SafeMarkdown text={bodyText} className="ouiProseBody" />
        ) : isStreaming ? (
          <div className="ouiStreamingPulse">
            {local("Thinking…", "正在思考…")}
          </div>
        ) : null}
        {!isStreaming && paNote && (
          <div className="ouiPaNoteStrip" data-openui-pa-note="true">
            <Sparkles size={14} className="ouiPaNoteIcon" />
            <span>{paNote}</span>
          </div>
        )}
      </article>
    );
  }

  // Fallback if completed OpenUI program had fatal parse failure with no root
  const fatalNoRoot =
    !isStreaming &&
    meta &&
    !meta.hasRoot &&
    renderErrors.some((e) => e.severity !== "warning");

  if (fatalNoRoot) {
    return (
      <article className="ouiProseCanvas" data-openui-mode="markdown-fallback">
        {title && <h1 className="ouiProseTitle">{title}</h1>}
        <SafeMarkdown text={markdown || program} className="ouiProseBody" />
      </article>
    );
  }

  return (
    <ErrorBoundary scope="openui-canvas">
      <OpenUICanvasProvider
        rootTitle={meta?.title || title || local("Overview", "总览")}
        initialMood={meta?.mood || "neutral"}
        persistedState={initialState}
        onPersistPatch={handlePersistPatch}
        onDispatchToAssistant={onAskPa}
        onRegisterRouteController={onRegisterRouteController}
        getScrollTop={getScrollTop}
        setScrollTop={setScrollTop}
      >
        <div
          className="ouiCanvasHost"
          data-openui-mode="openui"
          data-streaming={isStreaming ? "true" : "false"}
        >
          <Renderer
            response={program}
            library={unappLibrary}
            isStreaming={isStreaming}
            initialState={initialState}
            onStateUpdate={handleRendererStateUpdate}
            onAction={handleAction}
            toolProvider={toolProvider}
            onError={setRenderErrors}
            publishObservability={false}
          />
        </div>
      </OpenUICanvasProvider>
    </ErrorBoundary>
  );
}
