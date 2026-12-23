import { useCallback, useEffect, useRef, useState } from "react";
import { ConflictError, getThreadState, getHistory, startRun, cancelRun } from "../api/client";
import { followRun } from "../api/stream";
import { CONTRACT_VERSION, TERMINAL } from "../schemas/events";


const newId = () => crypto.randomUUID();
const sameGate = (a, b) => JSON.stringify(a) === JSON.stringify(b);


const ALLOWED = {
  idle:              new Set(["send"]),
  error:             new Set(["send"]),
  streaming:         new Set(["abort"]),
  waiting_gate:      new Set(["decide"]),
  pending_execution: new Set(["finish"]),
};
export const can = (status, action) => ALLOWED[status]?.has(action) ?? false;


const MAX_RECONNECTS = 6;
const backoff = (attempt) => Math.min(500 * 2 ** (attempt - 1), 8000) + Math.random() * 250;
const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});


function rebuildHistory(raw) {
  const out = [];
  let pendingTools = [];

  for (const m of raw) {
    if (m.role === "tool") {
      pendingTools.push({
        id: m.id ?? newId(),
        name: m.name ?? "tool",
        args: m.args ?? {},
        status: m.status === "error" ? "error" : "ok",
        result: m.content,
      });
      continue;
    }
    if (m.role === "ai" && !m.content) continue;      // AIMessage with tool_calls only, no text

    const msg = { id: m.msg_id ?? newId(), role: m.role, content: m.content };
    if (m.role === "ai" && pendingTools.length) {
      msg.toolHistory = pendingTools;
      pendingTools = [];
    }
    out.push(msg);
  }
  return out;
}


