import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { BrowserObservationInput } from "@omp-studio/studio-protocol";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { PREVIEW_BROWSER_IMAGE } from "../preview/browserPreview";
import type { Copy } from "./BrowserToolbar";
import type { NativeBrowserFrame as Frame, NativeBrowserFrames, NativeBrowserState } from "./useNativeBrowserObservation";
const noFrames = () => () => {};

/**
 * Background Chrome tabs can return an all-white surface to a screenshot pump.
 * A blank probe is acknowledged so the pump advances, but it never replaces the
 * last real frame on screen.
 */
function blankCapture(image: HTMLImageElement): boolean {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return false;
    context.drawImage(image, 0, 0, 8, 8);
    const pixels = context.getImageData(0, 0, 8, 8).data;
    let white = 0;
    for (let at = 0; at < pixels.length; at += 4) if (pixels[at]! > 245 && pixels[at + 1]! > 245 && pixels[at + 2]! > 245) white++;
    return white >= 62;
  } catch {
    return false;
  }
}

/** Account for letterboxing in capture pixels; the Runtime maps this fraction into the unchanged CSS viewport. */
export function browserFramePoint(rect: { left: number; top: number; width: number; height: number }, image: { width: number; height: number }, x: number, y: number): { x: number; y: number } | undefined {
  if (!rect.width || !rect.height || !image.width || !image.height) return;
  const scale = Math.min(rect.width / image.width, rect.height / image.height), width = image.width * scale, height = image.height * scale;
  const left = rect.left + (rect.width - width) / 2, top = rect.top + (rect.height - height) / 2;
  if (x < left || y < top || x >= left + width || y >= top + height) return;
  return { x: (x - left) / width, y: (y - top) / height };
}

type FrameLayer = { src: string; frame: Frame };

