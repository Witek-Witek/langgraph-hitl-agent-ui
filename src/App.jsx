import { useEffect, useMemo, useRef, useState } from "react";
import { useAgentSession, can } from "./hooks/useAgentSession";
import { MessageList } from "./components/MessageList";
import { Composer } from "./components/Composer";
import { GatePanel } from "./components/GatePanel";
import { StatusBar } from "./components/StatusBar";
import { useConfigOptions } from "./hooks/useConfigOptions";
import { SettingsPanel } from "./components/SettingsPanel";
import { useAuth } from "./hooks/useAuth";
import { LoginPanel } from "./components/LoginPanel";
import { listThreads, createThread } from "./api/client";
import { ThreadPicker } from "./components/ThreadPicker";


function AgentApp({ session, onSignOut }) {
  const [settings, setSettings] = useState(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("agent.settings"));
      return { profile: "", persona: "", ...(raw ?? {}) };
    } catch { return { profile: "", persona: "" }; }
  });

  const [threads, setThreads] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [threadsError, setThreadsError] = useState(null);
  const initRef = useRef(false);
  const lastKey = `agent.lastThread.${session.user.id}`;

  useEffect(() => {
    if (initRef.current) return;          // StrictMode keeps the ref across the double mount
    initRef.current = true;
    (async () => {
      try {
        let list = await listThreads();
        if (!list.length) list = [await createThread("Thread 1")];
        setThreads(list);
        setThreadsError(null);
        const last = localStorage.getItem(lastKey);
        setCurrentId(list.some((t) => t.id === last) ? last : list[0].id);
      } catch (e) {
        if (String(e.message).startsWith("HTTP 401")) { onSignOut(); return; }
        setThreadsError(e.message ?? "Could not load the thread list.");
      }
    })();
  }, [lastKey, onSignOut]);

  useEffect(() => {
    if (currentId) try { localStorage.setItem(lastKey, currentId); } catch { /* convenience */ }
  }, [currentId, lastKey]);

  const newThread = async () => {
    const t = await createThread(`Thread ${threads.length + 1}`);
    setThreads((prev) => [t, ...prev]);
    setCurrentId(t.id);
  };

  const mainRef = useRef(null);
  const stickRef = useRef(true);          // keep the view pinned to the bottom

  const { options, mismatch } = useConfigOptions();

  // A key from localStorage may no longer exist in the server catalog → fall back to "".
  const effective = useMemo(() => {
    if (!options) return settings;
    const ok = (list = [], v) => !v || list.some((x) => x.key === v);
    return {
      profile: ok(options.profiles, settings.profile) ? settings.profile : "",
      persona: ok(options.personas, settings.persona) ? settings.persona : "",
    };
  }, [options, settings]);

  const s = useAgentSession(currentId, effective);

  const updateSettings = (patch) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    try { localStorage.setItem("agent.settings", JSON.stringify(next)); } catch { /* convenience, not a requirement */ }
  };

  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const onScroll = () => {
      // 150 px slack — the user counts as "at the bottom" when just above it
      stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 150;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const el = mainRef.current;
    if (el && stickRef.current) {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: s.status === "streaming" ? "auto" : "smooth",
      });
    }
  }, [s.messages, s.status]);

  useEffect(() => {
    if (!s.gate) return;
    stickRef.current = true;
    const el = mainRef.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [s.gate]);


  const turnInProgress = s.status === "streaming" || s.status === "waiting_gate";


  return (
    <div className="app">
      <header className="app__head">
        <ThreadPicker
          threads={threads}
          current={currentId}
          onOpen={setCurrentId}
          onNew={newThread}
        />
        {threadsError && (
          <span className="statusbar__error">{threadsError}</span>
        )}
        <SettingsPanel 
          options={options} 
          {...effective} 
          onChange={updateSettings}
          disabled={turnInProgress} 
        />
        <button className="btn btn--ghost" onClick={onSignOut}>Sign out</button>
      </header>

      <main className="app__main" ref={mainRef}>
        <MessageList messages={s.messages} liveTools={s.tools}/>
        <GatePanel
          key={s.gate?.calls?.map((c) => c.id).join("|")}
          gate={s.gate}
          onDecide={s.decide}
          disabled={!can(s.status, "decide")}
        />
      </main>

      <footer className="app__foot">
        <Composer status={s.status} onSend={s.send} onAbort={s.abort} />
        <StatusBar
          status={s.status}
          liveness={s.liveness}
          error={s.error}
          contractErrors={s.contractErrors}
          threadId={currentId}
          onFinish={s.finish}
          mismatch={mismatch ?? s.contractMismatch}
        />
      </footer>
    </div>
  );
}


export default function App() {
  const { session, ready, signIn, signOut } = useAuth();
  if (!ready) return null;
  if (!session) return <LoginPanel onSignIn={signIn} />;
  return <AgentApp key={session.user.id} session={session} onSignOut={signOut} />;
}
