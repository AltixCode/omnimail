import { NextRequest } from "next/server";
import eventBus, { StreamEvent } from "@/server/event-bus";
import imapWorkerPool from "@/server/imap-worker";
import caldavWorker from "@/server/caldav-worker";
import scheduledEmailWorker from "@/server/scheduled-worker";
import { getOrCreateDefaultUser } from "@/lib/user";
import { createEventGate } from "@/server/event-scope";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let userId: string;
  try {
    userId = (await getOrCreateDefaultUser(req)).id;
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }
  // Only this user's events, and no new mail from accounts they disabled.
  const gate = createEventGate(userId);

  // Start background IDLE listeners, periodic CalDAV sync, and scheduled email worker
  imapWorkerPool.startAllActive().catch((err) => {
    console.error("Error auto-starting active IMAP idle workers:", err);
  });
  caldavWorker.startPeriodicSync().catch((err) => {
    console.error("Error auto-starting CalDAV periodic sync:", err);
  });
  scheduledEmailWorker.start();

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      // Send initial connected event
      const initMessage = `data: ${JSON.stringify({
        type: "connected",
        data: { message: "OmniMail Real-time Stream Connected" },
        timestamp: new Date().toISOString(),
      })}\n\n`;
      controller.enqueue(encoder.encode(initMessage));

      const onStreamEvent = (event: StreamEvent) => {
        gate
          .allow(event)
          .then((ok) => {
            if (!ok) return;
            const chunk = `data: ${JSON.stringify(event)}\n\n`;
            controller.enqueue(encoder.encode(chunk));
          })
          .catch((err) => {
            console.error("Error pushing SSE event:", err);
          });
      };

      eventBus.on("stream-event", onStreamEvent);

      // Heartbeat every 15 seconds to keep connection alive
      const heartbeatInterval = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: heartbeat\n\n`));
        } catch {
          clearInterval(heartbeatInterval);
        }
      }, 15000);

      req.signal.addEventListener("abort", () => {
        clearInterval(heartbeatInterval);
        eventBus.off("stream-event", onStreamEvent);
        try {
          controller.close();
        } catch {}
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // Disable buffering in Nginx / Traefik
    },
  });
}
