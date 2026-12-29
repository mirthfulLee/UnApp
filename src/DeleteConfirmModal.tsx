import { useState } from "react";
import { local } from "./i18n";
import { Modal } from "./ui";

export type DeleteConfirmTarget =
  | { kind: "papp"; taskId: string; title: string }
  | { kind: "pa"; paId: string; name: string };

export function DeleteConfirmModal({
  target,
  onConfirm,
  close,
}: {
  target: DeleteConfirmTarget;
  onConfirm: () => void | Promise<void>;
  close: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);

  const title =
    target.kind === "papp"
      ? local(`Delete "${target.title}"?`, `删除「${target.title}」？`)
      : local(`Delete "${target.name}"?`, `删除「${target.name}」？`);

  const message =
    target.kind === "papp"
      ? local(
          "You can undo within 5 seconds after deleting.",
          "删除后可在 5 秒内撤销。",
        )
      : local(
          `This assistant and all of its items will be permanently removed.`,
          `「${target.name}」及其所有记录将被永久移除，此操作无法撤销。`,
        );

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onConfirm();
      close();
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={title}
      kind="deleteConfirmModal"
      presentation="confirm"
      close={close}
      contentProps={{
        "data-delete-confirm-modal": "",
        "data-delete-confirm-kind": target.kind,
      }}
    >
      <p className="deleteConfirmBody">{message}</p>
      <div className="actions deleteConfirmActions">
        <button
          type="button"
          className="secondary"
          data-delete-confirm-cancel=""
          disabled={submitting}
          onClick={close}
        >
          {local("Cancel", "取消")}
        </button>
        <button
          type="button"
          className="danger"
          data-delete-confirm-submit=""
          disabled={submitting}
          onClick={() => void handleConfirm()}
        >
          {local("Delete", "删除")}
        </button>
      </div>
    </Modal>
  );
}
