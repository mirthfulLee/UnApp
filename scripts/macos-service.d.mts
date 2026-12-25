export const DEFAULT_REPO_DIR: string;
export const TEMPLATE_PATH: string;

export type ServiceOptionsInput = {
  label?: string;
  host?: string;
  port?: number | string;
  repoDir?: string;
  nodeBin?: string;
  viteBin?: string;
  home?: string;
  logDir?: string;
  vaultDir?: string;
  workspaceDb?: string;
  runtimeConfig?: string;
  workspaceScope?: string;
  allowedOrigins?: string;
  accessToken?: string;
  tailscale?: boolean;
  envPath?: string;
};

export type ValidatedServiceOptions = {
  label: string;
  host: string;
  port: number;
  repoDir: string;
  nodeBin: string;
  viteBin: string;
  home: string;
  logDir: string;
  stdoutLog: string;
  stderrLog: string;
  pathEnv: string;
  tailscale: boolean;
  extraEnv: Record<string, string>;
  needsAccessTokenWarning: boolean;
};

export function escapeXml(value: unknown): string;
export function buildLaunchAgentPath(
  nodeBinDir: string,
  home: string,
  rawEnvPath?: string,
  exists?: (path: string) => boolean,
): string;
export function validateServiceOptions(raw?: ServiceOptionsInput): ValidatedServiceOptions;
export function renderLaunchAgentPlist(rawOptions?: ServiceOptionsInput): {
  xml: string;
  options: ValidatedServiceOptions;
};
export function parseServiceCliArgs(argv: string[]): {
  action: string;
  dryRun: boolean;
  tailscale: boolean;
  out?: string;
  host?: string;
  port?: string;
  label?: string;
  repoDir?: string;
  nodeBin?: string;
  logDir?: string;
  vaultDir?: string;
  workspaceDb?: string;
  runtimeConfig?: string;
  workspaceScope?: string;
  allowedOrigins?: string;
  accessToken?: string;
  help: boolean;
};
