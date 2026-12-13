import { useCallback, useEffect,  useRef, useState } from "react";
import { ConflictError, getThreadState, getHistory, startRun, cancelRun } from "../api/client";
import { followRun } from "../api/stream";
import { CONTRACT_VERSION, TERMINAL } from "../schemas/events";


const newId = () => crypto.randomUUID();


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
        name: m.name ?? "narzędzie",
        args: m.args ?? {},
        status: m.status === "error" ? "error" : "ok",
        result: m.content,
      });
      continue;
    }
    if (m.role === "ai" && !m.content) continue;      // AIMessage z tool_calls, bez treści

    const msg = { id: newId(), role: m.role, content: m.content };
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

  ctxRef.current = ctx; 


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
    toolsRef.current = kept;          // zaproponowane, jeszcze niewykonane → następna tura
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


  // Wspólna obsługa zdarzeń dla wszystkich operacji uruchamiających graf
  const handleEvent = useCallback(({ type, data }, aiMsgId) => {
    setLastEventAt(Date.now());            // KAŻDE zdarzenie odświeża żywotność
    switch (type) {
      case "token": appendToken(aiMsgId, data.content ?? ""); break;
      case "gate":  snapshotTools(aiMsgId); setGate(data); setStatus("waiting_gate"); break;
      case "done":  snapshotTools(aiMsgId); setStatus("idle"); break;
      case "error": setError(data.error ?? "nieznany błąd"); setStatus("error"); break;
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
          if (i === -1) return prev;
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
    setStatus(s.status);
    setGate(s.gate);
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
        setError("Nie udało się odświeżyć stanu wątku.");
        setStatus("error");
      }
    },
    [refreshState]
  );


    /** Follow a run until a terminal event; reconnect with Last-Event-ID; dedup by seq. */
  const attach = useCallback(async (runId, aiMsgId, signal) => {
    let last = 0;
    let attempt = 0;
    while (!signal.aborted) {
      let terminal = null;
      try {
        await followRun({
          runId, lastEventId: last, signal,
          onEvent: (evt) => {
            if (evt.id != null) {
              if (evt.id <= last) return;          // duplicate from replay/live overlap
              last = evt.id;
            }
            attempt = 0;                           // progress resets the backoff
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
    async ({ path, body, userMsg }) => {
      if (busyRef.current) return;
      busyRef.current = true;

      const aiMsg = { id: newId(), role: "ai", content: "" };
      setMessages((prev) => [...prev, ...(userMsg ? [userMsg] : []), aiMsg]);
      setError(null);
      setGate(null);
      setStatus("streaming");
      setLastEventAt(Date.now());

      const controller = new AbortController();
      abortRef.current = controller;
      let accepted = false;
      let terminal = null;

      try {
        let runId;
        try {
          runId = await startRun(path, { ...body, ...ctxRef.current });
        } catch (e) {
          if (!(e instanceof ConflictError && e.activeRunId)) throw e;
          // Another tab started a run on this thread: our message was not accepted; join theirs.
          if (userMsg) setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
          runId = e.activeRunId;
        }
        accepted = true;
        runIdRef.current = runId;
        terminal = await attach(runId, aiMsg.id, controller.signal);
      } catch (e) {
        if (!accepted) {
          const ids = [userMsg?.id, aiMsg.id].filter(Boolean);
          setMessages((prev) => prev.filter((m) => !ids.includes(m.id)));
        }
        await handleStreamError(e);
      } finally {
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
      if (terminal === "cancelled" || terminal === "interrupted") {
        await refreshState().catch(() => {});          // e.g. pending_execution → "Dokończ"
      }
    },
    [attach, handleStreamError, updateTools, refreshSnapshots, refreshState]
  );


  const send = useCallback(
    (text) => {
      if (!threadId ||!can(status, "send") || !text.trim()) return; 
      setTools([]);
      toolsRef.current = [];
      return runOperation({
        path: "/chat", 
        body: { thread_id: threadId, message: text },
        userMsg: { id: newId(), role: "human", content: text },
      });
    },
    [status, threadId, runOperation]
  );


  const decide = useCallback(
    (action, note) => {
      if (!can(status, "decide")) return;  //było: if (status !== "waiting_gate") return;
      return runOperation({
        path: `/threads/${encodeURIComponent(threadId)}/resume`,
        body: { action, note: note || null },
      });
    },
    [status, threadId, runOperation]
  );  
  
  
  const finish = useCallback(() => {
    if (!can(status, "finish")) return;
    return runOperation({ path: `/threads/${encodeURIComponent(threadId)}/finish` });
  }, [status, threadId, runOperation]);


  const abort = useCallback(() => {
    const runId = runIdRef.current;
    if (runId) cancelRun(runId).catch(() => {});      // the stream will deliver `cancelled`
  }, []);


  const openThread = useCallback(async () => {
    if (!threadId) return;
    abortRef.current?.abort();
    try {
      const s = await getThreadState(threadId);      // 1. CZY coś czeka
      setMessages([]);                               // potem resety
      setTools([]);
      toolsRef.current = [];
      setError(null);
      setContractErrors(0);
      setStatus(s.status);
      setGate(s.gate);

      const h = await getHistory(threadId);          // 2. historia
      if (busyRef.current) return;  
      setMessages(rebuildHistory(h.messages ?? []));

    } catch (e) {
      if (e instanceof TypeError || e instanceof ReferenceError) {
        console.error("Błąd klienta (bug):", e);   
      }
      setError(e.message);
      setStatus("error");
    }
  }, [threadId]);

  useEffect(() => {
    // Synchronizacja z backendem przy zmianie wątku — settery wołane po await,
    // reguła nie rozróżnia tego przypadku od kaskady renderów.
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
    canExecute: (action) => can(status, action)
  };
}