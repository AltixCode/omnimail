import { EventEmitter } from "events";

export interface StreamEvent {
  type:
    | "new-message"
    | "message-updated"
    | "message-deleted"
    | "sync-status"
    | "folder-updated"
    | "calendar-updated"
    | "scheduled-updated"
    | "accounts-changed"
    | "heartbeat";
  data: any;
  timestamp: string;
}

class MailEventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(200);
  }

  broadcast(type: StreamEvent["type"], data: any) {
    const payload: StreamEvent = {
      type,
      data,
      timestamp: new Date().toISOString(),
    };
    this.emit("stream-event", payload);
  }
}

const globalForEventBus = globalThis as unknown as {
  mailEventBus: MailEventBus | undefined;
};

// Kept on globalThis in every environment, not just dev: route handlers and
// instrumentation can be bundled separately, and a second bus would mean a
// worker broadcasting into a bus no SSE stream listens to.
export const eventBus = (globalForEventBus.mailEventBus ??= new MailEventBus());

export default eventBus;
