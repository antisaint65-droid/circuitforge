import type { Result } from '../core/result';

/** The port a compiler plugs into: a remote service, a WebAssembly build or a native plugin. */
export interface FirmwareToolchain {
  readonly id: string;
  readonly platforms: readonly string[];
  build(request: FirmwareBuildRequest, signal: AbortSignal): Promise<Result<FirmwareBinary, BuildDiagnostic[]>>;
}

export interface FirmwareBuildRequest {
  platform: string;
  files: { path: string; content: string }[];
}

/** What a toolchain returns. Stored as a FirmwareImage record, which adds identity, origin and a checksum. */
export interface FirmwareBinary {
  format: 'hex' | 'bin' | 'uf2' | 'elf';
  data: Uint8Array;
}

export interface BuildDiagnostic {
  severity: 'error' | 'warning';
  message: string;
  path?: string;
  line?: number;
}

/** The port hardware access plugs into: Web Serial, WebUSB or a Capacitor plugin. */
export interface DeviceTransport {
  readonly id: string;
  isSupported(): boolean;
  connect(): Promise<Result<DeviceConnection>>;
}

export interface DeviceConnection {
  flash(image: FirmwareBinary, onProgress: (fraction: number) => void): Promise<Result<void>>;
  readSerial(onData: (chunk: Uint8Array) => void): () => void;
  close(): Promise<void>;
}
