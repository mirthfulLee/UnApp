import type { ServiceCapability } from "../ui/protocol.ts";
import type { DatasetMap, DatasetRecord, DatasetStatus } from "../ui/datasets.ts";

export type DatasetUpdatedEvent = {
  type: "dataset:updated";
  taskId: string;
  datasetId: string;
  status: DatasetStatus;
  revision: number;
};

export type CapabilityRevokedEvent = {
  type: "capability:revoked";
  capability: ServiceCapability;
  reason?: string;
  affected: Array<{ taskId: string; datasetId: string }>;
};

export type DataChannelEvent = DatasetUpdatedEvent | CapabilityRevokedEvent;

export interface DatasetPersistencePort {
  loadDatasets(taskId: string): Promise<DatasetMap | undefined>;
  saveDatasets(taskId: string, datasets: DatasetMap): Promise<void>;
  revokeCapability(capability: ServiceCapability): Promise<void>;
}

export class DataChannel {
  private listeners = new Set<(event: DataChannelEvent) => void>();
  private datasetListeners = new Map<string, Set<(event: DatasetUpdatedEvent) => void>>();
  private revokeListeners = new Set<(event: CapabilityRevokedEvent) => void>();

  private key = (taskId: string, datasetId: string) => `${taskId}::${datasetId}`;

  subscribe(listener: (event: DataChannelEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeDataset(
    taskId: string,
    datasetId: string,
    listener: (event: DatasetUpdatedEvent) => void,
  ): () => void {
    const k = this.key(taskId, datasetId);
    const set = this.datasetListeners.get(k) ?? new Set();
    set.add(listener);
    this.datasetListeners.set(k, set);
    return () => {
      set.delete(listener);
      if (!set.size) this.datasetListeners.delete(k);
    };
  }

  subscribeCapabilityRevocation(
    listener: (event: CapabilityRevokedEvent) => void,
  ): () => void {
    this.revokeListeners.add(listener);
    return () => {
      this.revokeListeners.delete(listener);
    };
  }

  emitDatasetUpdate(taskId: string, dataset: DatasetRecord): void {
    const event: DatasetUpdatedEvent = {
      type: "dataset:updated",
      taskId,
      datasetId: dataset.datasetId,
      status: dataset.status,
      revision: dataset.revision,
    };
    this.datasetListeners
      .get(this.key(taskId, dataset.datasetId))
      ?.forEach((fn) => fn(event));
    this.listeners.forEach((fn) => fn(event));
  }

  emitCapabilityRevoked(
    capability: ServiceCapability,
    affected: Array<{ taskId: string; datasetId: string }>,
    reason?: string,
  ): void {
    const event: CapabilityRevokedEvent = {
      type: "capability:revoked",
      capability,
      reason,
      affected,
    };
    this.revokeListeners.forEach((fn) => fn(event));
    this.listeners.forEach((fn) => fn(event));
  }

  reset(): void {
    this.listeners.clear();
    this.datasetListeners.clear();
    this.revokeListeners.clear();
  }
}

export const dataChannel = new DataChannel();
