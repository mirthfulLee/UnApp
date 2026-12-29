import { lstatSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isSameOrInsideCrossPlatform } from "./crossPlatformEnv.ts";

export type ExecutionTier = 0 | 1 | 2 | "deny";
export type ExecutionDecision = "auto" | "scoped" | "confirm" | "deny";

export type ActionFamily =
  | "read"
  | "local_files"
  | "github"
  | "external_webhook"
  | "export"
  | "computer_use"
  | "plugin";

export type ExecutionPolicySettings = {
  /**
   * When false (default), even creating a brand-new draft inside a linked folder upgrades to Tier 2 confirmation.
   * When true, non-overwriting new draft creation inside a linked folder executes directly as Tier 1;
   * overwriting/modifying/renaming/deleting existing files ALWAYS stays Tier 2 confirmation.
   */
  allowScopedWorkspaceWrites: boolean;
  /** Enables multi-step background task runs & status tracking (default true). */
  enableBackgroundMultiStepTasks: boolean;
};

export const DEFAULT_EXECUTION_POLICY_SETTINGS: Readonly<ExecutionPolicySettings> = Object.freeze({
  allowScopedWorkspaceWrites: false,
  enableBackgroundMultiStepTasks: true,
});

export type ActionClassificationRequest = {
  toolName: string;
  args?: Record<string, unknown>;
  allowedLocalDirs?: readonly string[];
  settings?: Partial<ExecutionPolicySettings>;
  originContext?: {
    authenticated: boolean;
    isRemoteCompanion?: boolean;
  };
};

export type ActionPolicyVerdict = {
  tier: ExecutionTier;
  decision: ExecutionDecision;
  family: ActionFamily;
  actionKind: string;
  riskLevel: "low" | "normal" | "high";
  reason: string;
  requiresApproval: boolean;
  resolvedRoot?: string;
  resolvedTargetPath?: string;
  resolvedRelativePath?: string;
  targetExists?: boolean;
};

export type CustomPolicyClassifier = (
  req: ActionClassificationRequest,
  settings: ExecutionPolicySettings,
) => ActionPolicyVerdict | null;

const customPolicyClassifiers: CustomPolicyClassifier[] = [];

/**
 * Extension hook for future action families (e.g. Phase 24 cross-platform Computer Use).
 * Custom classifiers can only tighten or classify custom tool prefixes; core security redlines
 * (unauthenticated origins & sensitive paths) are enforced before custom hooks run.
 */
export function registerExecutionPolicyClassifier(
  classifier: CustomPolicyClassifier,
): () => void {
  customPolicyClassifiers.push(classifier);
  return () => {
    const idx = customPolicyClassifiers.indexOf(classifier);
    if (idx >= 0) customPolicyClassifiers.splice(idx, 1);
  };
}

export const ALLOWED_SAFE_WRITE_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".json",
  ".csv",
  ".tsv",
  ".yaml",
  ".yml",
  ".html",
  ".htm",
  ".xml",
  ".log",
  ".rst",
  ".org",
  ".css",
  ".js",
  ".ts",
  ".py",
]);

export const ALLOWED_DELIVERABLE_WRITE_EXTENSIONS = new Set([
  ".xlsx",
  ".pptx",
  ".pdf",
  ".md",
  ".csv",
  ".html",
]);

const SENSITIVE_PATH_SEGMENTS = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".docker",
  ".git",
  ".codex",
  "authorized_keys",
  "known_hosts",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".git-credentials",
  "vault.key",
  "vault.enc.json",
  "companion-devices.json",
  "services.json",
  "runtime.json",
  "secrets.json",
  "credentials.json",
]);

const SENSITIVE_FILENAME_PATTERNS: readonly RegExp[] = [
  /^\.env($|\.)/i,
  /\.(key|pem|p12|pfx|crt|cer|der|jks|keystore)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /^vault\.(key|enc\.json)$/i,
  /^companion-devices\.json$/i,
];

export function isHardBlockedSensitiveSegment(segment: string): boolean {
  const cleaned = segment.trim();
  if (!cleaned) return false;
  const lower = cleaned.toLowerCase();
  if (SENSITIVE_PATH_SEGMENTS.has(lower)) return true;
  return SENSITIVE_FILENAME_PATTERNS.some((re) => re.test(cleaned));
}

