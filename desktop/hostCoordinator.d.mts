import type { ChildProcess, SpawnOptions } from "node:child_process";

export function isAllowedExternalUrl(
  rawUrl: unknown,
  localOrigin?: string,
): boolean;

export type DesktopDataPaths = {
  dataDir: string;
  workspaceDb: string;
  runtimeConfig: string;
  vaultDir: string;
  companionDevicesFile: string;
};

export function resolveDesktopDataPaths(
  env?: NodeJS.ProcessEnv,
  opts?: {
    platform?: NodeJS.Platform;
    home?: string;
    exists?: (p: string) => boolean;
  },
): DesktopDataPaths;

export type ProbeResult = {
  healthy: boolean;
  endpoint?: string;
  desktopName?: string;
};

export function probeUnappServer(
  baseUrl: string,
  opts?: {
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<ProbeResult>;

export function terminateProcessTree(
  child: ChildProcess | null | undefined,
  opts?: {
    platform?: NodeJS.Platform;
    graceMs?: number;
  },
): Promise<void>;

export type DesktopHostStatus = {
  mode: "idle" | "attached" | "managed";
  baseUrl: string;
  host: string;
  port: number;
  pid: number | null;
};

export type DesktopHostCoordinatorOptions = {
  host?: string;
  port?: number;
  serverScriptPath?: string;
  bundleDir?: string;
  staticDir?: string;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  buildChildEnv?: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  probeFn?: typeof probeUnappServer;
  spawnFn?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ChildProcess;
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
  onLog?: (msg: string) => void;
};

export class DesktopHostCoordinator {
  constructor(opts?: DesktopHostCoordinatorOptions);
  getStatus(): DesktopHostStatus;
  start(): Promise<DesktopHostStatus>;
  stop(): Promise<{ stopped: boolean; mode: "idle" | "attached" | "managed" }>;
}
