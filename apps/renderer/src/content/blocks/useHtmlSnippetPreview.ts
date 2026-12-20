import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { openHtmlPreview, releaseHtmlPreview } from "../../files/htmlPreviewBackend";

export interface HtmlSnippetDiagnostic {
  kind: "error" | "resource";
  message: string;
  line?: number;
}

export interface HtmlSnippetPreviewState {
  frameRef: RefObject<HTMLIFrameElement | null>;
  url: string;
  loading: boolean;
  error: string;
  diagnostics: HtmlSnippetDiagnostic[];
  clearDiagnostics: () => void;
}

export function useHtmlSnippetPreview({ html, zh }: { html: string; zh: boolean }): HtmlSnippetPreviewState {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [diagnostics, setDiagnostics] = useState<HtmlSnippetDiagnostic[]>([]);
  const generation = useRef(0);
  const currentId = useRef<string | null>(null);
  const zhRef = useRef(zh);
  zhRef.current = zh;

  const releaseCurrent = useCallback(() => {
    const id = currentId.current;
    currentId.current = null;
    if (id) void releaseHtmlPreview(id);
  }, []);

  const clearDiagnostics = useCallback(() => setDiagnostics([]), []);

  useEffect(() => {
    const activeGeneration = ++generation.current;
    releaseCurrent();
    setUrl("");
    setLoading(true);
    setError("");
    setDiagnostics([]);
    void openHtmlPreview({ kind: "content", html, scriptsEnabled: true }, zhRef.current).then(handle => {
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
    return () => {
      generation.current += 1;
      releaseCurrent();
    };
  }, [html, releaseCurrent]);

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
        setDiagnostics(previous => [...previous.slice(-19), { kind: "error", message: value.message as string, ...(line ? { line } : {}) }]);
      } else if (value.kind === "omp-html-resource-error") {
        if (typeof value.path !== "string" || !value.path) return;
        setDiagnostics(previous => [...previous.slice(-19), { kind: "resource", message: value.path as string }]);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  return {
    frameRef,
    url,
    loading,
    error,
    diagnostics,
    clearDiagnostics,
  };
}