export function containsHardBlockedSensitivePath(rawPath: string): boolean {
  if (!rawPath) return false;
  const normalized = rawPath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  for (const seg of segments) {
    if (isHardBlockedSensitiveSegment(seg)) return true;
  }
  return false;
}

export type ScopedPathResolution =
  | {
      ok: true;
      rootReal: string;
      targetPath: string;
      relPath: string;
      exists: boolean;
      isDirectory: boolean;
    }
  | {
      ok: false;
      code:
        | "no_authorized_dir"
        | "invalid_path"
        | "traversal"
        | "symlink_escape"
        | "sensitive"
        | "unsupported_ext"
        | "outside_root";
      reason: string;
    };

function normalizeAuthorizedRoots(
  allowedLocalDirs: readonly string[] | undefined,
): string[] {
  const roots: string[] = [];
  for (const dir of allowedLocalDirs ?? []) {
    if (typeof dir !== "string" || !dir.trim()) continue;
    try {
      const rp = realpathSync(resolve(dir.trim()));
      if (statSync(rp).isDirectory() && !roots.includes(rp)) {
        roots.push(rp);
      }
    } catch {
      /* skip nonexistent root */
    }
  }
  return roots;
}

/**
 * Resolves a local file target strictly inside user-linked authorized folders (`allowedLocalDirs`),
 * enforcing symlink-resolved `realpath` containment and blocking all sensitive/credential paths.
 */
