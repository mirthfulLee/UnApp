import { apiFetch } from "../../desktopLinkClient";
import { currentId } from "../../identity";
import { blankWorkspace, type Workspace } from "../../model";
import { defaultHarnessHook } from "../../extensions/harnessEvolution";
import type { Language } from "../../i18n";
import type {
  PaPresetResetPayload,
  PaPresetSubmitPayload,
} from "./paPresetCatalogView";

function scopedKeyForPa(base: string, paId: string): string {
  return paId === "default" ? base : `${base}.${paId}`;
}

function writeSeedToBrowserStorage(
  paId: string,
  record: {
    soul?: { identity: string; tone: string; principles: string };
    harnessState?: unknown;
  },
): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (record.harnessState && typeof record.harnessState === "object") {
      localStorage.setItem(
        scopedKeyForPa("personal-agent.harness.1", paId),
        JSON.stringify(record.harnessState),
      );
      if (paId === currentId) {
        defaultHarnessHook.hydrate(record.harnessState);
      }
    }
    if (record.soul) {
      const wsKey = scopedKeyForPa("personal-agent.workspace.1", paId);
      const raw = localStorage.getItem(wsKey);
      let ws: Workspace;
      try {
        ws = raw ? (JSON.parse(raw) as Workspace) : blankWorkspace();
      } catch {
        ws = blankWorkspace();
      }
      if (!ws.personal) ws.personal = blankWorkspace().personal;
      if (!ws.personal.personal) ws.personal.personal = blankWorkspace().personal.personal;
      ws.personal.personal.soul = { ...record.soul };
      localStorage.setItem(wsKey, JSON.stringify(ws));
    }
  } catch {
    /* ignore storage errors */
  }
}

export async function fetchAssistantOriginPreset(
  paId: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const res = await apiFetch(`/api/pas/${encodeURIComponent(paId)}`, {
      method: "GET",
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        "x-personal-agent": "1",
      },
      signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      seeded?: boolean;
      record?: { presetId?: string } | null;
    };
    const presetId = json?.record?.presetId;
    if (
      json?.seeded &&
      typeof presetId === "string" &&
      presetId.trim() &&
      presetId !== "custom-blank"
    ) {
      return presetId.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export async function seedAssistantOnServer(
  payload: PaPresetSubmitPayload,
  activeLang: Language,
): Promise<void> {
  try {
    const res = await apiFetch("/api/pas", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
        "X-UnApp-Language": activeLang,
      },
      body: JSON.stringify({
        paId: payload.profile.id,
        presetId: payload.presetId ?? "custom-blank",
        locale: activeLang === "zh" ? "zh-CN" : "en",
        name: payload.profile.name,
        role: payload.profile.role,
        ...(payload.profile.avatar ? { avatar: payload.profile.avatar } : {}),
      }),
    });
    if (!res.ok) return;
    const json = (await res.json()) as {
      ok?: boolean;
      record?: {
        soul?: { identity: string; tone: string; principles: string };
        harnessState?: unknown;
      };
    };
    if (json?.ok && json.record) {
      writeSeedToBrowserStorage(payload.profile.id, json.record);
    }
  } catch {
    /* best-effort server sync; local profile already saved */
  }
}

export async function resetAssistantOnServer(
  payload: PaPresetResetPayload,
  activeLang: Language,
): Promise<void> {
  try {
    const res = await apiFetch(
      `/api/pas/${encodeURIComponent(payload.paId)}/reset-preset`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Personal-Agent": "1",
          "X-UnApp-Language": activeLang,
        },
        body: JSON.stringify({
          presetId: payload.presetId,
          resetProfile: true,
          locale: activeLang === "zh" ? "zh-CN" : "en",
        }),
      },
    );
    if (!res.ok) return;
    const json = (await res.json()) as {
      ok?: boolean;
      record?: {
        soul?: { identity: string; tone: string; principles: string };
        harnessState?: unknown;
      };
    };
    if (json?.ok && json.record) {
      writeSeedToBrowserStorage(payload.paId, json.record);
    }
  } catch {
    /* best-effort server reset */
  }
}

export async function deleteAssistantOnServer(paId: string): Promise<void> {
  try {
    await apiFetch(`/api/pas/${encodeURIComponent(paId)}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: {
        "X-Personal-Agent": "1",
      },
    });
  } catch {
    /* best-effort cleanup */
  }
}
