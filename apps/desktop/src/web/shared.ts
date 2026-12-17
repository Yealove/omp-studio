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

export interface WebStatus {
  deviceId?: string;
  origin: string;
  lanOrigin?: string;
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
  listen(ip?: string): Promise<WebStatus>;
  exportCertificate(): Promise<boolean>;
  onControl(listener: (state: ControlState) => void): () => void;
}

export const WEB_ACCESS_CHANNEL = "omp-studio:web-access";
export const WEB_CONTROL_CHANNEL = "omp-studio:web-control";
