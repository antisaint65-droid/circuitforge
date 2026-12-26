import type { StoreApi, UseBoundStore } from 'zustand';

export interface OfflineState {
  /** `ready` means the app is stored on this device and opens without internet. The 3D view joins it after its first use. */
  status: 'unsupported' | 'off' | 'preparing' | 'ready' | 'failed';
  /** A newer version is downloaded and waiting. */
  updateReady: boolean;
}

export type OfflineSupport = UseBoundStore<StoreApi<OfflineState>> & {
  /** Rejects when there is no internet. */
  checkForUpdate(): Promise<void>;
  /** Keeps the 3D view on the device as well. Asked for once it has been used, because most of the download is 3D. */
  keep3d(): void;
  /** Switches to the waiting version and reloads. */
  useUpdate(): void;
};
