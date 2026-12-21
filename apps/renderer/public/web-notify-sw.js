/* OMP Studio Web access notification click bridge. */
self.addEventListener("install", () => {
  self.skipWaiting();
});
self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = event.notification.data && event.notification.data.target;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (!client.url.startsWith(self.location.origin) || !("focus" in client)) continue;
      await client.focus();
      client.postMessage({ type: "omp-notification-click", target: target ?? null });
      return;
    }
    await self.clients.openWindow("/m");
  })());
});
