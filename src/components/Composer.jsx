import { useState } from "react";
import { can } from "../hooks/useAgentSession";

const HINT = {
  streaming: "Agent is responding…",
  waiting_gate: "The thread is waiting for your decision.",
  pending_execution: "The thread has an unfinished run — finish it or start a new thread.",
};

export function Composer({ status, onSend, onAbort }) {
  const [text, setText] = useState("");
  const enabled = can(status, "send");

  const submit = async () => {
    if (!enabled || !text.trim()) return;
    const draft = text;
    setText("");
    const accepted = await onSend(draft);
    if (accepted === false) setText((current) => current || draft);
  };

  return (
    <div className="composer">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        disabled={!enabled}
        placeholder={enabled ? "Type a message…" : HINT[status] ?? ""}
        rows={3}
      />
      {can(status, "abort") ? (
        <button onClick={onAbort} className="btn btn--stop">Stop</button>
      ) : (
        <button onClick={submit} disabled={!enabled || !text.trim()} className="btn">
          Send
        </button>
      )}
    </div>
  );
}