export function resolveScopedLocalPath(opts: {
  rawPath: string;
  rootDir?: string;
  allowedLocalDirs?: readonly string[];
  requireWritableExtension?: boolean;
  allowedExtensions?: ReadonlySet<string>;
}): ScopedPathResolution {
  const raw = (opts.rawPath ?? "").trim();
  if (!raw || /[\0\r\n]/.test(raw)) {
    return {
      ok: false,
      code: "invalid_path",
      reason: "Blocked: file path is empty or contains invalid control characters.",
    };
  }
  if (containsHardBlockedSensitivePath(raw)) {
    return {
      ok: false,
      code: "sensitive",
      reason: "Blocked: sensitive credential, environment, or UnApp vault path is strictly denied.",
    };
  }

  const roots = normalizeAuthorizedRoots(opts.allowedLocalDirs);
  if (roots.length === 0) {
    return {
      ok: false,
      code: "no_authorized_dir",
      reason: "Blocked: no authorized local folder is linked in Settings.",
    };
  }

  // Pick requested rootDir if supplied (must sit inside allowedLocalDirs), otherwise choose matching root or first root
  let chosenRoot = roots[0];
  if (opts.rootDir?.trim()) {
    try {
      const reqRootReal = realpathSync(resolve(opts.rootDir.trim()));
      const matching = roots.find((r) => isSameOrInsideCrossPlatform(r, reqRootReal));
      if (!matching) {
        return {
          ok: false,
          code: "outside_root",
          reason: "Blocked: requested folder is outside user-linked authorized folders.",
        };
      }
      chosenRoot = reqRootReal;
    } catch {
      return {
        ok: false,
        code: "outside_root",
        reason: "Blocked: requested folder does not exist or is not accessible.",
      };
    }
  }

  // Determine whether raw path is relative or absolute
  const looksHome = raw === "~" || raw.startsWith("~/") || raw.startsWith("~\\");
  if (looksHome) {
    return {
      ok: false,
      code: "traversal",
      reason: "Blocked: home-relative paths (~) are not allowed; use a path inside a linked folder.",
    };
  }

  let relSegments: string[];
  const isAbs = isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw);
  if (isAbs) {
    const absNorm = resolve(raw);
    const matchedRoot = roots.find((r) => isSameOrInsideCrossPlatform(r, absNorm));
    if (!matchedRoot) {
      return {
        ok: false,
        code: "outside_root",
        reason: "Blocked: target path is outside authorized linked folders.",
      };
    }
    chosenRoot = matchedRoot;
    const rel = relative(chosenRoot, absNorm);
    if (!rel || rel === "." || rel.startsWith("..")) {
      return {
        ok: false,
        code: "traversal",
        reason: "Blocked: target path escapes authorized folder boundary.",
      };
    }
    relSegments = rel.split(/[\\/]+/).filter(Boolean);
  } else {
    if (raw.includes("\\")) {
      return {
        ok: false,
        code: "traversal",
        reason: "Blocked: backslashes are not allowed in relative paths.",
      };
    }
    const rawSegs = raw.split("/").filter(Boolean);
    if (rawSegs.length === 0) {
      return {
        ok: false,
        code: "invalid_path",
        reason: "Blocked: target file path is empty.",
      };
    }
    for (const seg of rawSegs) {
      if (seg === ".." || seg === ".") {
        return {
          ok: false,
          code: "traversal",
          reason: "Blocked: path traversal segments (.. or .) are not allowed.",
        };
      }
    }
    relSegments = rawSegs;
  }

  if (relSegments.some((seg) => isHardBlockedSensitiveSegment(seg))) {
    return {
      ok: false,
      code: "sensitive",
      reason: "Blocked: target path touches a sensitive credential or vault file.",
    };
  }

  const fileName = relSegments[relSegments.length - 1];
  if (opts.requireWritableExtension || opts.allowedExtensions) {
    const ext = extname(fileName).toLowerCase();
    const allowSet = opts.allowedExtensions ?? ALLOWED_SAFE_WRITE_EXTENSIONS;
    if (!ext || !allowSet.has(ext)) {
      return {
        ok: false,
        code: "unsupported_ext",
        reason: `Blocked: file extension "${ext || "(none)"}" is not permitted for writes.`,
      };
    }
  }

  // Walk every segment from chosenRoot, checking lstat + realpath on existing segments
  let current = chosenRoot;
  let exists = true;
  let isDirectory = false;

  for (let i = 0; i < relSegments.length; i += 1) {
    const seg = relSegments[i];
    const candidate = join(current, seg);
    if (exists) {
      let lst;
      try {
        lst = lstatSync(candidate);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT") {
          exists = false;
          current = candidate;
          continue;
        }
        return {
          ok: false,
          code: "invalid_path",
          reason: "Blocked: unable to inspect target path.",
        };
      }
      if (lst.isSymbolicLink()) {
        // Resolve symlink and verify it stays strictly inside chosenRoot & non-sensitive
        let resolvedLink: string;
        try {
          resolvedLink = realpathSync(candidate);
        } catch {
          return {
            ok: false,
            code: "symlink_escape",
            reason: "Blocked: broken or escaping symlink in target path.",
          };
        }
        if (!isSameOrInsideCrossPlatform(chosenRoot, resolvedLink)) {
          return {
            ok: false,
            code: "symlink_escape",
            reason: "Blocked: symlink resolves outside authorized linked folder.",
          };
        }
        const relResolved = relative(chosenRoot, resolvedLink).split(sep).join("/");
        if (containsHardBlockedSensitivePath(relResolved)) {
          return {
            ok: false,
            code: "sensitive",
            reason: "Blocked: symlink points to a sensitive path.",
          };
        }
        // Never allow writing directly through a symlink leaf or parent symlink
        return {
          ok: false,
          code: "symlink_escape",
          reason: "Blocked: writing through symbolic links is not allowed.",
        };
      }
      const realSeg = realpathSync(candidate);
      if (!isSameOrInsideCrossPlatform(chosenRoot, realSeg)) {
        return {
          ok: false,
          code: "symlink_escape",
          reason: "Blocked: resolved path escapes authorized linked folder.",
        };
      }
      if (i < relSegments.length - 1 && !lst.isDirectory()) {
        return {
          ok: false,
          code: "invalid_path",
          reason: "Blocked: parent segment is not a directory.",
        };
      }
      if (i === relSegments.length - 1) {
        isDirectory = lst.isDirectory();
      }
      current = realSeg;
    } else {
      current = candidate;
    }
  }

  if (!isSameOrInsideCrossPlatform(chosenRoot, current)) {
    return {
      ok: false,
      code: "outside_root",
      reason: "Blocked: target path escapes authorized linked folder.",
    };
  }

  const relPath = relative(chosenRoot, current).split(sep).join("/");
  if (!relPath || relPath.startsWith("..") || containsHardBlockedSensitivePath(relPath)) {
    return {
      ok: false,
      code: "sensitive",
      reason: "Blocked: resolved relative path is unsafe or sensitive.",
    };
  }

  return {
    ok: true,
    rootReal: chosenRoot,
    targetPath: current,
    relPath,
    exists,
    isDirectory,
  };
}

