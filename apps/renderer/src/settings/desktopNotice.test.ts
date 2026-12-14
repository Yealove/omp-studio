import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetAppSettingsForTests, updateAppSettings } from "./appSettings";
import { desktopNotice } from "./desktopNotice";

const notify = vi.fn(async () => {});
const syncAttention = vi.fn(async () => {});

/** `rich` = Main's `DesktopNotificationService` is reachable and owns the policy decision. */
function installChrome(rich: boolean): void {
  Object.defineProperty(globalThis, "ompStudioChrome", {
    value: rich ? { notify, syncAttention } : { notify },
    configurable: true,
  });
}

beforeEach(() => {
  __resetAppSettingsForTests(null);
  notify.mockClear();
  syncAttention.mockClear();
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "ompStudioChrome");
  vi.restoreAllMocks();
});

it("follows the always policy while the window has focus", () => {
  installChrome(false);
  updateAppSettings({ notifyPolicy: "always" });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  expect(desktopNotice("task", "Task finished")).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("keeps the watched session in-app under smart policy but pops other sessions", () => {
  installChrome(false);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  expect(desktopNotice("task", "Task finished", undefined, { activeSession: true })).toBe(false);
  expect(desktopNotice("task", "Task finished", undefined, { activeSession: false })).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("blocks focused delivery under the unfocused policy", () => {
  installChrome(false);
  updateAppSettings({ notifyPolicy: "unfocused" });
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  expect(desktopNotice("task", "Task finished", undefined, { activeSession: false })).toBe(false);
  focus.mockReturnValue(false);
  expect(desktopNotice("task", "Task finished", undefined, { activeSession: false })).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("leaves the focus decision to Main when its policy engine is present", () => {
  installChrome(true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  expect(desktopNotice("task", "Task finished", undefined, { activeSession: true })).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("respects the task notification preference", () => {
  installChrome(false);
  updateAppSettings({ notifyTaskDone: false });
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  expect(desktopNotice("task", "Task finished")).toBe(false);
  expect(notify).not.toHaveBeenCalled();
});

it("does not focus-gate approval notices", () => {
  installChrome(false);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  expect(desktopNotice("ask", "Confirmation required")).toBe(true);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Confirmation required", kind: "confirm" }));
});
