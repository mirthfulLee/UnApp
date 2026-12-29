import { notifyAuthRequired } from "./authClient.ts";
import { apiFetch } from "./desktopLinkClient.ts";
import { lang, local } from "./i18n.ts";
import type {
  DeliverableArtifactMeta,
  DeliverablePayload,
  ExportableDeliverableFormat,
} from "./deliverables.ts";
import type { WireDocumentTableSummary } from "./attachments.ts";
import type {
  PendingApprovalProposalDto,
  TaskRunSnapshotDto,
} from "./taskRunnerClient.ts";
import { storageController } from "./storage/index.ts";

export type IngestedDocumentDto = {
  kind:
    | "pdf"
    | "docx"
    | "xlsx"
    | "pptx"
    | "csv"
    | "tsv"
    | "markdown"
    | "text"
    | "json"
    | "code";
  filename: string;
  mimeType: string;
  sizeBytes: number;
  pageOrSheetCount: number;
  summaryLabel: string;
  title?: string;
  promptDigest: string;
  tables: Array<{
    name: string;
    headers: string[];
    totalRows: number;
    numericStats?: WireDocumentTableSummary["numericStats"];
  }>;
  isLikelyScanned?: boolean;
  warnings?: string[];
  truncated: boolean;
};

function defaultHeaders(json = false): Record<string, string> {
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    "X-Personal-Agent": "1",
    "X-UnApp-Language": lang,
  };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export async function ingestDocumentFile(
  file: Blob,
  filename: string,
  opts?: { textOverride?: string; mimeType?: string },
): Promise<IngestedDocumentDto> {
  const body: Record<string, unknown> = {
    filename,
    ...(opts?.mimeType || file.type
      ? { mimeType: opts?.mimeType || file.type }
      : {}),
  };
  if (opts?.textOverride !== undefined) {
    body.text = opts.textOverride;
  } else {
    const ab = await file.arrayBuffer();
    body.base64 = arrayBufferToBase64(ab);
  }

  const res = await apiFetch("/api/documents/ingest", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    document?: IngestedDocumentDto;
    detail?: string;
    error?: string;
  };
  if (!res.ok || !data.document) {
    throw new Error(
      data.detail ||
        local(
          `Could not parse "${filename}".`,
          `无法解析文档「${filename}」。`,
        ),
    );
  }
  return data.document;
}

export async function exportDeliverable(
  payload: Omit<DeliverablePayload, "format"> & {
    format: ExportableDeliverableFormat;
  },
): Promise<DeliverableArtifactMeta> {
  const snap = storageController.snapshot;
  const res = await apiFetch("/api/deliverables/export", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: defaultHeaders(true),
    body: JSON.stringify({
      ...payload,
      ...(snap.scopeId ? { scopeId: snap.scopeId } : {}),
      ...(snap.paId ? { paId: snap.paId } : {}),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    artifact?: DeliverableArtifactMeta;
    detail?: string;
  };
  if (!res.ok || !data.artifact) {
    throw new Error(
      data.detail ||
        local("Failed to export file.", "生成导出文件失败。"),
    );
  }
  return data.artifact;
}

function parseFilenameFromContentDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      /* fallback */
    }
  }
  const plainMatch = /filename="([^"]+)"/i.exec(header) || /filename=([^;\s]+)/i.exec(header);
  return plainMatch?.[1]?.trim() || undefined;
}

export async function downloadDeliverableArtifact(
  downloadPath: string,
  fallbackFilename = "unapp-deliverable",
): Promise<{ filename: string; sizeBytes: number }> {
  if (!downloadPath.startsWith("/api/deliverables/")) {
    throw new Error(local("Invalid download path.", "无效的下载路径。"));
  }
  const res = await apiFetch(downloadPath, {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  if (!res.ok) {
    throw new Error(
      local("Download failed or expired. Please export again.", "下载失败或文件已过期，请重新导出。"),
    );
  }
  const blob = await res.blob();
  const filename =
    parseFilenameFromContentDisposition(res.headers.get("Content-Disposition")) ||
    fallbackFilename;

  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return { filename, sizeBytes: blob.size };
}

export type SaveDeliverableResult =
  | {
      status: "executed";
      tier: 0 | 1;
      artifact: DeliverableArtifactMeta;
      result: Record<string, unknown>;
      run?: TaskRunSnapshotDto;
    }
  | {
      status: "requires_approval";
      tier: 2;
      artifact: DeliverableArtifactMeta;
      proposal: PendingApprovalProposalDto;
      run: TaskRunSnapshotDto;
    };

export async function saveDeliverableToFolder(
  artifactId: string,
  opts: {
    taskId?: string;
    path?: string;
    rootDir?: string;
    overwrite?: boolean;
  },
): Promise<SaveDeliverableResult> {
  const res = await apiFetch(
    `/api/deliverables/${encodeURIComponent(artifactId)}/save-to-folder`,
    {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: defaultHeaders(true),
      body: JSON.stringify(opts),
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as Partial<SaveDeliverableResult> & {
    ok?: boolean;
    detail?: string;
  };
  if (!res.ok || !data.status || !data.artifact) {
    throw new Error(
      data.detail ||
        local("Could not save to linked folder.", "保存到关联文件夹失败。"),
    );
  }
  return data as SaveDeliverableResult;
}

export async function revealDeliverableInFolder(
  artifactId: string,
): Promise<{ ok: true; path?: string }> {
  const res = await apiFetch(
    `/api/deliverables/${encodeURIComponent(artifactId)}/reveal`,
    {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: defaultHeaders(true),
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    path?: string;
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail ||
        local("Could not reveal file in folder.", "无法在访达中显示该文件。"),
    );
  }
  return { ok: true, path: data.path };
}
