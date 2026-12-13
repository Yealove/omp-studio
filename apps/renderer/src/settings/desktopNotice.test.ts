import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetAppSettingsForTests, updateAppSettings } from "./appSettings";
import { desktopNotice } from "./desktopNotice";

const notify = vi.fn(async () => {});

beforeEach(() => {
  __resetAppSettingsForTests(null);
  notify.mockClear();
  Object.defineProperty(globalThis, "ompStudioChrome", { value: { notify }, configurable: true });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "ompStudioChrome");
  vi.restoreAllMocks();
});

it("allows task completion notices while the window has focus only when opted in", () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  expect(desktopNotice("task", "Task finished")).toBe(false);
  expect(desktopNotice("task", "Task finished", undefined, { allowFocused: true })).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("keeps long-task notices unfocused-only even when allowFocused is passed", () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  expect(desktopNotice("longTask", "Still running", undefined, { allowFocused: true })).toBe(false);
  expect(notify).not.toHaveBeenCalled();
});

it("respects the task notification preference", () => {
  updateAppSettings({ notifyTaskDone: false });
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  expect(desktopNotice("task", "Task finished", undefined, { allowFocused: true })).toBe(false);
  expect(notify).not.toHaveBeenCalled();
});

it("does not focus-gate approval notices", () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  expect(desktopNotice("ask", "Confirmation required")).toBe(true);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Confirmation required", kind: "confirm" }));
});
