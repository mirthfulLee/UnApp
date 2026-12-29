import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import {
  BookOpen,
  Briefcase,
  Check,
  Code2,
  Compass,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import {
  PA_AVATARS,
  avatarLabel,
  compressAvatarImageFile,
  resolveProfileAvatar,
} from "../../avatars";
import { getLanguage, subscribeLanguage, type Language } from "../../i18n";
import {
  currentId,
  deleteProfile,
  saveProfile,
  switchTo,
} from "../../identity";
import { storageController } from "../../storage/index";
import { Modal } from "../../ui";
import {
  DEFAULT_PA_PRESET_CARDS,
  PA_PRESET_CATEGORIES,
  applyPresetSelection,
  applyResetToDefaults,
  buildResetToDefaultsPayload,
  buildSubmitPayload,
  countPresetsByCategory,
  createInitialFormState,
  fetchPaPresetCatalog,
  filterPresetCards,
  isFormCustomizedFromPreset,
  localizePresetCard,
  normalizeServerPresetList,
  presetUiText,
  rememberProfilePresetId,
  switchToBlankCustom,
  updateFormField,
  type PaPresetCard,
  type PaPresetFilterTab,
  type PaPresetFormState,
  type PaPresetResetPayload,
  type PaPresetSubmitPayload,
  type PaProfileWithPreset,
  type RawPaPresetInput,
} from "./paPresetCatalogView";
import {
  deleteAssistantOnServer,
  fetchAssistantOriginPreset,
  resetAssistantOnServer,
  seedAssistantOnServer,
} from "./paPresetClient";
import "./paPresetPicker.css";

export type PaPresetPickerModalProps = {
  mode: "create" | "edit";
  profiles: PaProfileWithPreset[];
  currentProfile: PaProfileWithPreset;
  canSwitch: boolean;
  hasMultiPa: boolean;
  onOpenTeam?: () => void;
  close: () => void;
  /** Optional server-provided preset list; skips auto-fetch when passed. */
  presets?: readonly RawPaPresetInput[];
  /** Optional API endpoint to hydrate presets from (default "/api/pa-presets"). Pass null to disable. */
  presetsEndpoint?: string | null;
  /** Optional originating preset ID for edit mode when not already attached to currentProfile. */
  initialPresetId?: string | null;
  /** Optional submit callback receiving both strict Profile and presetId metadata. */
  onSubmitProfile?: (payload: PaPresetSubmitPayload) => Promise<void> | void;
  /** Optional callback triggered after confirming "Reset to role defaults" in edit mode. */
  onResetToPresetDefaults?: (
    payload: PaPresetResetPayload,
  ) => Promise<void> | void;
  /** Optional fetch implementation override (for offline/unit testing). */
  fetchImpl?: typeof fetch;
  /** Optional language override ("en" | "zh"). Defaults to active UI language. */
  lang?: Language;
};

function CategoryIcon({ id }: { id: PaPresetFilterTab }) {
  switch (id) {
    case "development":
      return <Code2 aria-hidden="true" />;
    case "office":
      return <Briefcase aria-hidden="true" />;
    case "travel-life":
      return <Compass aria-hidden="true" />;
    case "research-content":
      return <BookOpen aria-hidden="true" />;
    case "all":
    default:
      return <Sparkles aria-hidden="true" />;
  }
}

export function PaPresetPickerModal({
  mode,
  profiles,
  currentProfile,
  canSwitch,
  hasMultiPa,
  onOpenTeam,
  close,
  presets: presetsProp,
  presetsEndpoint = "/api/pa-presets",
  initialPresetId,
  onSubmitProfile,
  onResetToPresetDefaults,
  fetchImpl,
  lang: langOverride,
}: PaPresetPickerModalProps) {
  const isCreate = mode === "create";
  const [detectedLang, setDetectedLang] = useState<Language>(() =>
    getLanguage(),
  );
  useEffect(() => {
    if (langOverride) return;
    return subscribeLanguage(() => setDetectedLang(getLanguage()));
  }, [langOverride]);
  const activeLang: Language = langOverride ?? detectedLang;

  const [catalog, setCatalog] = useState<readonly PaPresetCard[]>(() =>
    presetsProp
      ? normalizeServerPresetList(presetsProp, DEFAULT_PA_PRESET_CARDS)
      : DEFAULT_PA_PRESET_CARDS,
  );

  useEffect(() => {
    if (presetsProp) {
      setCatalog(
        normalizeServerPresetList(presetsProp, DEFAULT_PA_PRESET_CARDS),
      );
      return;
    }
    if (!presetsEndpoint) return;
    const ac = new AbortController();
    void fetchPaPresetCatalog({
      endpoint: presetsEndpoint,
      fetchImpl,
      signal: ac.signal,
    }).then((result) => {
      if (!ac.signal.aborted && result.source === "server") {
        setCatalog(result.presets);
      }
    });
    return () => ac.abort();
  }, [presetsProp, presetsEndpoint, fetchImpl]);

  const [form, setForm] = useState<PaPresetFormState>(() =>
    createInitialFormState({
      mode,
      profiles,
      currentProfile,
      presets: catalog,
      initialPresetId,
      lang: activeLang,
    }),
  );

  useEffect(() => {
    if (isCreate || form.originPresetId || !presetsEndpoint) return;
    const ac = new AbortController();
    void fetchAssistantOriginPreset(currentProfile.id, ac.signal).then(
      (serverPresetId) => {
        if (!ac.signal.aborted && serverPresetId) {
          rememberProfilePresetId(currentProfile.id, serverPresetId);
          setForm((prev) =>
            prev.originPresetId
              ? prev
              : {
                  ...prev,
                  originPresetId: serverPresetId,
                  selectedPresetId: serverPresetId,
                  isBlankCustom: false,
                },
          );
        }
      },
    );
    return () => ac.abort();
  }, [isCreate, currentProfile.id, form.originPresetId, presetsEndpoint]);

  const [avatarPickerOpen, setAvatarPickerOpen] = useState(!isCreate);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetNotice, setResetNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const categoryCounts = useMemo(
    () => countPresetsByCategory(catalog),
    [catalog],
  );
  const visibleCards = useMemo(
    () =>
      filterPresetCards(catalog, form.selectedCategory).map((card) =>
        localizePresetCard(card, activeLang),
      ),
    [catalog, form.selectedCategory, activeLang],
  );

  const selectedCard = useMemo(() => {
    if (!form.selectedPresetId) return null;
    const found = catalog.find((item) => item.id === form.selectedPresetId);
    return found ? localizePresetCard(found, activeLang) : null;
  }, [catalog, form.selectedPresetId, activeLang]);

  const originCard = useMemo(() => {
    if (!form.originPresetId) return null;
    const found = catalog.find((item) => item.id === form.originPresetId);
    return found ? localizePresetCard(found, activeLang) : null;
  }, [catalog, form.originPresetId, activeLang]);

  const resolvedPreviewAvatar = useMemo(
    () =>
      resolveProfileAvatar(
        { id: isCreate ? "preview" : currentProfile.id, avatar: form.avatar },
        0,
      ),
    [isCreate, currentProfile.id, form.avatar],
  );
  const isCustomAvatar = form.avatar.startsWith("data:image/");
  const canDelete = !isCreate && profiles.length > 1;
  const customized = isFormCustomizedFromPreset(form);

  const handleSelectPreset = (presetId: string) => {
    setForm((prev) =>
      applyPresetSelection(prev, presetId, {
        presets: catalog,
        profiles,
        ignoreProfileId: isCreate ? undefined : currentProfile.id,
        lang: activeLang,
      }),
    );
    setError("");
    setResetNotice("");
  };

  const handleChooseBlank = () => {
    setForm((prev) => switchToBlankCustom(prev, { profiles }));
    setAvatarPickerOpen(true);
    setError("");
    setResetNotice("");
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      const dataUrl = await compressAvatarImageFile(file);
      setForm((prev) => updateFormField(prev, "avatar", dataUrl));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : presetUiText("errImageRead", activeLang),
      );
    } finally {
      setUploading(false);
    }
  };

  const handleConfirmReset = async () => {
    if (!form.originPresetId) return;
    const payload = buildResetToDefaultsPayload({
      currentProfile,
      presetId: form.originPresetId,
      presets: catalog,
      profiles,
      lang: activeLang,
    });
    if (!payload) return;
    setSaving(true);
    setError("");
    try {
      if (onResetToPresetDefaults) {
        await onResetToPresetDefaults(payload);
      } else {
        await resetAssistantOnServer(payload, activeLang);
      }
      setForm((prev) => applyResetToDefaults(prev, payload));
      setConfirmReset(false);
      setResetNotice(presetUiText("resetDoneNotice", activeLang));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : presetUiText("errNameInvalid", activeLang),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const built = buildSubmitPayload(form, {
      currentProfile,
      lang: activeLang,
    });
    if (!built.ok) {
      setError(built.error);
      return;
    }

    setSaving(true);
    setError("");
    try {
      if (onSubmitProfile) {
        await onSubmitProfile(built.payload);
      } else {
        await saveProfile(built.payload.profile, built.payload.previousProfile);
        rememberProfilePresetId(
          built.payload.profile.id,
          built.payload.presetId,
        );
        if (isCreate) {
          await seedAssistantOnServer(built.payload, activeLang);
        }
      }
      close();
      if (isCreate && canSwitch && !onSubmitProfile) {
        switchTo(built.payload.profile.id);
      }
    } catch (err) {
      setError(
        err instanceof Error && err.name === "Error"
          ? err.message
          : presetUiText("errNameInvalid", activeLang),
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
      await deleteAssistantOnServer(currentProfile.id);
      await deleteProfile(currentProfile.id);
      rememberProfilePresetId(currentProfile.id, null);
      close();
      if (currentProfile.id === currentId && fallback) {
        switchTo(fallback.id);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : presetUiText("errDeleteFailed", activeLang),
      );
      setSaving(false);
    }
  };

  const renderAvatarControls = () => (
    <div className="paPresetField">
      <div className="paPresetAvatarRow">
        <div className="paPresetAvatarPreview">
          <img
            src={resolvedPreviewAvatar.src}
            alt={presetUiText("avatarLabel", activeLang)}
          />
          <span className="paPresetFieldLabel">
            {presetUiText("avatarLabel", activeLang)}
          </span>
        </div>
        <div className="paPresetAvatarActions">
          {isCreate && (
            <button
              type="button"
              className="paPresetSmallBtn"
              data-pa-toggle-avatars=""
              onClick={() => setAvatarPickerOpen((open) => !open)}
            >
              <span>
                {avatarPickerOpen
                  ? presetUiText("hideAvatars", activeLang)
                  : presetUiText("changeAvatar", activeLang)}
              </span>
            </button>
          )}
          <button
            type="button"
            className="paPresetSmallBtn"
            disabled={uploading || saving}
            data-pa-upload-avatar=""
            onClick={() => fileRef.current?.click()}
          >
            <Upload aria-hidden="true" />
            <span>
              {uploading
                ? presetUiText("uploadingImage", activeLang)
                : presetUiText("uploadImage", activeLang)}
            </span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            hidden
            data-pa-upload-input=""
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              void handleUpload(file);
            }}
          />
        </div>
      </div>

      {avatarPickerOpen && (
        <div className="paPresetAvatarGrid" data-pa-avatar-grid="">
          {isCustomAvatar && (
            <button
              type="button"
              className="paPresetAvatarTile active"
              aria-pressed="true"
              data-pa-avatar-option="custom"
              title={presetUiText("customPhotoLabel", activeLang)}
              onClick={() =>
                setForm((prev) => updateFormField(prev, "avatar", prev.avatar))
              }
            >
              <img
                src={form.avatar}
                alt={presetUiText("customPhotoLabel", activeLang)}
              />
              <span className="paPresetAvatarTileCheck" aria-hidden="true">
                <Check />
              </span>
            </button>
          )}
          {PA_AVATARS.map((opt) => {
            const selected = form.avatar === opt.id;
            const label = avatarLabel(opt, activeLang);
            return (
              <button
                key={opt.id}
                type="button"
                className={"paPresetAvatarTile" + (selected ? " active" : "")}
                aria-pressed={selected}
                aria-label={label}
                title={label}
                data-pa-avatar-option={opt.id}
                onClick={() =>
                  setForm((prev) => updateFormField(prev, "avatar", opt.id))
                }
              >
                <img src={opt.src} alt={label} />
                {selected && (
                  <span className="paPresetAvatarTileCheck" aria-hidden="true">
                    <Check />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  const renderFormFields = () => (
    <>
      {renderAvatarControls()}

      <label className="paPresetField">
        <div className="paPresetFieldHead">
          <span className="paPresetFieldLabel">
            {presetUiText("nameLabel", activeLang)}
          </span>
          <span className="paPresetCharCount">{form.name.length}/24</span>
        </div>
        <input
          className="field"
          autoFocus={!isCreate || form.isBlankCustom}
          required
          maxLength={24}
          value={form.name}
          data-pa-name-input=""
          placeholder={presetUiText("namePlaceholder", activeLang)}
          onChange={(e) => {
            setForm((prev) => updateFormField(prev, "name", e.target.value));
            setError("");
            setResetNotice("");
          }}
        />
      </label>

      <label className="paPresetField">
        <div className="paPresetFieldHead">
          <span className="paPresetFieldLabel">
            {presetUiText("roleLabel", activeLang)}
          </span>
          <span className="paPresetCharCount">{form.role.length}/96</span>
        </div>
        <textarea
          className="paPresetTextarea"
          maxLength={96}
          rows={3}
          value={form.role}
          data-pa-role-input=""
          placeholder={presetUiText("rolePlaceholder", activeLang)}
          onChange={(e) => {
            setForm((prev) => updateFormField(prev, "role", e.target.value));
            setError("");
            setResetNotice("");
          }}
        />
      </label>
    </>
  );

  return (
    <Modal
      title={presetUiText(isCreate ? "createTitle" : "editTitle", activeLang)}
      kind={"paPresetModal" + (isCreate ? "" : " isEdit")}
      close={close}
      contentProps={{
        "data-pa-modal": mode,
        "data-pa-preset-picker": "1",
      }}
    >
      <p className="paPresetSubtitle">
        {presetUiText(
          isCreate ? "createSubtitle" : "editSubtitle",
          activeLang,
        )}
      </p>

      {isCreate ? (
        <>
          <div className="paPresetTopBar">
            <div
              className="paPresetCatBar"
              role="tablist"
              aria-label={presetUiText("createTitle", activeLang)}
              data-pa-preset-categories=""
            >
              {PA_PRESET_CATEGORIES.map((cat) => {
                const active = form.selectedCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={"paPresetCatPill" + (active ? " active" : "")}
                    data-pa-category={cat.id}
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        selectedCategory: cat.id,
                      }))
                    }
                  >
                    <CategoryIcon id={cat.id} />
                    <span>{cat.label[activeLang]}</span>
                    <small>{categoryCounts[cat.id]}</small>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className={
                "paPresetBlankBtn" + (form.isBlankCustom ? " active" : "")
              }
              aria-pressed={form.isBlankCustom}
              data-pa-blank-custom=""
              onClick={handleChooseBlank}
            >
              <Plus aria-hidden="true" />
              <span>{presetUiText("customBlankButton", activeLang)}</span>
            </button>
          </div>

          <div className="paPresetSplit">
            <div className="paPresetGridWrap">
              {visibleCards.length > 0 ? (
                <div className="paPresetGrid" data-pa-preset-grid="">
                  {visibleCards.map((card) => {
                    const selected =
                      !form.isBlankCustom && form.selectedPresetId === card.id;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        className={
                          "paPresetCard" + (selected ? " selected" : "")
                        }
                        style={
                          {
                            "--card-accent": card.accent,
                          } as CSSProperties
                        }
                        aria-pressed={selected}
                        data-pa-preset-card={card.id}
                        data-pa-preset-category={card.category}
                        onClick={() => handleSelectPreset(card.id)}
                      >
                        <div className="paPresetCardHead">
                          <span className="paPresetAvatarFrame">
                            <img
                              src={card.avatarSrc}
                              alt=""
                              className="paPresetAvatarImg"
                            />
                          </span>
                          <div className="paPresetCardTitles">
                            <div className="paPresetCardTitleRow">
                              <span className="paPresetCardName">
                                {card.name}
                              </span>
                            </div>
                            <span className="paPresetCardCatTag">
                              {card.categoryLabel}
                            </span>
                          </div>
                          {selected && (
                            <span
                              className="paPresetSelectedCheck"
                              aria-hidden="true"
                            >
                              <Check />
                            </span>
                          )}
                        </div>

                        <p className="paPresetTagline">{card.tagline}</p>

                        <div className="paPresetTraits">
                          <div className="paPresetTraitRow">
                            <span className="paPresetTraitLabel">
                              {presetUiText("traitStyle", activeLang)}
                            </span>
                            <span className="paPresetTraitValue">
                              {card.style}
                            </span>
                          </div>
                          <div className="paPresetTraitRow">
                            <span className="paPresetTraitLabel">
                              {presetUiText("traitInteraction", activeLang)}
                            </span>
                            <span className="paPresetTraitValue">
                              {card.interaction}
                            </span>
                          </div>
                          <div className="paPresetTraitRow">
                            <span className="paPresetTraitLabel">
                              {presetUiText("traitSkills", activeLang)}
                            </span>
                            <div className="paPresetSkillsWrap">
                              {card.skills.map((skill) => (
                                <span
                                  key={skill}
                                  className="paPresetSkillChip"
                                >
                                  {skill}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="paPresetEmpty">
                  {presetUiText("emptyCategoryHint", activeLang)}
                </div>
              )}
            </div>

            <form
              className="paPresetCustomizer"
              data-pa-customizer=""
              onSubmit={(e) => void handleSubmit(e)}
            >
              {selectedCard && !form.isBlankCustom ? (
                <div className="paPresetBanner">
                  <div className="paPresetBannerInfo">
                    <img
                      src={selectedCard.avatarSrc}
                      alt=""
                      className="paPresetBannerAvatar"
                    />
                    <div className="paPresetBannerText">
                      <span className="paPresetBannerKicker">
                        {presetUiText("selectedRoleBadge", activeLang)}
                        {customized
                          ? ` · ${presetUiText("customizedTag", activeLang)}`
                          : ""}
                      </span>
                      <span className="paPresetBannerTitle">
                        {selectedCard.name}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="paPresetTextLink"
                    onClick={handleChooseBlank}
                  >
                    {presetUiText("switchToBlankLink", activeLang)}
                  </button>
                </div>
              ) : (
                <>
                  <div className="paPresetBanner isBlank">
                    <div className="paPresetBannerInfo">
                      <div className="paPresetBannerText">
                        <span className="paPresetBannerKicker">
                          {presetUiText("customBlankButton", activeLang)}
                        </span>
                        <span className="paPresetBannerTitle">
                          {presetUiText("customBlankTitle", activeLang)}
                        </span>
                      </div>
                    </div>
                  </div>
                  <p className="paPresetBlankHint">
                    {presetUiText("customBlankHint", activeLang)}
                  </p>
                </>
              )}

              {renderFormFields()}

              {error && (
                <p
                  className="paPresetError"
                  role="alert"
                  data-pa-modal-error=""
                >
                  {error}
                </p>
              )}

              <div className="paPresetFooter">
                <div className="paPresetFooterBtns">
                  <button type="button" className="secondary" onClick={close}>
                    {presetUiText("cancelCta", activeLang)}
                  </button>
                  <button
                    type="submit"
                    className="primary"
                    disabled={saving || uploading || !form.name.trim()}
                    data-pa-submit=""
                  >
                    {selectedCard && !customized
                      ? presetUiText("createQuickCta", activeLang)
                      : presetUiText("createCustomCta", activeLang)}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </>
      ) : (
        <form
          className="paPresetEditForm"
          onSubmit={(e) => void handleSubmit(e)}
        >
          {originCard && (
            <div className="paPresetBanner" data-pa-origin-preset={originCard.id}>
              <div className="paPresetBannerInfo">
                <img
                  src={originCard.avatarSrc}
                  alt=""
                  className="paPresetBannerAvatar"
                />
                <div className="paPresetBannerText">
                  <span className="paPresetBannerKicker">
                    {presetUiText("originRoleBadge", activeLang)}
                  </span>
                  <span className="paPresetBannerTitle">{originCard.name}</span>
                </div>
              </div>
            </div>
          )}

          {renderFormFields()}

          {originCard && (
            <div className="paPresetResetBox" data-pa-reset-section="">
              {!confirmReset ? (
                <button
                  type="button"
                  className="paPresetResetBtn"
                  disabled={saving}
                  data-pa-reset-preset-btn=""
                  onClick={() => {
                    setConfirmReset(true);
                    setResetNotice("");
                  }}
                >
                  <RotateCcw aria-hidden="true" />
                  <span>{presetUiText("resetToDefaultsCta", activeLang)}</span>
                </button>
              ) : (
                <div
                  className="paPresetResetConfirm"
                  data-pa-reset-preset-confirm-box=""
                >
                  <span>
                    {presetUiText("resetConfirmPrefix", activeLang)}{" "}
                    <strong>{originCard.name}</strong>{" "}
                    {presetUiText("resetConfirmSuffix", activeLang)}
                  </span>
                  <div className="paPresetResetActions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving}
                      onClick={() => setConfirmReset(false)}
                    >
                      {presetUiText("cancelCta", activeLang)}
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={saving}
                      data-pa-reset-preset-confirm=""
                      onClick={() => void handleConfirmReset()}
                    >
                      {presetUiText("resetConfirmCta", activeLang)}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {resetNotice && (
            <p
              className="paPresetNotice"
              role="status"
              data-pa-reset-notice=""
            >
              {resetNotice}
            </p>
          )}

          {error && (
            <p className="paPresetError" role="alert" data-pa-modal-error="">
              {error}
            </p>
          )}

          <div className="paPresetFooter">
            {hasMultiPa && profiles.length > 1 && onOpenTeam && (
              <button
                type="button"
                className="secondary paPresetTeamBtn"
                onClick={() => {
                  close();
                  onOpenTeam();
                }}
              >
                <Users size={14} aria-hidden="true" />
                <span>{presetUiText("inboxCta", activeLang)}</span>
              </button>
            )}
            <div className="paPresetFooterBtns">
              <button type="button" className="secondary" onClick={close}>
                {presetUiText("cancelCta", activeLang)}
              </button>
              <button
                type="submit"
                className="primary"
                disabled={saving || uploading || !form.name.trim()}
                data-pa-submit=""
              >
                {presetUiText("saveCta", activeLang)}
              </button>
            </div>
          </div>

          {canDelete && (
            <div className="paPresetDangerZone">
              {!confirmDelete ? (
                <button
                  type="button"
                  className="paPresetDeleteTrigger"
                  disabled={saving}
                  data-pa-delete-btn=""
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>{presetUiText("deleteTrigger", activeLang)}</span>
                </button>
              ) : (
                <div className="paPresetDeleteConfirm">
                  <span>
                    {activeLang === "zh"
                      ? `${presetUiText("deleteConfirmPrefix", "zh")}「${currentProfile.name}」？`
                      : `${presetUiText("deleteConfirmPrefix", "en")} "${currentProfile.name}"?`}
                  </span>
                  <div className="paPresetFooterBtns">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setConfirmDelete(false)}
                    >
                      {presetUiText("deleteKeepCta", activeLang)}
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={saving}
                      data-pa-delete-confirm=""
                      onClick={() => void handleDelete()}
                    >
                      {presetUiText("deleteConfirmCta", activeLang)}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </form>
      )}
    </Modal>
  );
}

export default PaPresetPickerModal;
