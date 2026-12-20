import { afterEach, expect, it, vi } from "vitest";
import { activityHub } from "../notifications/activityStore";
import { requestWebNotificationPermission, showBrowserNotification, webNotificationPermission } from "./notifications";

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => FakeNotification.permission);
  static instances: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly title: string, readonly options?: NotificationOptions) {
    FakeNotification.instances.push(this);
  }
}

function stubNotification(permission: NotificationPermission): void {
  FakeNotification.permission = permission;
  FakeNotification.requestPermission = vi.fn(async () => FakeNotification.permission);
  FakeNotification.instances = [];
  vi.stubGlobal("Notification", FakeNotification);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reports unsupported environments and does not construct a notification", async () => {
  vi.stubGlobal("Notification", undefined);
  expect(webNotificationPermission()).toBe("unsupported");
  expect(await requestWebNotificationPermission()).toBe("unsupported");
  expect(await showBrowserNotification({ title: "Task completed" })).toBe(false);
});

it("waits for an explicit trigger before asking permission", async () => {
  stubNotification("default");
  expect(await showBrowserNotification({ title: "Task completed", body: "Done" })).toBe(false);
  expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
  expect(FakeNotification.instances).toHaveLength(0);

  FakeNotification.requestPermission.mockImplementation(async () => {
    FakeNotification.permission = "granted";
    return "granted";
  });
  expect(await showBrowserNotification({ title: "Test", body: "OK", silent: true, dedupeKey: "test:1", force: true })).toBe(true);
  expect(FakeNotification.requestPermission).toHaveBeenCalledOnce();
  expect(FakeNotification.instances).toHaveLength(1);
  expect(FakeNotification.instances[0]?.title).toBe("Test");
  expect(FakeNotification.instances[0]?.options).toMatchObject({ body: "OK", silent: true, tag: "test:1" });
});

it("does not notify when permission is denied and navigates on click", async () => {
  stubNotification("denied");
  expect(await showBrowserNotification({ title: "Blocked" })).toBe(false);
  expect(FakeNotification.instances).toHaveLength(0);

  stubNotification("granted");
  const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
  const navigate = vi.spyOn(activityHub, "navigate").mockImplementation(() => {});
  expect(await showBrowserNotification({ title: "Done", target: { route: "workbench", sessionId: "session" } })).toBe(true);
  const notification = FakeNotification.instances[0];
  expect(notification).toBeTruthy();
  notification?.onclick?.();
  expect(focus).toHaveBeenCalled();
  expect(notification?.close).toHaveBeenCalled();
  expect(navigate).toHaveBeenCalledWith({ route: "workbench", sessionId: "session" });
});
