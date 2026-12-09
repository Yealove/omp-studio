import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetCompletionSoundForTests, playCompletionSound } from "./completionSound";

const start = vi.fn();
const stop = vi.fn();
const createOscillator = vi.fn(() => ({
  type: "sine",
  frequency: { setValueAtTime: vi.fn() },
  connect: vi.fn(function (this: unknown) { return this; }),
  start,
  stop,
}));
const createGain = vi.fn(() => ({
  gain: {
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  },
  connect: vi.fn(function (this: unknown) { return this; }),
}));

class FakeAudioContext {
  state = "running" as AudioContextState;
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {});
  createOscillator = createOscillator;
  createGain = createGain;
}

beforeEach(() => {
  __resetCompletionSoundForTests();
  start.mockClear();
  stop.mockClear();
  createOscillator.mockClear();
  createGain.mockClear();
  Object.defineProperty(globalThis, "AudioContext", { value: FakeAudioContext, configurable: true });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "AudioContext");
});

it("plays two short tones and coalesces rapid completions", () => {
  playCompletionSound(1_000);
  expect(createOscillator).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledTimes(2);
  playCompletionSound(1_500);
  expect(createOscillator).toHaveBeenCalledTimes(2);
  playCompletionSound(2_100);
  expect(createOscillator).toHaveBeenCalledTimes(4);
});

it("silently skips when Web Audio is unavailable", () => {
  Reflect.deleteProperty(globalThis, "AudioContext");
  expect(() => playCompletionSound(10_000)).not.toThrow();
});
