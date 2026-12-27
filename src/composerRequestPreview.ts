export type ComposerRequestPreview = {
  /** Single-line collapsed summary for the inline progress or queue row. */
  inlineText: string;
  /** Complete, untruncated original request preserving all line breaks and bullets. */
  fullText: string;
};

export type ComposerAttachmentRef = {
  name: string;
};

/**
 * Formats a user's submitted or queued composer request into:
 * - `inlineText`: clean single-line preview (collapsing line breaks & repeated spaces)
 *   with ZERO redundant `{AgentLabel} · {SurfaceTitle} · {StageLabel}` prefixes.
 * - `fullText`: complete, untruncated original prompt preserving every line break
 *   and list bullet for the instant hover/focus preview popover.
 *
 * Falls back cleanly to attachment filenames only when the submitted text is empty.
 */
export function formatComposerRequestPreview(input: {
  text?: string | null;
  attachments?: ReadonlyArray<ComposerAttachmentRef>;
  attachmentSummary?: string;
  lang?: "en" | "zh";
}): ComposerRequestPreview {
  const normalizedText = (input.text ?? "").replace(/\r\n?/g, "\n").trim();
  if (normalizedText) {
    return {
      inlineText: normalizedText.replace(/\s+/g, " ").trim(),
      fullText: normalizedText,
    };
  }

  const names = (input.attachments ?? [])
    .map((item) => item.name.trim())
    .filter(Boolean);
  if (names.length > 0) {
    const isZh = input.lang === "zh";
    const prefix = isZh
      ? "附件："
      : names.length > 1
        ? "Attachments: "
        : "Attachment: ";
    const separator = isZh ? "、" : ", ";
    const inlineText = `${prefix}${names.join(separator)}`;
    const fullText =
      names.length > 1
        ? `${prefix}\n${names.map((n) => `- ${n}`).join("\n")}`
        : `${prefix}${names[0]}`;
    return { inlineText, fullText };
  }

  const normalizedSummary = (input.attachmentSummary ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (normalizedSummary) {
    return {
      inlineText: normalizedSummary.replace(/\s+/g, " ").trim(),
      fullText: normalizedSummary,
    };
  }

  return { inlineText: "", fullText: "" };
}