/** A real capture, not an iframe/reopened URL. The text input exists only for keyboard/IME delivery to this view. */
export function NativeBrowserFrame({ frame: suppliedFrame, frames, state, preview, connecting, paused, error, copy, resume, acknowledge, input, onDecodeError, onAddress }: {
  frame?: Frame | undefined; frames?: NativeBrowserFrames | undefined; state?: NativeBrowserState | undefined; preview: boolean; connecting: boolean; paused: boolean; error: string; copy: Copy;
  resume(): void; acknowledge(frame: Frame): Promise<void>; input(action: BrowserObservationInput): Promise<void>; onDecodeError(): void; onAddress(): void;
}) {
  const document = useSurfaceDocument(), view = document.defaultView;
  const frame = useSyncExternalStore(frames?.subscribe ?? noFrames, frames?.getSnapshot ?? (() => suppliedFrame));
  const picture = useRef<HTMLImageElement>(null), keyboard = useRef<HTMLTextAreaElement>(null), composing = useRef(false), compositionEvent = useRef<Event | null>(null);
  const human = state?.control === "human" && (preview || !!frame);
  const active = useRef(human); active.current = human;
  const queuedWheel = useRef<{ x: number; y: number; deltaX: number; deltaY: number; sequence: number } | undefined>(undefined);
  const wheelFrame = useRef(0);
  const [decodeError, setDecodeError] = useState("");
  /**
   * Two persistent image layers. A new frame is decoded on the hidden layer while
   * the last real one stays visible, then the layers swap. Changing `src` on the
   * visible image would let Chromium paint it white until its decode finishes.
   */
  const [layers, setLayers] = useState<[FrameLayer | undefined, FrameLayer | undefined]>([undefined, undefined]);
  const [activeLayer, setActiveLayer] = useState<0 | 1>(0);
  const acknowledged = useRef<string | undefined>(undefined);
  const layersRef = useRef(layers); layersRef.current = layers;
  const activeRef = useRef(activeLayer); activeRef.current = activeLayer;
  const shown = layers[activeLayer];
  const shownFrame = shown?.frame;
  const latest = useRef(shownFrame); latest.current = shownFrame;
  useEffect(() => { setDecodeError(""); }, [frame?.sequence]);
  const src = preview ? PREVIEW_BROWSER_IMAGE : frame ? `data:image/jpeg;base64,${frame.data}` : undefined;
  useEffect(() => {
    if (!src || !frame) return;
    const current = layersRef.current;
    if (current[0]?.src === src || current[1]?.src === src) return;
    const slot: 0 | 1 = activeRef.current === 0 ? 1 : 0;
    setLayers(previous => {
      const next: [FrameLayer | undefined, FrameLayer | undefined] = [previous[0], previous[1]];
      next[slot] = { src, frame };
      return next;
    });
    // Nothing decoded yet: present the incoming layer immediately.
    if (!current[activeRef.current]) setActiveLayer(slot);
  }, [src, frame]);
  const acknowledgeOnce = (target: Frame) => {
    const key = `${target.observationId}:${target.sequence}`;
    if (acknowledged.current === key) return;
    acknowledged.current = key;
    void acknowledge(target);
  };
  useEffect(() => {
    const image = picture.current;
    if (!image || !human || !shownFrame || !view) return;
    const wheel = (event: WheelEvent) => {
      const current = latest.current;
      if (!current || !active.current) return;
      const point = browserFramePoint(image.getBoundingClientRect(), current, event.clientX, event.clientY);
      if (!point) return;
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? current.cssHeight ?? current.height : 1;
      const previous = queuedWheel.current;
      queuedWheel.current = { ...point, sequence: current.sequence, deltaX: Math.max(-2048, Math.min(2048, (previous?.sequence === current.sequence ? previous.deltaX : 0) + event.deltaX * factor)),
        deltaY: Math.max(-2048, Math.min(2048, (previous?.sequence === current.sequence ? previous.deltaY : 0) + event.deltaY * factor)) };
      if (!wheelFrame.current) wheelFrame.current = view.requestAnimationFrame(() => {
        wheelFrame.current = 0;
        const next = queuedWheel.current; queuedWheel.current = undefined;
        if (next && active.current && next.sequence === latest.current?.sequence) void input({ kind: "wheel", ...next });
      });
    };
    image.addEventListener("wheel", wheel, { passive: false });
    return () => { image.removeEventListener("wheel", wheel); view.cancelAnimationFrame(wheelFrame.current); wheelFrame.current = 0; queuedWheel.current = undefined; };
  }, [human, !!shownFrame, input, view]);
  if (paused || !shown) return <div className="mb-state" role={error || decodeError ? "alert" : "status"}>
    <strong>{paused ? copy("已停止同页观察", "Same-page viewing stopped") : connecting ? copy("正在连接原生页面…", "Connecting to the native page…") : error ? copy("无法观察原生页面", "Native page observation unavailable") : copy("等待同页画面…", "Waiting for the same-page image…")}</strong>
    <p>{error || decodeError || copy("CLI 的标签、DOM 和登录状态保持不变；这里不会另开网页。", "The CLI tab, DOM and sign-in stay unchanged. Viewing never opens another page.")}</p>
    {!connecting ? <button type="button" className="btn small outline" onClick={resume}>{copy("继续观察", "Resume viewing")}</button> : null}
  </div>;
  return <div className={`mb-native-frame${human ? " is-controlled" : ""}`} role="group" aria-label={copy("同一原生标签的实时画面", "Live image of the same native tab")}
    onMouseDown={event => {
      if (!human || !shownFrame) return;
      const image = picture.current;
      const point = image && browserFramePoint(image.getBoundingClientRect(), shownFrame, event.clientX, event.clientY);
      if (!point || (event.button !== 0 && event.button !== 2)) return;
      event.preventDefault(); keyboard.current?.focus({ preventScroll: true });
      void input({ kind: "click", sequence: shownFrame.sequence, ...point, button: event.button === 2 ? "right" : "left" });
    }} onContextMenu={event => { if (human) event.preventDefault(); }}>
    {[0, 1].map(index => {
      const layer = layers[index as 0 | 1];
      if (!layer) return null;
      const isActive = index === activeLayer;
      return <img key={index} ref={isActive ? picture : undefined} className={`mb-native-layer${isActive ? " is-active" : ""}`}
        src={layer.src} alt={isActive ? copy("当前原生浏览器画面", "Current native browser image") : ""} aria-hidden={isActive ? undefined : "true"}
        draggable={false} decoding="async"
        onLoad={event => {
          if (event.currentTarget.currentSrc && event.currentTarget.currentSrc !== layer.src) return;
          if (!isActive) {
            // An all-white surface (or a screenshot that collapsed to a tiny JPEG)
            // is a throttled background tab, not the page; acknowledge it so the
            // pump advances and keep the last real frame on top.
            const blank = shown && (blankCapture(event.currentTarget) || layer.frame.data.length * 4 < shown.frame.data.length);
            if (blank) { acknowledgeOnce(layer.frame); return; }
            setActiveLayer(index as 0 | 1);
          }
          acknowledgeOnce(layer.frame);
        }}
        onError={() => { setDecodeError(copy("原生画面无法解码", "Native image could not be decoded")); onDecodeError(); }} />;
    })}
    <textarea ref={keyboard} className="mb-native-input" aria-label={copy("向原生页面输入；Esc 退出键盘控制", "Input to the native page; Escape leaves keyboard control")} tabIndex={human ? 0 : -1} readOnly={!human} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
      onCompositionStart={() => { composing.current = true; compositionEvent.current = null; }}
      onCompositionEnd={event => { composing.current = false; compositionEvent.current = event.nativeEvent; if (human && shownFrame && event.data) void input({ kind: "text", sequence: shownFrame.sequence, text: event.data.slice(0, 16384) }); event.currentTarget.value = ""; }}
      onBeforeInput={event => {
        const native = event.nativeEvent as InputEvent;
        if (native === compositionEvent.current || native.inputType === "insertFromComposition") { event.preventDefault(); return; }
        if (!human || !shownFrame || composing.current || native.isComposing || !native.data) return;
        event.preventDefault(); void input({ kind: "text", sequence: shownFrame.sequence, text: native.data.slice(0, 16384) });
      }} onChange={event => {
        if (composing.current || !human || !shownFrame) return;
        // Browsers without beforeinput still deliver committed text once; normally the prevented event never reaches here.
        if (event.currentTarget.value) void input({ kind: "text", sequence: shownFrame.sequence, text: event.currentTarget.value.slice(0, 16384) });
        event.currentTarget.value = "";
      }} onPaste={event => { if (human && shownFrame) { event.preventDefault(); void input({ kind: "text", sequence: shownFrame.sequence, text: event.clipboardData.getData("text/plain").slice(0, 16384) }); } }}
      onKeyDown={event => {
        if (!human || !shownFrame || composing.current || event.nativeEvent.isComposing || event.key === "Process") return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") { event.preventDefault(); onAddress(); return; }
        if ([...event.key].length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) return;
        event.preventDefault();
        void input({ kind: "key", sequence: shownFrame.sequence, key: event.key, code: event.code, modifiers: (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0) });
        if (event.key === "Escape") event.currentTarget.blur();
      }} />
    {human ? <span className="mb-native-input-hint">{copy("点击画面后输入 · Esc 退出键盘", "Click to type · Esc leaves the keyboard")}</span> : null}
  </div>;
}
