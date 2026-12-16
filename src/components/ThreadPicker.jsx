export function ThreadPicker({ threads, current, onOpen, onNew }) {
  return (
    <div className="threads">
      <select value={current ?? ""} onChange={(e) => onOpen(e.target.value)}>
        {threads.map((t) => (
          <option key={t.id} value={t.id}>{t.label}</option>
        ))}
      </select>
      <button className="btn btn--small" onClick={onNew}>New thread</button>
    </div>
  );
}