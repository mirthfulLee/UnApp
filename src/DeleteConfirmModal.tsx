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
      ? local("Delete PApp", "删除此 PApp")
      : local("Delete PA", "删除此 PA");

  const message =
    target.kind === "papp"
      ? local(
          `Delete "${target.title}"? This PApp will be permanently removed.`,
          `确认删除「${target.title}」？删除后将无法恢复。`,
        )
      : local(
          `Delete "${target.name}" and all of its PApps? This PA and its data will be permanently removed.`,
          `确认删除「${target.name}」及其所有 PApp？删除后将无法恢复。`,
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
