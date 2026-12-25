"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { buildMailDocument, type MailDocumentOptions } from "@/lib/mail-html";

const MIN_HEIGHT = 120;

interface MailRendererProps {
  rawHtml?: string | null;
  bodyText?: string | null;
  loadRemoteImages?: boolean;
  imageToken: string;
}

export function MailRenderer({ rawHtml, bodyText, loadRemoteImages = false, imageToken }: MailRendererProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(MIN_HEIGHT);

  const srcDoc = useMemo(
    () =>
      buildMailDocument({
        html: rawHtml,
        text: bodyText,
        loadRemoteImages,
        imageToken,
        origin: window.location.origin,
        nonce: crypto.randomUUID(),
      }),
    [rawHtml, bodyText, loadRemoteImages, imageToken],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // A conversation shows several readers at once; each follows only its own mail.
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.data?.type === "resize-email-iframe" && Number.isFinite(event.data.height)) {
        setHeight(Math.max(MIN_HEIGHT, event.data.height));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <div className="theme-paper w-full relative overflow-hidden rounded-md border border-slate-200">
      <iframe
        ref={iframeRef}
        srcDoc={srcDoc}
        sandbox="allow-popups allow-popups-to-escape-sandbox allow-scripts"
        className="block w-full border-none"
        style={{ height }}
        title="Email Body"
      />
    </div>
  );
}

/** Prints one mail with its headers, under the same rules as the reader. */
export function printMail(options: Pick<MailDocumentOptions, "html" | "text" | "loadRemoteImages" | "imageToken" | "print">) {
  document.getElementById("print-mail-frame")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "print-mail-frame";
  frame.title = "Print";
  frame.setAttribute("sandbox", "allow-scripts allow-modals");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  frame.srcdoc = buildMailDocument({ ...options, origin: window.location.origin, nonce: crypto.randomUUID() });
  document.body.append(frame);
}

export default MailRenderer;