const READ_ONLY_TIER0_TOOLS = new Set([
  "weather",
  "web_search",
  "github",
  "github.list_issues",
  "github.list_prs",
  "github.search_repos",
  "github.list_comments",
  "local_files",
  "local_files.list_files",
  "local_files.read_file",
  "local_files.search",
  "geocoding",
  "routes",
  "computer_use.screenshot",
  "computer_use.inspect",
]);

const COMPUTER_USE_CONFIRM_PREFIXES = [
  "computer_use.click",
  "computer_use.click_element",
  "computer_use.click_xy",
  "computer_use.type",
  "computer_use.type_text",
  "computer_use.set_value",
  "computer_use.scroll",
  "computer_use.press_key",
  "computer_use.submit",
  "computer_use.hotkey",
  "computer_use.drag",
  "computer_use.open_app",
  "computer_use.run",
];

function extractPathArg(args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  for (const key of ["path", "filePath", "filename", "file", "toPath", "fromPath"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

/**
 * Classifies any Personal Agent / OpenUI / Plugin tool action into the 3-Tier Execution Policy:
 * - Tier 0 (`auto`): Read & Research
 * - Tier 1 (`scoped`): Non-destructive scoped draft creation inside linked folders (when enabled)
 * - Tier 2 (`confirm`): High-consequence / existing-file modification / external mutation (ALWAYS requires human approval)
 * - `deny`: Hard-blocked security redline (sensitive paths, traversal, symlinks, unauthenticated origin)
 */
export function classifyActionPolicy(
  req: ActionClassificationRequest,
): ActionPolicyVerdict {
  const toolName = (req.toolName ?? "").trim();
  const args = req.args ?? {};
  const settings: ExecutionPolicySettings = {
    allowScopedWorkspaceWrites:
      req.settings?.allowScopedWorkspaceWrites ??
      DEFAULT_EXECUTION_POLICY_SETTINGS.allowScopedWorkspaceWrites,
    enableBackgroundMultiStepTasks:
      req.settings?.enableBackgroundMultiStepTasks ??
      DEFAULT_EXECUTION_POLICY_SETTINGS.enableBackgroundMultiStepTasks,
  };

  // Security Redline #1: Unauthenticated remote origin is ALWAYS denied
  if (req.originContext && !req.originContext.authenticated) {
    return {
      tier: "deny",
      decision: "deny",
      family: "plugin",
      actionKind: toolName || "unknown",
      riskLevel: "high",
      reason: "Blocked: unauthenticated origin cannot invoke execution actions.",
      requiresApproval: false,
    };
  }

  if (!toolName) {
    return {
      tier: "deny",
      decision: "deny",
      family: "plugin",
      actionKind: "unknown",
      riskLevel: "high",
      reason: "Blocked: tool name is required.",
      requiresApproval: false,
    };
  }

  // Security Redline #2: Any sensitive path reference in args is ALWAYS hard-denied
  for (const key of ["path", "filePath", "filename", "file", "fromPath", "toPath", "rootDir", "target"]) {
    const val = args[key];
    if (typeof val === "string" && containsHardBlockedSensitivePath(val)) {
      return {
        tier: "deny",
        decision: "deny",
        family: toolName.startsWith("local_files") ? "local_files" : "plugin",
        actionKind: toolName,
        riskLevel: "high",
        reason: `Blocked: access to sensitive path "${val}" is strictly denied.`,
        requiresApproval: false,
      };
    }
  }

  // Computer Use family: ALWAYS evaluate registered custom Computer Use policy classifiers first
  // (including read-only list_windows / inspect_window / capture_window so default-OFF & blacklist apply!)
  if (
    toolName.startsWith("computer_use.") ||
    COMPUTER_USE_CONFIRM_PREFIXES.includes(toolName)
  ) {
    for (const custom of customPolicyClassifiers) {
      const verdict = custom(req, settings);
      if (verdict) return verdict;
    }
  }

  // Tier 0: Read & Research tools
  if (READ_ONLY_TIER0_TOOLS.has(toolName)) {
    const isLocalRead = toolName === "local_files" || toolName.startsWith("local_files.");
    if (isLocalRead) {
      const pathArg = extractPathArg(args);
      if (pathArg) {
        const checked = resolveScopedLocalPath({
          rawPath: pathArg,
          rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
          allowedLocalDirs: req.allowedLocalDirs,
          requireWritableExtension: false,
        });
        if (!checked.ok) {
          return {
            tier: "deny",
            decision: "deny",
            family: "local_files",
            actionKind: toolName,
            riskLevel: "high",
            reason: checked.reason,
            requiresApproval: false,
          };
        }
      }
    }
    return {
      tier: 0,
      decision: "auto",
      family: toolName.startsWith("computer_use.") ? "computer_use" : "read",
      actionKind: toolName,
      riskLevel: "low",
      reason: "Read-only research or query action allowed automatically (Tier 0).",
      requiresApproval: false,
    };
  }

  // Local Files Write / Mutation family
  if (
    toolName === "local_files.save_file" ||
    toolName === "local_files.create_draft"
  ) {
    const rawPath = extractPathArg(args);
    const checked = resolveScopedLocalPath({
      rawPath,
      rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
      allowedLocalDirs: req.allowedLocalDirs,
      requireWritableExtension: true,
    });
    if (!checked.ok) {
      return {
        tier: "deny",
        decision: "deny",
        family: "local_files",
        actionKind: toolName,
        riskLevel: "high",
        reason: checked.reason,
        requiresApproval: false,
      };
    }
    if (checked.isDirectory) {
      return {
        tier: "deny",
        decision: "deny",
        family: "local_files",
        actionKind: toolName,
        riskLevel: "high",
        reason: "Blocked: target path is a directory, not a file.",
        requiresApproval: false,
      };
    }
    const overwriteRequested = args.overwrite === true;
    const isOverwrite = checked.exists || overwriteRequested;
    if (isOverwrite) {
      return {
        tier: 2,
        decision: "confirm",
        family: "local_files",
        actionKind: "local_files.overwrite_file",
        riskLevel: "high",
        reason: "Modifying or overwriting an existing file always requires human confirmation (Tier 2).",
        requiresApproval: true,
        resolvedRoot: checked.rootReal,
        resolvedTargetPath: checked.targetPath,
        resolvedRelativePath: checked.relPath,
        targetExists: checked.exists,
      };
    }
    if (settings.allowScopedWorkspaceWrites) {
      return {
        tier: 1,
        decision: "scoped",
        family: "local_files",
        actionKind: toolName,
        riskLevel: "normal",
        reason: "Creating a new non-overwriting draft inside a linked folder is allowed by scoped policy (Tier 1).",
        requiresApproval: false,
        resolvedRoot: checked.rootReal,
        resolvedTargetPath: checked.targetPath,
        resolvedRelativePath: checked.relPath,
        targetExists: false,
      };
    }
    return {
      tier: 2,
      decision: "confirm",
      family: "local_files",
      actionKind: toolName,
      riskLevel: "normal",
      reason: "Creating a new file requires confirmation because scoped workspace writes are disabled.",
      requiresApproval: true,
      resolvedRoot: checked.rootReal,
      resolvedTargetPath: checked.targetPath,
      resolvedRelativePath: checked.relPath,
      targetExists: false,
    };
  }

  if (toolName === "local_files.append_file") {
    const rawPath = extractPathArg(args);
    const checked = resolveScopedLocalPath({
      rawPath,
      rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
      allowedLocalDirs: req.allowedLocalDirs,
      requireWritableExtension: true,
    });
    if (!checked.ok) {
      return {
        tier: "deny",
        decision: "deny",
        family: "local_files",
        actionKind: toolName,
        riskLevel: "high",
        reason: checked.reason,
        requiresApproval: false,
      };
    }
    return {
      tier: 2,
      decision: "confirm",
      family: "local_files",
      actionKind: toolName,
      riskLevel: "high",
      reason: "Appending to an existing local file requires human confirmation (Tier 2).",
      requiresApproval: true,
      resolvedRoot: checked.rootReal,
      resolvedTargetPath: checked.targetPath,
      resolvedRelativePath: checked.relPath,
      targetExists: checked.exists,
    };
  }

  if (toolName === "local_files.organize_rename") {
    const fromRaw = typeof args.fromPath === "string" ? args.fromPath : "";
    const toRaw = typeof args.toPath === "string" ? args.toPath : "";
    const rootDir = typeof args.rootDir === "string" ? args.rootDir : undefined;
    const fromChecked = resolveScopedLocalPath({
      rawPath: fromRaw,
      rootDir,
      allowedLocalDirs: req.allowedLocalDirs,
      requireWritableExtension: false,
    });
    if (!fromChecked.ok) {
      return {
        tier: "deny",
        decision: "deny",
        family: "local_files",
        actionKind: toolName,
        riskLevel: "high",
        reason: fromChecked.reason,
        requiresApproval: false,
      };
    }
    const toChecked = resolveScopedLocalPath({
      rawPath: toRaw,
      rootDir: fromChecked.rootReal,
      allowedLocalDirs: [fromChecked.rootReal],
      requireWritableExtension: true,
    });
    if (!toChecked.ok) {
      return {
        tier: "deny",
        decision: "deny",
        family: "local_files",
        actionKind: toolName,
        riskLevel: "high",
        reason: toChecked.reason,
        requiresApproval: false,
      };
    }
    return {
      tier: 2,
      decision: "confirm",
      family: "local_files",
      actionKind: toolName,
      riskLevel: "high",
      reason: "Renaming or moving an existing local file requires human confirmation (Tier 2).",
      requiresApproval: true,
      resolvedRoot: fromChecked.rootReal,
      resolvedTargetPath: toChecked.targetPath,
      resolvedRelativePath: toChecked.relPath,
      targetExists: toChecked.exists,
    };
  }

  if (toolName === "local_files.delete_file") {
    const rawPath = extractPathArg(args);
    const checked = resolveScopedLocalPath({
      rawPath,
      rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
      allowedLocalDirs: req.allowedLocalDirs,
      requireWritableExtension: false,
    });
    if (!checked.ok) {
      return {
        tier: "deny",
        decision: "deny",
        family: "local_files",
        actionKind: toolName,
        riskLevel: "high",
        reason: checked.reason,
        requiresApproval: false,
      };
    }
    return {
      tier: 2,
      decision: "confirm",
      family: "local_files",
      actionKind: toolName,
      riskLevel: "high",
      reason: "Deleting a local file always requires explicit human confirmation (Tier 2).",
      requiresApproval: true,
      resolvedRoot: checked.rootReal,
      resolvedTargetPath: checked.targetPath,
      resolvedRelativePath: checked.relPath,
      targetExists: checked.exists,
    };
  }

  // External GitHub mutations (always Tier 2)
  if (toolName === "github.comment_issue" || toolName === "github.create_issue") {
    return {
      tier: 2,
      decision: "confirm",
      family: "github",
      actionKind: toolName,
      riskLevel: "high",
      reason: "External GitHub mutation requires explicit human confirmation (Tier 2).",
      requiresApproval: true,
    };
  }

  // External webhook / export tools (always Tier 2)
  if (toolName === "webhook_post") {
    return {
      tier: 2,
      decision: "confirm",
      family: "external_webhook",
      actionKind: toolName,
      riskLevel: "high",
      reason: "Sending an external webhook request requires explicit human confirmation (Tier 2).",
      requiresApproval: true,
    };
  }

  if (toolName === "deliverables.save_to_folder") {
    const rawPath = extractPathArg(args);
    const checked = resolveScopedLocalPath({
      rawPath,
      rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
      allowedLocalDirs: req.allowedLocalDirs,
      allowedExtensions: ALLOWED_DELIVERABLE_WRITE_EXTENSIONS,
    });
    if (!checked.ok) {
      return {
        tier: "deny",
        decision: "deny",
        family: "export",
        actionKind: toolName,
        riskLevel: "high",
        reason: checked.reason,
        requiresApproval: false,
      };
    }
    if (checked.isDirectory) {
      return {
        tier: "deny",
        decision: "deny",
        family: "export",
        actionKind: toolName,
        riskLevel: "high",
        reason: "Blocked: target path is a directory, not a file.",
        requiresApproval: false,
      };
    }
    const overwriteRequested = args.overwrite === true;
    if (checked.exists || overwriteRequested) {
      return {
        tier: 2,
        decision: "confirm",
        family: "export",
        actionKind: toolName,
        riskLevel: "high",
        reason:
          "Overwriting an existing deliverable inside a linked folder requires human confirmation (Tier 2).",
        requiresApproval: true,
        resolvedRoot: checked.rootReal,
        resolvedTargetPath: checked.targetPath,
        resolvedRelativePath: checked.relPath,
        targetExists: checked.exists,
      };
    }
    if (settings.allowScopedWorkspaceWrites) {
      return {
        tier: 1,
        decision: "scoped",
        family: "export",
        actionKind: toolName,
        riskLevel: "normal",
        reason:
          "Saving a new deliverable into a linked folder is allowed by scoped policy (Tier 1).",
        requiresApproval: false,
        resolvedRoot: checked.rootReal,
        resolvedTargetPath: checked.targetPath,
        resolvedRelativePath: checked.relPath,
        targetExists: false,
      };
    }
    return {
      tier: 2,
      decision: "confirm",
      family: "export",
      actionKind: toolName,
      riskLevel: "normal",
      reason:
        "Saving a deliverable into a linked folder requires confirmation because scoped workspace writes are disabled.",
      requiresApproval: true,
      resolvedRoot: checked.rootReal,
      resolvedTargetPath: checked.targetPath,
      resolvedRelativePath: checked.relPath,
      targetExists: false,
    };
  }

  if (toolName === "clipboard_or_export") {
    const rawPath = extractPathArg(args);
    if (rawPath) {
      const checked = resolveScopedLocalPath({
        rawPath,
        rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
        allowedLocalDirs: req.allowedLocalDirs,
        requireWritableExtension: true,
      });
      if (!checked.ok) {
        return {
          tier: "deny",
          decision: "deny",
          family: "export",
          actionKind: toolName,
          riskLevel: "high",
          reason: checked.reason,
          requiresApproval: false,
        };
      }
      if (!checked.exists && settings.allowScopedWorkspaceWrites) {
        return {
          tier: 1,
          decision: "scoped",
          family: "export",
          actionKind: toolName,
          riskLevel: "normal",
          reason: "Exporting a new file into a linked folder is allowed by scoped policy (Tier 1).",
          requiresApproval: false,
          resolvedRoot: checked.rootReal,
          resolvedTargetPath: checked.targetPath,
          resolvedRelativePath: checked.relPath,
          targetExists: false,
        };
      }
      return {
        tier: 2,
        decision: "confirm",
        family: "export",
        actionKind: toolName,
        riskLevel: checked.exists ? "high" : "normal",
        reason: "Exporting to disk requires human confirmation (Tier 2).",
        requiresApproval: true,
        resolvedRoot: checked.rootReal,
        resolvedTargetPath: checked.targetPath,
        resolvedRelativePath: checked.relPath,
        targetExists: checked.exists,
      };
    }
    return {
      tier: 2,
      decision: "confirm",
      family: "export",
      actionKind: toolName,
      riskLevel: "normal",
      reason: "Exporting or copying external payload requires human confirmation (Tier 2).",
      requiresApproval: true,
    };
  }

  // Phase 24 Extension Family: Cross-platform Computer Use actions (default Tier 2 confirm)
  if (
    toolName.startsWith("computer_use.") ||
    COMPUTER_USE_CONFIRM_PREFIXES.includes(toolName)
  ) {
    for (const custom of customPolicyClassifiers) {
      const verdict = custom(req, settings);
      if (verdict) return verdict;
    }
    return {
      tier: 2,
      decision: "confirm",
      family: "computer_use",
      actionKind: toolName,
      riskLevel: "high",
      reason: "Desktop / Computer Use actions require explicit human confirmation (Tier 2).",
      requiresApproval: true,
    };
  }

  // Custom registered classifiers (e.g. plugins / future phases)
  for (const custom of customPolicyClassifiers) {
    const verdict = custom(req, settings);
    if (verdict) return verdict;
  }

  // Fail-safe default for any unrecognized mutation/write action: Tier 2 confirmation
  return {
    tier: 2,
    decision: "confirm",
    family: "plugin",
    actionKind: toolName,
    riskLevel: "high",
    reason: "Unclassified external or state-changing action defaults to Tier 2 confirmation.",
    requiresApproval: true,
  };
}
