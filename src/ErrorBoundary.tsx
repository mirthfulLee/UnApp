import { Component, type ErrorInfo, type ReactNode } from "react";
import { local } from "./i18n";

type Props = {
  children: ReactNode;
  scope?: string;
  onReset?: () => void;
};

type State = {
  hasError: boolean;
  message: string;
};

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error ?? ""),
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(
      `[unapp] ErrorBoundary caught error${this.props.scope ? ` (${this.props.scope})` : ""}:`,
      error,
      info.componentStack,
    );
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: "" });
    if (this.props.onReset) {
      this.props.onReset();
    } else {
      window.location.reload();
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        role="alert"
        data-error-boundary={this.props.scope ?? "root"}
        style={{
          margin: "24px auto",
          maxWidth: 460,
          padding: "20px 22px",
          borderRadius: 14,
          border: "1px solid var(--edge, #d8e2df)",
          background: "var(--paper, #ffffff)",
          color: "var(--ink, #172624)",
          display: "grid",
          gap: 10,
          boxShadow: "0 8px 24px rgba(15, 23, 42, 0.08)",
        }}
      >
        <strong style={{ fontSize: 15 }}>
          {local("Something went wrong in this view", "该视图加载时遇到异常")}
        </strong>
        {this.state.message && (
          <small style={{ color: "var(--sub, #546662)", wordBreak: "break-word" }}>
            {this.state.message}
          </small>
        )}
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <button
            type="button"
            className="primary"
            data-error-boundary-reload=""
            onClick={this.handleReset}
          >
            {local("Reload view", "重新加载")}
          </button>
        </div>
      </div>
    );
  }
}
