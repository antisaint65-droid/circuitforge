import type { StoreApi, UseBoundStore } from 'zustand';

export interface OfflineState {
  /** `ready` means the whole app is stored on this device and opens without internet. */
  status: 'unsupported' | 'off' | 'preparing' | 'ready' | 'failed';
  /** A newer version is downloaded and waiting. */
  updateReady: boolean;
}

export type OfflineSupport = UseBoundStore<StoreApi<OfflineState>> & {
  /** Rejects when there is no internet. */
  checkForUpdate(): Promise<void>;
  /** Switches to the waiting version and reloads. */
  useUpdate(): void;
};
