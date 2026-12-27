import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Check, MessageCircle, X } from "lucide-react";
import { getLanguage, local } from "./i18n";
import type { PAQuestion } from "./protocol";
import {
  PA_OTHER_OPTION_ID,
  createInitialPaQuestionDrafts,
  formatPaQuestionAnswersMessage,
  hasMissingOtherText,
  isPaQuestionDraftValid,
  markPaQuestionsAnswered,
  togglePaQuestionOption,
  type PaQuestionDraftMap,
} from "./paQuestions";
import {
  computePopoverPosition,
  type PopoverGeometry,
} from "./popoverPosition";
import "./paQuestionPopover.css";

export function PaCompanionNote({
  note,
  paAvatar,
  onDismiss,
}: {
  note: string;
  paAvatar?: { src: string; name: string };
  onDismiss: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const cleanNote = note.trim();
  if (!cleanNote) return null;

  const fallbackInitial = (paAvatar?.name?.trim()[0] || "P").toUpperCase();

  return (
    <div
      className="paCompanionNote"
      data-pa-companion-note="true"
      role="note"
      aria-label={local("PA companion note", "PA 贴心附言")}
    >
      <span className="paCompanionAvatar" aria-hidden="true">
        {paAvatar?.src && !imgFailed ? (
          <img
            src={paAvatar.src}
            alt=""
            className="paCompanionAvatarImg"
            data-pa-companion-avatar="true"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <span className="paCompanionAvatarFallback">{fallbackInitial}</span>
        )}
      </span>
      <span className="paCompanionText" title={cleanNote}>
        {cleanNote}
      </span>
      <button
        type="button"
        className="paCompanionDismiss"
        data-pa-companion-dismiss=""
        aria-label={local("Dismiss note", "关闭附言")}
        title={local("Dismiss", "关闭")}
        onClick={onDismiss}
      >
        <X size={12.5} />
      </button>
    </div>
  );
}

export function PaQuestionBar({
  taskId,
  allQuestions,
  onConfirm,
  onDismiss,
}: {
  taskId: string;
  allQuestions: readonly PAQuestion[];
  onConfirm: (message: string, updatedQuestions: PAQuestion[]) => void;
  onDismiss: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draftsByTask, setDraftsByTask] = useState<
    Record<string, PaQuestionDraftMap>
  >({});
  const triggerRef = useRef<HTMLButtonElement>(null);

  const pendingQuestions = useMemo(
    () =>
      allQuestions.filter(
        (item) => item.status !== "answered" && item.status !== "dismissed",
      ),
    [allQuestions],
  );

  useEffect(() => {
    setOpen(false);
  }, [taskId, pendingQuestions.length]);

  if (pendingQuestions.length === 0) return null;

  const clearTaskDraft = () => {
    setDraftsByTask((prev) => {
      if (!(taskId in prev)) return prev;
      const copy = { ...prev };
      delete copy[taskId];
      return copy;
    });
  };

  const handleDismiss = () => {
    setOpen(false);
    clearTaskDraft();
    onDismiss();
  };

  const handleConfirm = (message: string, updatedQuestions: PAQuestion[]) => {
    setOpen(false);
    clearTaskDraft();
    onConfirm(message, updatedQuestions);
  };

  return (
    <div
      className="paQuestionPill"
      data-pa-question-pill=""
      data-pa-question-count={String(pendingQuestions.length)}
    >
      <button
        ref={triggerRef}
        type="button"
        className={"paQuestionPillMain" + (open ? " open" : "")}
        data-pa-question-trigger=""
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MessageCircle size={14} className="paQuestionPillIcon" />
        <span
          className="paQuestionPillText"
          title={
            pendingQuestions.length === 1
              ? pendingQuestions[0].prompt
              : undefined
          }
        >
          {pendingQuestions.length === 1
            ? local(
                `PA asks: ${pendingQuestions[0].prompt}`,
                `PA 想确认：${pendingQuestions[0].prompt}`,
              )
            : local(
                `PA has ${pendingQuestions.length} quick questions to tailor this PApp`,
                `PA 有 ${pendingQuestions.length} 个小问题可帮你进一步贴合需求`,
              )}
        </span>
        <span className="paQuestionPillCta">
          {pendingQuestions.length === 1
            ? local("Choose", "选择偏好")
            : local(`Review (${pendingQuestions.length})`, "点击查看")}
        </span>
      </button>
      <button
        type="button"
        className="paQuestionPillDismiss"
        data-pa-question-dismiss-pill=""
        aria-label={local("Dismiss questions", "暂不回答")}
        title={local("Dismiss", "暂不回答")}
        onClick={handleDismiss}
      >
        <X size={13} />
      </button>
      {open && (
        <PaQuestionPopover
          triggerRef={triggerRef}
          allQuestions={allQuestions}
          pendingQuestions={pendingQuestions}
          drafts={draftsByTask[taskId] ?? {}}
          onDraftsChange={(nextDrafts) =>
            setDraftsByTask((prev) => ({
              ...prev,
              [taskId]: nextDrafts,
            }))
          }
          onConfirm={handleConfirm}
          onDismiss={handleDismiss}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export function PaQuestionPopover({
  triggerRef,
  allQuestions,
  pendingQuestions,
  drafts,
  onDraftsChange,
  onConfirm,
  onDismiss,
  onClose,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  allQuestions: readonly PAQuestion[];
  pendingQuestions: readonly PAQuestion[];
  drafts: PaQuestionDraftMap;
  onDraftsChange: (next: PaQuestionDraftMap) => void;
  onConfirm: (message: string, updatedQuestions: PAQuestion[]) => void;
  onDismiss: () => void;
  onClose: () => void;
}) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const otherInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const activeDrafts = useMemo(
    () => createInitialPaQuestionDrafts(pendingQuestions, drafts),
    [pendingQuestions, drafts],
  );

  const [pos, setPos] = useState<PopoverGeometry | null>(() => {
    if (!triggerRef.current || typeof window === "undefined") return null;
    return computePopoverPosition({
      triggerRect: triggerRef.current.getBoundingClientRect(),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      desiredHeight: 360,
      preferredWidth: 440,
      maxCapHeight: 520,
      preferredPlacement: "top",
    });
  });

  const updatePos = useCallback(() => {
    const trEl = triggerRef.current;
    if (!trEl) return;
    const measuredH = popoverRef.current
      ? Math.max(popoverRef.current.scrollHeight + 2, 180)
      : 360;
    setPos(
      computePopoverPosition({
        triggerRect: trEl.getBoundingClientRect(),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        desiredHeight: measuredH,
        preferredWidth: 440,
        maxCapHeight: 520,
        preferredPlacement: "top",
      }),
    );
  }, [triggerRef]);

  useLayoutEffect(() => {
    updatePos();
  }, [updatePos, pendingQuestions.length, activeDrafts]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        !target ||
        triggerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      onClose();
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (composingRef.current || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose, triggerRef, updatePos]);

  const canSubmit = isPaQuestionDraftValid(pendingQuestions, activeDrafts);
  const missingOther = hasMissingOtherText(pendingQuestions, activeDrafts);

  const handleToggleOption = (q: PAQuestion, optionId: string) => {
    const prevDraft = activeDrafts[q.id];
    const nextDraft = togglePaQuestionOption(q, prevDraft, optionId);
    const nextMap: PaQuestionDraftMap = {
      ...activeDrafts,
      [q.id]: nextDraft,
    };
    onDraftsChange(nextMap);
    if (
      optionId === PA_OTHER_OPTION_ID &&
      nextDraft.selectedIds.includes(PA_OTHER_OPTION_ID)
    ) {
      requestAnimationFrame(() => {
        otherInputRefs.current[q.id]?.focus();
      });
    }
  };

  const handleOtherTextChange = (qId: string, value: string) => {
    const prevDraft = activeDrafts[qId] ?? {
      selectedIds: [PA_OTHER_OPTION_ID],
      otherText: "",
    };
    const nextIds = prevDraft.selectedIds.includes(PA_OTHER_OPTION_ID)
      ? prevDraft.selectedIds
      : [...prevDraft.selectedIds, PA_OTHER_OPTION_ID];
    onDraftsChange({
      ...activeDrafts,
      [qId]: {
        selectedIds: nextIds,
        otherText: value,
      },
    });
  };

  const handleConfirm = () => {
    if (!canSubmit) return;
    const currentLang = getLanguage();
    const updatedQuestions = markPaQuestionsAnswered(
      allQuestions,
      pendingQuestions,
      activeDrafts,
      currentLang,
    );
    const message = formatPaQuestionAnswersMessage(
      pendingQuestions,
      activeDrafts,
      currentLang,
    );
    if (!message) return;
    onConfirm(message, updatedQuestions);
  };

  const handleOtherKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (
      composingRef.current ||
      e.nativeEvent.isComposing ||
      e.nativeEvent.keyCode === 229
    ) {
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat && canSubmit) {
        handleConfirm();
      }
    }
  };

  if (typeof document === "undefined") return null;

  const style: React.CSSProperties = pos
    ? {
        position: "fixed",
        left: `${pos.left}px`,
        width: `${pos.width}px`,
        maxHeight: `${pos.maxHeight}px`,
        top: pos.top !== undefined ? `${pos.top}px` : "auto",
        bottom: pos.bottom !== undefined ? `${pos.bottom}px` : "auto",
      }
    : { position: "fixed", visibility: "hidden" };

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={local("Quick preferences", "补充确认")}
      className="paQuestionPopover"
      data-pa-question-popover=""
      style={style}
    >
      <div className="paQHead">
        <div className="paQHeadTitle">
          <MessageCircle size={15} className="paQHeadIcon" />
          <span>{local("Quick preferences", "补充确认")}</span>
          {pendingQuestions.length > 1 && (
            <span className="paQHeadCount">{pendingQuestions.length}</span>
          )}
        </div>
        <button
          type="button"
          className="paQCloseBtn"
          data-pa-question-close=""
          aria-label={local("Hide for now", "先收起")}
          title={local("Hide for now", "先收起")}
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>

      <div className="paQList">
        {pendingQuestions.map((q) => {
          const draft = activeDrafts[q.id] ?? {
            selectedIds: [],
            otherText: "",
          };
          const isOtherSelected = draft.selectedIds.includes(PA_OTHER_OPTION_ID);
          return (
            <section
              key={q.id}
              className="paQItem"
              data-pa-question-item={q.id}
            >
              <div className="paQPromptRow">
                <h3 className="paQPrompt">{q.prompt}</h3>
                {q.multiSelect && (
                  <span className="paQMultiBadge" data-pa-multi-badge="">
                    {local("Multi-select", "可多选")}
                  </span>
                )}
              </div>
              <div
                className="paQOptions"
                role="group"
                aria-label={q.prompt}
              >
                {q.options.map((opt) => {
                  const isSelected = draft.selectedIds.includes(opt.id);
                  const isRecommended = opt.id === q.recommendedOptionId;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={
                        "paQOption" + (isSelected ? " selected" : "")
                      }
                      aria-pressed={isSelected}
                      data-pa-question-option={opt.id}
                      data-recommended={isRecommended ? "true" : undefined}
                      onClick={() => handleToggleOption(q, opt.id)}
                    >
                      <span
                        className={
                          "paQIndicator" +
                          (q.multiSelect ? " multi" : " single") +
                          (isSelected ? " checked" : "")
                        }
                        aria-hidden="true"
                      >
                        {isSelected && <Check size={11} strokeWidth={2.8} />}
                      </span>
                      <span className="paQOptionBody">
                        <span className="paQOptionTop">
                          <span className="paQOptionLabel">{opt.label}</span>
                          {isRecommended && (
                            <span
                              className="paQRecBadge"
                              data-pa-recommended-badge=""
                            >
                              {local("Recommended", "推荐")}
                            </span>
                          )}
                        </span>
                        {opt.description && (
                          <span className="paQOptionDesc">
                            {opt.description}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  className={
                    "paQOption paQOtherOption" +
                    (isOtherSelected ? " selected" : "")
                  }
                  aria-pressed={isOtherSelected}
                  data-pa-question-option={PA_OTHER_OPTION_ID}
                  data-pa-other-option={q.id}
                  onClick={() => handleToggleOption(q, PA_OTHER_OPTION_ID)}
                >
                  <span
                    className={
                      "paQIndicator" +
                      (q.multiSelect ? " multi" : " single") +
                      (isOtherSelected ? " checked" : "")
                    }
                    aria-hidden="true"
                  >
                    {isOtherSelected && <Check size={11} strokeWidth={2.8} />}
                  </span>
                  <span className="paQOptionBody">
                    <span className="paQOptionTop">
                      <span className="paQOptionLabel">
                        {local("Other…", "其他…")}
                      </span>
                    </span>
                  </span>
                </button>
              </div>

              {isOtherSelected && (
                <div className="paQOtherInputWrap">
                  <input
                    ref={(el) => {
                      otherInputRefs.current[q.id] = el;
                    }}
                    type="text"
                    className="paQOtherInput"
                    data-pa-other-input={q.id}
                    value={draft.otherText}
                    maxLength={120}
                    autoComplete="off"
                    placeholder={local(
                      "Type your custom preference…",
                      "输入你的其他要求…",
                    )}
                    aria-label={local(
                      "Custom preference",
                      "输入你的其他要求",
                    )}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      composingRef.current = false;
                    }}
                    onChange={(e) => handleOtherTextChange(q.id, e.target.value)}
                    onKeyDown={handleOtherKeyDown}
                  />
                </div>
              )}
            </section>
          );
        })}
      </div>

      <div className="paQFooter">
        {missingOther && (
          <span className="paQValidation" data-pa-question-validation="">
            {local(
              "Please enter your custom preference",
              "请输入你的其他要求",
            )}
          </span>
        )}
        <div className="paQFooterActions">
          <button
            type="button"
            className="paQDismissBtn"
            data-pa-question-dismiss=""
            onClick={onDismiss}
          >
            {local("Dismiss", "暂不回答")}
          </button>
          <button
            type="button"
            className="paQSubmitBtn"
            data-pa-question-submit=""
            disabled={!canSubmit}
            onClick={handleConfirm}
          >
            {local("Confirm & update", "确认并更新")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
