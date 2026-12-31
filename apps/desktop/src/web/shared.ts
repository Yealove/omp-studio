import type { ControlState } from "./control.js";
import type { RemoteServiceEvent } from "../remote/shared.js";
import type { HtmlPreviewHandle, HtmlPreviewOpenInput } from "../file-viewer-shared.js";

/** Desktop-backed remote execution targets forwarded to browser clients. */
export interface WebRemoteBridge {
  invoke(action: string, input?: unknown): Promise<unknown>;
  subscribe(listener: (event: RemoteServiceEvent) => void): () => void;
}

export interface WebDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
}

export const DEFAULT_WEB_PORT = 8560;

export interface WebStatus {
  deviceId?: string;
  /** Concrete URL for this browser; pairing uses a LAN address when one exists. */
  origin: string;
  /** Bind address. `0.0.0.0` listens on every network interface. */
  ip: string;
  port: number;
  /** HTTPS is used when bound to a specific LAN address; `0.0.0.0` uses HTTP. */
  secure: boolean;
  fingerprint?: string;
  addresses: string[];
  devices: WebDevice[];
  control: ControlState;
  /** Whether a persistent access password is configured on the Host. */
  password?: boolean;
}

export interface WebAccessApi {
  openHtmlPreview?(input: HtmlPreviewOpenInput): Promise<HtmlPreviewHandle>;
  releaseHtmlPreview?(id: string): Promise<void>;
  status(): Promise<WebStatus>;
  takeControl(): Promise<ControlState>;
  pair(): Promise<{ url: string; expiresAt: number; qr: string }>;
  /** Missing on desktop builds whose sandboxed preload predates the password setting. */
  setPassword?(password: string | null): Promise<void>;
  revoke(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  listen(input?: { ip?: string; port?: number }): Promise<WebStatus>;
  exportCertificate(): Promise<boolean>;
  onControl(listener: (state: ControlState) => void): () => void;
}

export const WEB_ACCESS_CHANNEL = "omp-studio:web-access";
export const WEB_CONTROL_CHANNEL = "omp-studio:web-control";
