import { memo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";


const PLUGINS = [remarkGfm];
const COMPONENTS = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
};

// memo: the app re-renders on every token and every 2 s; parse only text that changed.
// No images: a model-supplied URL would be fetched without the user's consent.
const AiText = memo(function AiText({ text }) {
  return (
    <Markdown remarkPlugins={PLUGINS} components={COMPONENTS} disallowedElements={["img"]}>
      {text}
    </Markdown>
  );
});

const asText = (c) =>
  typeof c === "string" ? c
  : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("")
  : "";


function ToolHistory({ tools }) {
  const [open, setOpen] = useState(false);
  if (!tools?.length) return null;

  return (
    <div className="tool-history">
      <button className="link" onClick={() => setOpen((v) => !v)}>
        {open ? "▾" : "▸"} tools ({tools.length})
      </button>
      {open && (
        <ul>
          {tools.map((t) => (
            <li key={t.id} className={`tool tool--${t.status}`}>
              <code>{t.name}</code>
              <span className="tool__args">{JSON.stringify(t.args)}</span>
              {t.result && <span className="tool__result">
                {typeof t.result === "object" ? JSON.stringify(t.result) : t.result}
                </span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function MessageList({ messages, liveTools }) {
  // Live tools belong to the current turn only: the AI message must be the last one.
  const last = messages.at(-1);
  const liveAiId = last?.role === "ai" ? last.id : null;


  return (
    <div className="messages">
      {messages.map((m) => (
        <div key={m.id} className={`bubble bubble--${m.role}`}>
          {m.role === "ai"
            ? <div className="bubble__content bubble__content--md"><AiText text={asText(m.content)} /></div>
            : <div className="bubble__content">{asText(m.content)}</div>}
          {m.role === "ai" && (
            <ToolHistory tools={m.toolHistory ?? (m.id === liveAiId ? liveTools : null)} />
          )}
        </div>
      ))}
    </div>
  );
}