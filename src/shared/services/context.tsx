import { createContext, useContext } from 'react';
import type { ProgressStore } from '../education/progress';
import type { EngineeringCore } from '../engineering/api';
import type { ProjectState, ProjectStore } from '../project/store';
import type { ComponentLibrary } from '../library/library';
import type { DeviceResourceManager } from '../resources/manager';
import type { SettingsState, SettingsStore } from '../settings/store';
import type { StudioManifest } from '../studio/contract';
import type { ValidationService } from '../validation/service';
import type { OfflineSupport } from './offline';

/** Built once in app/services.ts. The UI depends on this interface, not on how it is wired. */
export interface Services {
  projects: ProjectStore;
  settings: SettingsStore;
  /** The copy of the app kept on this device, and its updates. */
  offline: OfflineSupport;
  progress: ProgressStore;
  validation: ValidationService;
  /** How studios read and change projects. */
  engineering: EngineeringCore;
  /** Parts kept on this device, shared by every project. */
  library: ComponentLibrary;
  /** Heavy work and 3D quality go through this. */
  resources: DeviceResourceManager;
  studios: readonly StudioManifest[];
  /** False when nothing will survive closing the page. */
  storageDurable: boolean;
  /** Hands a file to the person. Resolves to false if they cancelled or it is not possible here. */
  saveFile(name: string, text: string): Promise<boolean>;
}

const ServicesContext = createContext<Services | null>(null);
export const ServicesProvider = ServicesContext.Provider;

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('ServicesProvider is missing');
  return services;
}

export const useProjects = <T,>(select: (state: ProjectState) => T): T => useServices().projects(select);
export const useSettings = <T,>(select: (state: SettingsState) => T): T => useServices().settings(select);
