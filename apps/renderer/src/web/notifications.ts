import type { ChromeNotifyInput } from "../../../desktop/src/chrome-notify-shared";
import { activityHub } from "../notifications/activityStore";

export type WebNotificationPermission = NotificationPermission | "unsupported";

function notificationApi(): typeof Notification | undefined {
  return typeof globalThis.Notification === "function" ? globalThis.Notification : undefined;
}

let notificationWorker: Promise<ServiceWorkerRegistration | undefined> | undefined;

function onWorkerMessage(event: MessageEvent): void {
  const data = event.data as { type?: unknown; target?: unknown } | null;
  if (data?.type !== "omp-notification-click") return;
  const target = data.target as Parameters<typeof activityHub.navigate>[0] | null | undefined;
  if (target) activityHub.navigate(target);
}

function notificationWorkerRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (notificationWorker) return notificationWorker;
  if (globalThis.OMP_STUDIO_WEB_ENTRY !== true || !("serviceWorker" in navigator)) {
    return Promise.resolve(undefined);
  }
  notificationWorker = (async () => {
    try {
      navigator.serviceWorker.addEventListener("message", onWorkerMessage);
      const timeout = Promise.withResolvers<undefined>();
      const timer = setTimeout(() => timeout.resolve(undefined), 2_500);
      let registration: ServiceWorkerRegistration | undefined;
      try {
        registration = await Promise.race([
          navigator.serviceWorker.register("/web-notify-sw.js", { scope: "/" })
            .then(() => navigator.serviceWorker.ready),
          timeout.promise,
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (!registration) notificationWorker = undefined;
      return registration;
    } catch {
      notificationWorker = undefined;
      return undefined;
    }
  })();
  return notificationWorker;
}

/** Test seam for clearing the cached worker registration between cases. */
export function __resetWebNotificationForTests(): void {
  notificationWorker?.then(() => {}, () => {});
  notificationWorker = undefined;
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
  const options: NotificationOptions = {
    ...(payload.body === undefined ? {} : { body: payload.body }),
    ...(payload.silent === undefined ? {} : { silent: payload.silent }),
    ...(payload.dedupeKey === undefined ? {} : { tag: payload.dedupeKey }),
  };
  // Chrome on Android (and some embedded browsers) reject the Notification
  // constructor; only a service worker registration may show notifications there.
  const worker = await notificationWorkerRegistration();
  if (worker) {
    try {
      await worker.showNotification(payload.title, {
        ...options,
        ...(payload.target === undefined ? {} : { data: { target: payload.target } }),
      });
      return true;
    } catch {
      // fall through to the constructor where it is supported
    }
  }
  try {
    const notification = new api(payload.title, options);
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
