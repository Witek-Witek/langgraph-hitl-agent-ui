import { CLIENT_CONTRACT } from "../hooks/useConfigOptions";

const STATUS_LABEL = {
  idle: "ready",
  streaming: "agent working",
  waiting_gate: "waiting for decision",
  pending_execution: "unfinished run",
  error: "error",
};

const LIVENESS_LABEL = {
  green: "connection active",
  yellow: "no response > 30 s",
  red: "no response > 60 s",
};

export function StatusBar({ status, liveness, error, contractErrors, threadId, onFinish, mismatch }) {
  return (
    <div className="statusbar">
      <span className={`statusbar__status statusbar__status--${status}`}>
        {STATUS_LABEL[status] ?? status}
      </span>

      {liveness !== "idle" && (
        <span className={`statusbar__live statusbar__live--${liveness}`} title={LIVENESS_LABEL[liveness]}>
          ●
        </span>
      )}

      <span className="statusbar__thread">thread: {threadId}</span>

      {status === "pending_execution" && (
        <button className="btn btn--small" onClick={onFinish}>Finish</button>
      )}

      {error && <span className="statusbar__error">{error}</span>}

      {contractErrors > 0 && (
        <span className="statusbar__contract" title="Events outside the contract — skipped">
          contract: {contractErrors}
        </span>
      )}
      {mismatch && (
        <span
          className="statusbar__contract"
          title={`Client built for contract ${CLIENT_CONTRACT}, server reports ${mismatch}. Some features may behave differently.`}
        >
          server contract: {mismatch} ≠ {CLIENT_CONTRACT}
        </span>
      )}
    </div>
  );
}