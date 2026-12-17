import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { openHtmlPreview, releaseHtmlPreview } from "./htmlPreviewBackend";

export interface HtmlPreviewDiagnostic {
  kind: "error" | "resource";
  message: string;
  line?: number;
}

export type HtmlPreviewViewport = "responsive" | "phone" | "tablet";

export interface HtmlPreviewOptions {
  preview: boolean;
  active: boolean;
  zh: boolean;
  text: string;
  path: string;
  targetId: string | null;
  workspaceId: string;
  source?: "system" | undefined;
}

export interface HtmlPreviewController {
  frameRef: RefObject<HTMLIFrameElement | null>;
  url: string;
  loading: boolean;
  error: string;
  diagnostics: HtmlPreviewDiagnostic[];
  clearDiagnostics: () => void;
  autoRefresh: boolean;
  setAutoRefresh: (value: boolean) => void;
  zoom: number;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  viewport: HtmlPreviewViewport;
  setViewport: (value: HtmlPreviewViewport) => void;
  hasScripts: boolean;
  scriptsEnabled: boolean;
  needsPermission: boolean;
  workspaceTrusted: boolean;
  allowOnce: () => void;
  trustWorkspace: () => void;
  untrustWorkspace: () => void;
  run: () => void;
}

const TRUST_KEY = "omp.htmlPreview.trustedWorkspaces";
const ZOOM_STEPS = [50, 67, 75, 90, 100, 110, 125, 150, 175, 200];

function trustKey(options: Pick<HtmlPreviewOptions, "targetId" | "source" | "workspaceId">): string {
  return JSON.stringify([options.targetId ?? "", options.source ?? "workspace", options.workspaceId]);
}

function readTrusted(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TRUST_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function persistTrusted(values: string[]): void {
  try {
    localStorage.setItem(TRUST_KEY, JSON.stringify(values));
  } catch {
    // Storage can be unavailable in sandboxed or private contexts; trust remains in memory.
  }
}

function nextZoom(current: number, step: number): number {
  const index = ZOOM_STEPS.indexOf(current);
  if (index < 0) return 100;
  return ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, index + step))] ?? 100;
}

export function useHtmlPreview(options: HtmlPreviewOptions): HtmlPreviewController {
  const { preview, active, zh, text, path, targetId, workspaceId, source } = options;
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [diagnostics, setDiagnostics] = useState<HtmlPreviewDiagnostic[]>([]);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [viewport, setViewport] = useState<HtmlPreviewViewport>("responsive");
  const [trusted, setTrusted] = useState<string[]>(() => readTrusted());
  const [allowOnce, setAllowOnce] = useState(false);
  const key = trustKey(options);
  const hasScripts = /<script\b|[\s"'`]on[a-z]+\s*=|javascript\s*:/i.test(text);
  const workspaceTrusted = trusted.includes(key);
  const scriptsEnabled = hasScripts && (workspaceTrusted || allowOnce);
  const needsPermission = !preview && hasScripts && !workspaceTrusted && !allowOnce;

  useEffect(() => {
    setAllowOnce(false);
  }, [key, path]);

  const allowOnceForView = useCallback(() => setAllowOnce(true), []);
  const trustWorkspace = useCallback(() => {
    if (preview || trusted.includes(key)) return;
    const next = [...trusted, key];
    setTrusted(next);
    persistTrusted(next);
  }, [key, preview, trusted]);
  const untrustWorkspace = useCallback(() => {
    const next = trusted.filter(value => value !== key);
    setTrusted(next);
    persistTrusted(next);
  }, [key, trusted]);
  const clearDiagnostics = useCallback(() => setDiagnostics([]), []);
  const generation = useRef(0);
  const currentId = useRef<string | null>(null);
  const paramsRef = useRef({ text, path, targetId, workspaceId, source, scriptsEnabled, zh });
  paramsRef.current = { text, path, targetId, workspaceId, source, scriptsEnabled, zh };
  const autoRefreshRef = useRef(autoRefresh);
  autoRefreshRef.current = autoRefresh;
  const runRef = useRef<() => void>(() => {});

  const releaseCurrent = useCallback(() => {
    const id = currentId.current;
    currentId.current = null;
    if (id) void releaseHtmlPreview(id);
  }, []);

  const run = useCallback(() => runRef.current(), []);

  runRef.current = () => {
    const params = paramsRef.current;
    const activeGeneration = ++generation.current;
    const previous = currentId.current;
    currentId.current = null;
    if (previous) void releaseHtmlPreview(previous);
    setLoading(true);
    setError("");
    setDiagnostics([]);
    void openHtmlPreview({
      targetId: params.targetId,
      workspaceId: params.workspaceId,
      path: params.path,
      ...(params.source ? { source: params.source } : {}),
      html: params.text,
      scriptsEnabled: params.scriptsEnabled,
    }, params.zh).then(handle => {
      if (activeGeneration !== generation.current) {
        void releaseHtmlPreview(handle.id);
        return;
      }
      currentId.current = handle.id;
      setUrl(handle.url);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (activeGeneration !== generation.current) return;
      setLoading(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const lastRun = useRef<{ text: string; path: string; scriptsEnabled: boolean } | undefined>(undefined);
  useEffect(() => {
    if (!active || preview) {
      lastRun.current = undefined;
      generation.current += 1;
      releaseCurrent();
      setUrl("");
      setLoading(false);
      return;
    }
    const previous = lastRun.current;
    const current = { text, path, scriptsEnabled };
    lastRun.current = current;
    if (previous && !autoRefreshRef.current && previous.path === path && previous.scriptsEnabled === scriptsEnabled) {
      return;
    }
    const immediate = previous === undefined || previous.path !== path || previous.scriptsEnabled !== scriptsEnabled;
    const timer = setTimeout(() => runRef.current(), immediate ? 0 : 300);
    return () => clearTimeout(timer);
  }, [active, preview, text, path, scriptsEnabled, releaseCurrent]);

  useEffect(() => () => {
    generation.current += 1;
    const id = currentId.current;
    currentId.current = null;
    if (id) void releaseHtmlPreview(id);
  }, []);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const data: unknown = event.data;
      if (!data || typeof data !== "object") return;
      const value = data as { kind?: unknown; message?: unknown; path?: unknown; line?: unknown };
      if (value.kind === "omp-html-error") {
        if (typeof value.message !== "string" || !value.message) return;
        const line = typeof value.line === "number" ? value.line : undefined;
        setDiagnostics(previous => [...previous.slice(-199), { kind: "error", message: value.message as string, ...(line ? { line } : {}) }]);
      } else if (value.kind === "omp-html-resource-error") {
        if (typeof value.path !== "string" || !value.path) return;
        setDiagnostics(previous => [...previous.slice(-199), { kind: "resource", message: value.path as string }]);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  const zoomIn = useCallback(() => setZoom(current => nextZoom(current, 1)), []);
  const zoomOut = useCallback(() => setZoom(current => nextZoom(current, -1)), []);
  const resetZoom = useCallback(() => setZoom(100), []);

  return {
    frameRef,
    url,
    loading,
    error,
    diagnostics,
    clearDiagnostics,
    autoRefresh,
    setAutoRefresh,
    zoom,
    zoomIn,
    zoomOut,
    resetZoom,
    viewport,
    setViewport,
    hasScripts,
    scriptsEnabled,
    needsPermission,
    workspaceTrusted,
    allowOnce: allowOnceForView,
    trustWorkspace,
    untrustWorkspace,
    run,
  };
}
