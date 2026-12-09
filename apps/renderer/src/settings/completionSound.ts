/**
 * 对话完成提示音（App 级，非 Host 能力）。
 *
 * 用 Web Audio 合成一段短提示音，避免打包音频资源、外部路径和自动播放的
 * 资源加载问题。Context 懒创建；浏览器尚未解锁音频时静默失败，不重试、
 * 不循环。多个会话在短时间完成时由冷却窗口合并成一次。
 */

let context: AudioContext | undefined;
let lastPlayedAt = 0;

const COOLDOWN_MS = 1_000;
const VOLUME = 0.12;
const TONES: ReadonlyArray<readonly [frequency: number, offsetMs: number, durationMs: number]> = [
  [880, 0, 90],
  [1174.66, 110, 120],
];

type AudioContextCtor = new () => AudioContext;

function contextCtor(): AudioContextCtor | undefined {
  const scope = globalThis as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext;
}

/** Play the completion chime once per cooldown window. Never throws. */
export function playCompletionSound(now: number = Date.now()): void {
  if (now - lastPlayedAt < COOLDOWN_MS) return;
  const Ctor = contextCtor();
  if (Ctor === undefined) return;
  lastPlayedAt = now;
  try {
    context ??= new Ctor();
    if (context.state === "suspended") void context.resume().catch(() => {});
    const start = context.currentTime;
    for (const [frequency, offsetMs, durationMs] of TONES) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + offsetMs / 1000;
      const endsAt = at + durationMs / 1000;
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(VOLUME, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, endsAt);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(endsAt + 0.02);
    }
  } catch {
    /* 音频不可用时静默；通知不受影响。 */
  }
}

export function __resetCompletionSoundForTests(): void {
  context = undefined;
  lastPlayedAt = 0;
}
