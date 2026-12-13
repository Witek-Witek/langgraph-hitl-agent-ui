import { createParser } from "eventsource-parser";
import { authFetch } from "./auth";
import { parseEvent, TERMINAL } from "../schemas/events";

const API = import.meta.env.VITE_API_URL;

/** Follow a run's event stream. Returns { terminated }; never retries itself. */
export async function followRun({ runId, lastEventId = 0, signal, onEvent }) {
  const headers = lastEventId > 0 ? { "Last-Event-ID": String(lastEventId) } : {};
  const res = await authFetch(`${API}/runs/${encodeURIComponent(runId)}/stream`, { headers, signal });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (!res.body) throw new Error("Response has no stream.");

  let terminated = false;

  const parser = createParser({
    onEvent(evt) {
      const type = evt.event || "message";
      let data = {};
      if (evt.data) {
        try { data = JSON.parse(evt.data); }
        catch { onEvent({ type: "__malformed__", data: { event: type } }); return; }
      }
      const parsed = parseEvent(type, data);
      if (!parsed.success) {
        onEvent({ type: "__invalid__", data: { event: type, issues: parsed.error.issues.length } });
        return;
      }
      if (TERMINAL.has(type)) terminated = true;
      onEvent({ type, id: evt.id ? Number(evt.id) : null, data: parsed.data });
    },
    onError() {
      onEvent({ type: "__malformed__", data: {} });
    },
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.feed(decoder.decode(value, { stream: true }));
    }
  } finally {
    parser.feed(decoder.decode());
    reader.releaseLock();
  }
  return { terminated };
}