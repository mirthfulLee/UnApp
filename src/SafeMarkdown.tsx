import { useMemo, type ReactNode } from "react";
import {
  parseRichMarkdownBlocks,
  tokenizeRichInlineMarkdown,
} from "./safeMarkdownParser";
import "./safeMarkdown.css";

export { parseRichMarkdownBlocks, tokenizeRichInlineMarkdown };

/**
 * Pure declarative inline Markdown renderer (ZERO dangerouslySetInnerHTML / XSS):
 * Supports inline code, **bold** (including CJK punctuation adjacency and stray
 * whitespace before closing `**`), *italic*, ==highlight==, and safe http(s) links.
 */
function renderCodeInside(text: string): ReactNode {
  if (!text.includes("`")) return text;
  const parts = text.split(/(`[^`\n]{1,320}`)/g);
  return parts.map((part, idx) =>
    part.startsWith("`") && part.endsWith("`") && part.length >= 2 ? (
      <code key={idx} className="safeMdCode">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

export function renderRichInlineMarkdown(text: string): ReactNode[] {
  return tokenizeRichInlineMarkdown(text).map((tok, i) => {
    switch (tok.type) {
      case "code":
        return (
          <code key={i} className="safeMdCode">
            {tok.value}
          </code>
        );
      case "link":
        return (
          <a
            key={i}
            className="safeMdLink"
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tok.label}
          </a>
        );
      case "bold":
        return <strong key={i}>{renderCodeInside(tok.value)}</strong>;
      case "mark":
        return (
          <mark key={i} className="safeMdMark">
            {renderCodeInside(tok.value)}
          </mark>
        );
      case "italic":
        return <em key={i}>{renderCodeInside(tok.value)}</em>;
      default:
        return tok.value;
    }
  });
}

export function SafeMarkdown({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const blocks = useMemo(() => parseRichMarkdownBlocks(text), [text]);
  if (!blocks.length) return null;

  return (
    <div
      className={className ? `safeMd ${className}` : "safeMd"}
      data-safe-markdown="true"
    >
      {blocks.map((block, i) => {
        if (block.type === "heading") {
          const Tag =
            block.level === 1
              ? "h2"
              : block.level === 2
                ? "h3"
                : block.level === 3
                  ? "h4"
                  : "h5";
          return (
            <Tag key={i} className={`safeMdHead safeMdH${block.level}`}>
              {renderRichInlineMarkdown(block.text)}
            </Tag>
          );
        }
        if (block.type === "code") {
          return (
            <pre
              key={i}
              className="safeMdPre"
              data-code-lang={block.lang || "text"}
            >
              <code>{block.code}</code>
            </pre>
          );
        }
        if (block.type === "hr") {
          return <hr key={i} className="safeMdHr" />;
        }
        if (block.type === "quote") {
          return (
            <blockquote key={i} className="safeMdQuote">
              {block.lines.map((ln, j) => (
                <p key={j}>{renderRichInlineMarkdown(ln)}</p>
              ))}
            </blockquote>
          );
        }
        if (block.type === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag key={i} className="safeMdList">
              {block.items.map((item, j) => (
                <li key={j}>{renderRichInlineMarkdown(item)}</li>
              ))}
            </ListTag>
          );
        }
        if (block.type === "table") {
          return (
            <div key={i} className="safeMdTableWrap">
              <table className="safeMdTable">
                <thead>
                  <tr>
                    {block.headers.map((h, j) => (
                      <th key={j}>{renderRichInlineMarkdown(h)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {block.headers.map((_, cIdx) => (
                        <td key={cIdx}>
                          {renderRichInlineMarkdown(row[cIdx] ?? "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={i} className="safeMdPara">
            {block.lines.map((ln, j) => (
              <span key={j}>
                {j > 0 && <br />}
                {renderRichInlineMarkdown(ln)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}
