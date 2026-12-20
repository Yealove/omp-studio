import type { ChromeNotifyInput } from "../../../desktop/src/chrome-notify-shared";
import { activityHub } from "../notifications/activityStore";

export type WebNotificationPermission = NotificationPermission | "unsupported";

function notificationApi(): typeof Notification | undefined {
  return typeof globalThis.Notification === "function" ? globalThis.Notification : undefined;
}

export function webNotificationPermission(): WebNotificationPermission {
  return notificationApi()?.permission ?? "unsupported";
}

export async function requestWebNotificationPermission(): Promise<WebNotificationPermission> {
  const api = notificationApi();
  if (!api) return "unsupported";
  if (api.permission !== "default") return api.permission;
  try {
    return await api.requestPermission();
  } catch {
    return api.permission;
  }
}

/**
 * Browser counterpart of Main's `DesktopNotificationService`. Focus/DND policy
 * is decided before this call by `desktopNotice`; this only turns an approved
 * notice into a Web Notification. Permission is requested only for explicit
 * triggers (`force`, i.e. the settings test button) because browsers reject
 * permission prompts that lack a user gesture.
 */
export async function showBrowserNotification(payload: ChromeNotifyInput): Promise<boolean> {
  const api = notificationApi();
  if (!api) return false;
  let permission: WebNotificationPermission = api.permission;
  if (permission === "default" && payload.force) permission = await requestWebNotificationPermission();
  if (permission !== "granted") return false;
  try {
    const notification = new api(payload.title, {
      ...(payload.body === undefined ? {} : { body: payload.body }),
      ...(payload.silent === undefined ? {} : { silent: payload.silent }),
      ...(payload.dedupeKey === undefined ? {} : { tag: payload.dedupeKey }),
    });
    notification.onclick = () => {
      window.focus();
      notification.close();
      if (payload.target) activityHub.navigate(payload.target);
    };
    return true;
  } catch {
    return false;
  }
}
