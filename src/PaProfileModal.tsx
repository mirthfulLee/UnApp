import { useRef, useState } from "react";
import { Check, Trash2, Upload, Users } from "lucide-react";
import {
  PA_AVATARS,
  PA_PRESET_TEMPLATES,
  avatarLabel,
  compressAvatarImageFile,
  localizedPaPreset,
  resolveProfileAvatar,
  type PaAvatarId,
} from "./avatars";
import { local } from "./i18n";
import {
  currentId,
  deleteProfile,
  saveProfile,
  switchTo,
  type Profile,
} from "./identity";
import { storageController } from "./storage/index";
import { Modal } from "./ui";
import "./paModal.css";

function pickFirstUnusedAvatar(profiles: Profile[]): PaAvatarId {
  const used = new Set(
    profiles.map((p, idx) => resolveProfileAvatar(p, idx).id).filter(Boolean),
  );
  const unused = PA_AVATARS.find((a) => !used.has(a.id));
  return unused?.id ?? PA_AVATARS[profiles.length % PA_AVATARS.length].id;
}

function uniquePresetName(base: string, profiles: Profile[]): string {
  const taken = new Set(profiles.map((p) => p.name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i <= 32; i++) {
    const candidate = `${base} ${i}`.slice(0, 24);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base.slice(0, 24);
}

export function PaProfileModal({
  mode,
  profiles,
  currentProfile,
  canSwitch,
  hasMultiPa,
  onOpenTeam,
  close,
}: {
  mode: "create" | "edit";
  profiles: Profile[];
  currentProfile: Profile;
  canSwitch: boolean;
  hasMultiPa: boolean;
  onOpenTeam?: () => void;
  close: () => void;
}) {
  const isCreate = mode === "create";
  const initialAvatar = isCreate
    ? pickFirstUnusedAvatar(profiles)
    : (currentProfile.avatar ??
        resolveProfileAvatar(
          currentProfile,
          profiles.findIndex((p) => p.id === currentProfile.id),
        ).id ??
        PA_AVATARS[0].id);

  const [avatar, setAvatar] = useState<string>(initialAvatar);
  const [name, setName] = useState<string>(isCreate ? "" : currentProfile.name);
  const [role, setRole] = useState<string>(
    isCreate ? "" : currentProfile.role,
  );
  const [activePresetId, setActivePresetId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const isCustomAvatar = avatar.startsWith("data:image/");
  const canDelete = !isCreate && profiles.length > 1;

  const applyPreset = (templateId: (typeof PA_PRESET_TEMPLATES)[number]["id"]) => {
    const tpl = PA_PRESET_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    const loc = localizedPaPreset(tpl);
    setActivePresetId(tpl.id);
    setAvatar(loc.avatar);
    setName(uniquePresetName(loc.name, profiles));
    setRole(loc.role);
    setError("");
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      const dataUrl = await compressAvatarImageFile(file);
      setAvatar(dataUrl);
      setActivePresetId("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local(
              "Could not read image. Try a JPG, PNG, or WebP picture.",
              "无法读取图片，请换一张 JPG、PNG 或 WebP 图片。",
            ),
      );
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(local("Please enter a name for this assistant.", "请先给助手起个名字。"));
      return;
    }
    const trimmedRole =
      role.trim() || local("Personal assistant", "个人日常助手");

    setSaving(true);
    setError("");
    try {
      if (isCreate) {
        const nextProfile: Profile = {
          id: crypto.randomUUID(),
          name: trimmedName,
          role: trimmedRole,
          avatar,
        };
        await saveProfile(nextProfile);
        close();
        if (canSwitch) {
          switchTo(nextProfile.id);
        }
      } else {
        const updated: Profile = {
          ...currentProfile,
          name: trimmedName,
          role: trimmedRole,
          avatar,
        };
        await saveProfile(updated, currentProfile);
        close();
      }
    } catch (err) {
      setError(
        err instanceof Error && err.name === "Error"
          ? err.message
          : local(
              "Could not save. Use letters, numbers, spaces, _ or - (max 24 chars).",
              "无法保存，名称请使用中英文、数字、空格、_ 或 -（最多 24 字）。",
            ),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!canDelete) return;
    setSaving(true);
    setError("");
    try {
      const idx = profiles.findIndex((p) => p.id === currentProfile.id);
      const fallback =
        profiles[idx + 1] ??
        profiles[idx - 1] ??
        profiles.find((p) => p.id !== currentProfile.id);
      await storageController.deletePaWorkspace(currentProfile.id);
      await deleteProfile(currentProfile.id);
      close();
      if (currentProfile.id === currentId && fallback) {
        switchTo(fallback.id);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Could not delete this assistant.", "无法删除当前助手。"),
      );
      setSaving(false);
    }
  };

  return (
    <Modal
      title={
        isCreate
          ? local("New Assistant", "新建助手")
          : local("Edit Assistant", "编辑当前助手")
      }
      kind="paModal"
      close={close}
      contentProps={{
        "data-pa-modal": mode,
      }}
    >
      <form className="paModalForm" onSubmit={(e) => void handleSubmit(e)}>
        {isCreate && (
          <div className="paPresetSection">
            <span className="paFieldLabel">
              {local("Quick start", "一键场景")}
            </span>
            <div className="paPresetChips" data-pa-presets="">
              {PA_PRESET_TEMPLATES.map((tpl) => {
                const loc = localizedPaPreset(tpl);
                const av = PA_AVATARS.find((a) => a.id === tpl.avatar);
                const selected = activePresetId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    className={"paPresetChip" + (selected ? " active" : "")}
                    data-pa-preset={tpl.id}
                    aria-pressed={selected}
                    onClick={() => applyPreset(tpl.id)}
                  >
                    {av && (
                      <img
                        src={av.src}
                        alt=""
                        width={20}
                        height={20}
                        className="paPresetThumb"
                      />
                    )}
                    <span>{loc.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="paAvatarSection">
          <div className="paAvatarHeader">
            <span className="paFieldLabel">
              {local("Choose an avatar", "选一个头像")}
            </span>
            <button
              type="button"
              className="paUploadBtn"
              disabled={uploading || saving}
              data-pa-upload-avatar=""
              onClick={() => fileRef.current?.click()}
            >
              <Upload size={13} />
              <span>
                {uploading
                  ? local("Compressing…", "压缩中…")
                  : local("Upload image", "上传自定义图片")}
              </span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              hidden
              data-pa-upload-input=""
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                void handleUpload(f);
              }}
            />
          </div>

          <div className="paAvatarGrid" data-pa-avatar-grid="">
            {isCustomAvatar && (
              <button
                type="button"
                className="paAvatarTile active"
                aria-pressed="true"
                data-pa-avatar-option="custom"
                title={local("Custom photo", "自定义头像")}
                onClick={() => setAvatar(avatar)}
              >
                <img src={avatar} alt={local("Custom photo", "自定义头像")} />
                <span className="paAvatarCheck" aria-hidden="true">
                  <Check size={12} />
                </span>
              </button>
            )}
            {PA_AVATARS.map((opt) => {
              const selected = avatar === opt.id;
              const label = avatarLabel(opt);
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={"paAvatarTile" + (selected ? " active" : "")}
                  aria-pressed={selected}
                  aria-label={label}
                  title={label}
                  data-pa-avatar-option={opt.id}
                  onClick={() => setAvatar(opt.id)}
                >
                  <img src={opt.src} alt={label} />
                  {selected && (
                    <span className="paAvatarCheck" aria-hidden="true">
                      <Check size={12} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <label className="paField">
          <span className="paFieldLabel">{local("Name", "名称")}</span>
          <input
            className="field"
            autoFocus
            required
            maxLength={24}
            value={name}
            data-pa-name-input=""
            placeholder={local("e.g. Travel Planner", "例如：出行规划")}
            onChange={(e) => {
              setName(e.target.value);
              setError("");
            }}
          />
        </label>

        <label className="paField">
          <span className="paFieldLabel">
            {local("What should it help you with? (optional)", "希望它主要帮你做什么？（可选）")}
          </span>
          <input
            className="field"
            maxLength={96}
            value={role}
            data-pa-role-input=""
            placeholder={local(
              "e.g. Organize trips, budgets, and packing checklists",
              "例如：帮我规划行程路线、打包清单与出行预算",
            )}
            onChange={(e) => {
              setRole(e.target.value);
              setError("");
            }}
          />
        </label>

        {error && (
          <p className="paModalError" role="alert" data-pa-modal-error="">
            {error}
          </p>
        )}

        <div className="paModalFooter">
          {!isCreate && hasMultiPa && profiles.length > 1 && onOpenTeam && (
            <button
              type="button"
              className="secondary paTeamLink"
              onClick={() => {
                close();
                onOpenTeam();
              }}
            >
              <Users size={14} />
              <span>{local("Inbox", "助手协作")}</span>
            </button>
          )}
          <div className="paModalBtns">
            <button type="button" className="secondary" onClick={close}>
              {local("Cancel", "取消")}
            </button>
            <button
              type="submit"
              className="primary"
              disabled={saving || uploading || !name.trim()}
              data-pa-submit=""
            >
              {isCreate
                ? local("Create", "创建")
                : local("Save", "保存")}
            </button>
          </div>
        </div>

        {canDelete && (
          <div className="paDangerZone">
            {!confirmDelete ? (
              <button
                type="button"
                className="paDeleteTrigger"
                disabled={saving}
                data-pa-delete-btn=""
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={14} />
                <span>{local("Delete this assistant", "删除当前助手")}</span>
              </button>
            ) : (
              <div className="paDeleteConfirm">
                <span>
                  {local(
                    `Delete "${currentProfile.name}"?`,
                    `确认删除「${currentProfile.name}」？`,
                  )}
                </span>
                <div className="paModalBtns">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setConfirmDelete(false)}
                  >
                    {local("Keep", "保留")}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={saving}
                    data-pa-delete-confirm=""
                    onClick={() => void handleDelete()}
                  >
                    {local("Confirm delete", "确认删除")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}