export function useAgentSession(threadId, ctx = { profile: "", persona: "" }) {
  const [status, setStatus] = useState("idle");
  const [gate, setGate] = useState(null);
  const [messages, setMessages] = useState([]);
  const [tools, setTools] = useState([]);
  const [error, setError] = useState(null);
  const [contractErrors, setContractErrors] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [lastEventAt, setLastEventAt] = useState(null);
  const [contractMismatch, setContractMismatch] = useState(null);
  const abortRef = useRef(null);
  const busyRef = useRef(false);
  const toolsRef = useRef([]);
  const ctxRef = useRef(ctx);
  const runIdRef = useRef(null);
  const genRef = useRef(0);
  const lastRunIdRef = useRef(null);
  const openRef = useRef(null);
  const lastRefreshRef = useRef(0);
  const runOpRef = useRef(null);
  const channelRef = useRef(null);
  const gateCallsRef = useRef([]);
  

  useEffect(() => { ctxRef.current = ctx; });  
  useEffect(() => { if (gate) gateCallsRef.current = gate.calls ?? []; }, [gate]);


  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 2000);
    return () => clearInterval(id);
  }, []);

  
  const updateTools = useCallback((fn) => {
    const next = fn(toolsRef.current);
    toolsRef.current = next;
    setTools(next);
  }, []);
  
  
  const snapshotTools = useCallback((aiMsgId) => {
    const taken = toolsRef.current.filter((t) => t.status !== "running");
    const kept  = toolsRef.current.filter((t) => t.status === "running");
    toolsRef.current = kept;          // proposed but not yet executed → next turn
    setTools(kept);
    setMessages((prev) =>
      prev.map((m) => (m.id === aiMsgId ? { ...m, toolHistory: taken } : m))
    );
  }, []);
  


  const refreshSnapshots = useCallback(() => {
    setMessages((prev) =>
      prev.map((m) =>
        m.toolHistory?.some((t) => toolsRef.current.some((c) => c.id === t.id))
          ? { ...m, toolHistory: m.toolHistory.map(
              (t) => toolsRef.current.find((c) => c.id === t.id) ?? t
            ) }
          : m
      )
    );
  }, []);


  const appendToken = useCallback((msgId, chunk) => {
    const text = typeof chunk === "string" ? chunk : "";
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, content: m.content + text } : m))
    );
  }, []);


  // Shared event handling for every operation that runs the graph
  const handleEvent = useCallback(({ type, data }, aiMsgId) => {
    setLastEventAt(Date.now());            // EVERY event refreshes liveness
    switch (type) {
      case "token": appendToken(aiMsgId, data.content ?? ""); break;
      case "gate":  snapshotTools(aiMsgId); setGate(data); setStatus("waiting_gate"); break;
      case "done":  snapshotTools(aiMsgId); setStatus("idle"); break;
      case "error": setError(data.error ?? "unknown error"); setStatus("error"); break;
      case "heartbeat": break;
      case "hello":
        if (data.contract_version !== CONTRACT_VERSION) setContractMismatch(data.contract_version);
        break;
      case "cancelled":
      case "interrupted":
        snapshotTools(aiMsgId); setStatus("idle"); break;      // real thread state is refreshed after
      case "tool_start":
        updateTools((prev) => [
          ...prev,
          {
            id: data.id ?? newId(),
            name: data.name,
            args: data.args ?? {},
            status: "running",
            result: null,
          },
        ]);
        break;
      case "tool_end":
        updateTools((prev) => {
          const i = data.id
            ? prev.findIndex((t) => t.id === data.id)
            : prev.findIndex((t) => t.name === data.name && t.status === "running");
          if (i === -1) {
            // Joined a resumed run: its tool_start was sent before the gate, in another run.
            const args = gateCallsRef.current.find((c) => c.id === data.id)?.args ?? {};
            return [...prev, {
              id: data.id, name: data.name, args,
              status: data.status === "error" ? "error" : "ok", result: data.result,
            }];
          }
          const next = [...prev];
          next[i] = {
            ...next[i],
            status: data.status === "error" ? "error" : "ok",
            result: data.result,
          };
          return next;
        });
        refreshSnapshots();
        break;
      default:  setContractErrors((n) => n + 1);
    }
  }, [appendToken, snapshotTools, updateTools, refreshSnapshots]);


  const refreshState = useCallback(async () => {
    const s = await getThreadState(threadId);
    lastRunIdRef.current = s.lastRunId;
    setStatus(s.status);
    setGate((prev) => (sameGate(prev, s.gate) ? prev : s.gate));
    return s;
  }, [threadId]);


  const handleStreamError = useCallback(
    async (e) => {
      try {
        if (e.name === "AbortError" || e instanceof ConflictError) {
          await refreshState();
          return;
        }
        setError(e.message);
        setStatus("error");
      } catch {
        setError("Could not refresh the thread state.");
        setStatus("error");
      }
    },
    [refreshState]
  );


  /** Follow a run until a terminal event; reconnect with Last-Event-ID; dedup by seq. */
  const attach = useCallback(async (runId, aiMsgId, signal, isCurrent, onFirstEvent) => {
    let last = 0;
    let attempt = 0;
    while (!signal.aborted) {
      let terminal = null;
      try {
        await followRun({
          runId, lastEventId: last, signal,
          onEvent: (evt) => {
            if (!isCurrent()) return;              // stale thread: drop
            
            if (evt.id != null) {
              if (evt.id <= last) return;          // duplicate from replay/live overlap
              if (last === 0) onFirstEvent?.();    // the run is live and its input is persisted
              last = evt.id;
              attempt = 0;                         // only logged progress resets the backoff
            }
            if (TERMINAL.has(evt.type)) terminal = evt.type;
            handleEvent(evt, aiMsgId);
          },
        });
      } catch (e) {
        if (e.name === "AbortError") return null;
        if (e.status === 401 || e.status === 404) throw e;   // not retryable
      }
      if (terminal) return terminal;
      if (++attempt > MAX_RECONNECTS) {
        throw new Error("Connection lost. The run continues on the server — reopen the thread.");
      }
      await sleep(backoff(attempt), signal);
    }
    return null;
  }, [handleEvent]);


  const runOperation = useCallback(
    async ({ path, body, userMsg, runId: joinRunId, onSettled }) => {
      if (busyRef.current) { onSettled?.(false); return; }
      busyRef.current = true;
      const gen = genRef.current;
      const isCurrent = () => genRef.current === gen;

      const aiMsg = { id: newId(), role: "ai", content: "" };
      setMessages((prev) => [...prev, ...(userMsg ? [userMsg] : []), aiMsg]);
      setError(null);
      setGate(null);
      setStatus("streaming");
      setLastEventAt(Date.now());

      const controller = new AbortController();
      abortRef.current = controller;
      let accepted = false;
      let stale = false;
      let terminal = null;

      try {
        let runId = joinRunId;
        if (!runId) {
          runId = await startRun(path, { ...body, ...ctxRef.current });
          onSettled?.(true);
        }
        accepted = true;
        runIdRef.current = runId;
        lastRunIdRef.current = runId;
        terminal = await attach(runId, aiMsg.id, controller.signal, isCurrent,
          joinRunId ? undefined : () => channelRef.current?.postMessage({ threadId }));
      } catch (e) {
        if (!accepted) onSettled?.(false);           // stale, network error, guard 409
        if (!isCurrent()) return;
        if (!accepted) {
          const ids = [userMsg?.id, aiMsg.id].filter(Boolean);
          setMessages((prev) => prev.filter((m) => !ids.includes(m.id)));
        }
        // Another tab changed the thread or is running on it: reload history, then join.
        if (e instanceof ConflictError && (e.stale || e.activeRunId)) stale = true;
        else await handleStreamError(e);
      } finally {
        if (isCurrent()) {
          runIdRef.current = null;
          abortRef.current = null;
          busyRef.current = false;
          updateTools((prev) =>
            prev.map((t) => (t.status === "running" ? { ...t, status: "unresolved" } : t))
          );
          refreshSnapshots();
          setMessages((prev) =>
            prev.filter((m) => !(m.id === aiMsg.id && !m.content.trim() && !m.toolHistory?.length))
          );
        }
      }
      if (isCurrent() && (terminal === "cancelled" || terminal === "interrupted")) {
        await refreshState().catch(() => {});          // e.g. pending_execution → "Finish"
      }
      if (stale && isCurrent()) {
        await openRef.current({ refresh: true });
        setError("Conversation was updated in another tab — review and send again.");
      }
    },
    [threadId, attach, handleStreamError, updateTools, refreshSnapshots, refreshState]
  );

  useEffect(() => { runOpRef.current = runOperation; }, [runOperation]);

  const send = useCallback(
    (text) => {
      if (!threadId || !can(status, "send") || !text.trim()) return Promise.resolve(false);
      setTools([]);
      toolsRef.current = [];
      return new Promise((resolve) => {
        runOperation({
          path: "/chat",
          body: { thread_id: threadId, message: text, expected_last_run_id: lastRunIdRef.current },
          userMsg: { id: newId(), role: "human", content: text },
          onSettled: resolve,
        });
      });
    },
    [status, threadId, runOperation]
  );
 
  
  const decide = useCallback(
    (action, note) => {
      if (!can(status, "decide")) return;
      updateTools((prev) => {
        const known = new Set(prev.map((t) => t.id));
        const missing = (gate?.calls ?? [])
          .filter((c) => !known.has(c.id))
          .map((c) => ({
            id: c.id, name: c.name, args: c.args ?? {}, status: "unresolved", result: null,
          }));
        return missing.length ? [...prev, ...missing] : prev;
      });
      return runOperation({
        path: `/threads/${encodeURIComponent(threadId)}/resume`,
        body: { action, note: note || null, expected_last_run_id: lastRunIdRef.current },
      });
    },
    [status, threadId, gate, runOperation, updateTools]
  );


  const finish = useCallback(async () => {
    if (!can(status, "finish") || busyRef.current) return;
    // The stopped run's partial text was never saved and will be generated again:
    // go back to the persisted history first.
    const gen = genRef.current;
    const h = await getHistory(threadId).catch(() => null);
    if (gen !== genRef.current || busyRef.current) return;
    if (h) setMessages(rebuildHistory(h.messages ?? []));
    return runOperation({
      path: `/threads/${encodeURIComponent(threadId)}/finish`,
      body: { expected_last_run_id: lastRunIdRef.current },
    });
  }, [status, threadId, runOperation]);


  const abort = useCallback(() => {
    if (!can(status, "abort")) return;
    const runId = runIdRef.current;
    if (runId) cancelRun(runId).catch(() => {});      // the stream will deliver `cancelled`
  }, [status]);


  const openThread = useCallback(async ({ refresh = false } = {}) => {
    if (!threadId) return;
    const gen = ++genRef.current;
    abortRef.current?.abort();
    busyRef.current = false;
    const runBefore = lastRunIdRef.current;
    try {
      const s = await getThreadState(threadId);
      if (gen !== genRef.current) return;
      // An operation started while /state was in flight: this snapshot is outdated.
      if (refresh && (busyRef.current || lastRunIdRef.current !== runBefore)) return;
      // Focus refresh with nothing new: sync status/gate only, keep the DOM untouched.
      if (refresh && !s.activeRunId && s.lastRunId === lastRunIdRef.current) {
        setStatus(s.status);
        setGate((prev) => (sameGate(prev, s.gate) ? prev : s.gate));
        return;
      }
      lastRunIdRef.current = s.lastRunId;
      if (!refresh) setMessages([]);        // only a real thread switch empties the list
      setTools([]);                         // refresh runs only when idle: tools are always safe to clear
      toolsRef.current = [];
      setError(null);
      setContractErrors(0);
      setStatus(s.status);
      setGate((prev) => (sameGate(prev, s.gate) ? prev : s.gate));

      const h = await getHistory(threadId);          // 2. history
      if (gen !== genRef.current) return;
      const raw = h.messages ?? [];
      const visible = s.activeRunId && s.historyCutoff != null ? raw.slice(0, s.historyCutoff) : raw;
      setMessages(rebuildHistory(visible));

      if (s.activeRunId) runOpRef.current({ runId: s.activeRunId });   // 3. join the live run
    } catch (e) {
      if (gen !== genRef.current) return;
      console.error("openThread failed:", e);
      if (refresh && e instanceof TypeError) return;  // network failure on refresh: keep the current view
      setError(e.message);
      setStatus("error");
    }
  }, [threadId]);

  useEffect(() => { openRef.current = openThread; }, [openThread]);

  useEffect(() => {
    const refreshIfIdle = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine || busyRef.current) return;
      if (Date.now() - lastRefreshRef.current < 300) return;   // focus + visibilitychange fire together
      lastRefreshRef.current = Date.now();
      openThread({ refresh: true }); 
    };
    document.addEventListener("visibilitychange", refreshIfIdle);
    window.addEventListener("focus", refreshIfIdle);
    return () => {
      document.removeEventListener("visibilitychange", refreshIfIdle);
      window.removeEventListener("focus", refreshIfIdle);
    };
  }, [openThread]);

  useEffect(() => {
    // Another window started a run on this thread: join it without waiting for focus.
    const ch = new BroadcastChannel("agent.runs");
    channelRef.current = ch;
    ch.onmessage = (e) => {
      if (e.data?.threadId !== threadId || document.visibilityState !== "visible" || busyRef.current) return;
      openThread({ refresh: true });
    };
    return () => { ch.close(); channelRef.current = null; };
  }, [threadId, openThread]);

  useEffect(() => () => abortRef.current?.abort(), []);   // unmount: detach, don't cancel

  useEffect(() => {
    // Sync with the backend when the thread changes. setState runs only after await;
    // the rule can't tell this apart from a synchronous render cascade.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (threadId) openThread();
  }, [threadId, openThread]);
  

  const liveness =
  status !== "streaming" || !lastEventAt ? "idle"
  : now - lastEventAt > 60000 ? "red"
  : now - lastEventAt > 30000 ? "yellow"
  : "green";

  return {
    status,
    gate,
    messages,
    tools,
    error,
    contractErrors,
    liveness,
    send,
    decide,
    finish,
    refreshState,
    abort, 
    openThread,
    canExecute: (action) => can(status, action), 
    contractMismatch
  };
}