// Handles clicks on new-mail notifications. Deliberately no fetch handler and no cache.
const ACTIONS = ["mark-read", "archive", "trash"];

self.addEventListener("notificationclick", (event) => {
  const { messageId, url } = event.notification.data || {};
  event.notification.close();

  if (ACTIONS.includes(event.action) && messageId) {
    event.waitUntil(
      fetch("/api/messages/batch", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageIds: [messageId], action: event.action }),
      })
        .then((res) => {
          if (!res.ok) throw new Error("Action failed");
        })
        .catch(() =>
          self.registration.showNotification("That did not work", {
            body: "Open OmniMail and try again.",
            icon: "/icon.svg",
          }),
        ),
    );
    return;
  }

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(([open]) => {
      if (!open) return self.clients.openWindow(url || "/");
      open.postMessage({ type: "notification-open", url });
      return open.focus();
    }),
  );
});
