export type SseEvent = { event: string; data: string };

// Reads a Server-Sent Events stream with fetch and reconnects every second when it drops.
// Returns a function that stops it.
export function startSse(opts: {
  url: string;
  headers: Record<string, string>;
  onEvent: (e: SseEvent) => void;
  retryMs?: number;
}): () => void {
  const ctrl = new AbortController();
  const retryMs = opts.retryMs ?? 1000;

  const parse = (block: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (!data.length) return;
    try {
      opts.onEvent({ event, data: data.join("\n") });
    } catch {
      // a bad event must not drop the stream
    }
  };

  const run = async () => {
    while (!ctrl.signal.aborted) {
      try {
        const res = await fetch(opts.url, { headers: opts.headers, signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const decoder = new TextDecoder();
        let buf = "";
        for await (const chunk of res.body) {
          buf += decoder.decode(chunk as Uint8Array, { stream: true });
          // normalise CRLF, holding back a trailing \r that may be half of a CRLF
          const keep = buf.endsWith("\r") ? "\r" : "";
          buf = buf.slice(0, buf.length - keep.length).replace(/\r\n/g, "\n") + keep;
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            parse(buf.slice(0, i));
            buf = buf.slice(i + 2);
          }
        }
      } catch {
        // dropped or unreachable: fall through and retry
      }
      if (ctrl.signal.aborted) return;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, retryMs);
        ctrl.signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
      });
    }
  };
  void run();
  return () => ctrl.abort();
}
