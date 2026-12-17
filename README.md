# LangGraph HITL Agent — UI

A React client for a LangGraph agent with human-in-the-loop approval. It follows background runs over a resumable SSE stream, shows tool activity as it happens, and lets the user approve or reject tool calls that have side effects.

The backend lives in **[langgraph-hitl-agent](https://github.com/Witek-Witek/langgraph-hitl-agent)**.

## Features

- **Resumable streaming.** Sending a message starts a run on the server and returns its `run_id`; the client then follows the run's stream. If the connection drops, it reconnects with `Last-Event-ID` and exponential backoff and drops duplicates by event id, so the answer continues where it stopped.
- **Join instead of fail.** Opening a thread with a run in progress, or sending from a second tab while a run is active, joins the existing run instead of showing an error.
- **Refresh on focus.** Focusing the window or returning to the tab reloads the thread and joins a run in progress.
- **Stale-view protection.** Every write carries the id of the last run the client has seen. If another tab changed the thread in the meantime, the server rejects the write, the thread reloads, and unsent text is put back in the composer.
- **Stop.** Cancels the run on the server; the stream ends with `cancelled`.
- **Validated events.** Every event is checked against zod schemas that mirror the server's Pydantic contract. Invalid events are skipped and counted, and the UI keeps working.
- **Approval panel** showing the pending tool calls and their arguments exactly as the server will execute them.
- **Tool trace** attached to each answer, including calls that were rejected.
- **Model profile and persona picker** built from the server's catalog, with a warning when the server reports a different contract version.
- **Sign-in** with Supabase email and password. The token is attached in one place; a `401` triggers one session refresh and retry before signing out.
- **Connection health indicator** driven by events and heartbeats, and autoscroll that stops while you read earlier messages.

## Tech stack

React 19 · Vite · Supabase JS · eventsource-parser · zod · plain CSS

## How it works

The session hook runs a small state machine; each state allows only certain actions:

| State | Allowed action | Entered on |
|---|---|---|
| `idle` | send | `done`, or an idle thread on open |
| `streaming` | stop | starting or joining a run |
| `waiting_gate` | approve / reject | `gate` event, or a pending approval on open |
| `pending_execution` | finish | a run cancelled by the user or cut off by a server restart |
| `error` | send | `error` event, network failure |

Rules the client follows:

- Every terminal event (`done`, `gate`, `error`, `cancelled`, `interrupted`) ends a stream; anything else ending it means "reconnect".
- Only events that carry an id count as progress. `hello` and `heartbeat` keep the connection alive but do not reset the reconnect limit.
- When opening a thread, state is fetched **before** history, so a pending approval or an active run is known before the UI looks ready. History is cut at the run's start, and the active run is replayed from its first event.
- A `409` with `active_run_id` joins that run; a `409` marked `stale` reloads the thread; any other `409` refreshes the thread state. None of them is retried blindly.
- Runs are started only by user actions, never from `useEffect`, so React StrictMode cannot send a turn twice. Effects may only *join* a run that already exists.
- Each thread opening starts a new generation; callbacks from an earlier generation are ignored, so switching threads mid-stream cannot leak events into the new thread.
- The app tree is keyed by user id, so switching accounts discards all in-memory state.

## Project layout

```
src/api/        HTTP client, run stream follower, authenticated fetch, Supabase client
src/schemas/    zod mirror of the server event contract
src/hooks/      session state machine, auth, server options
src/components/ messages, composer, approval panel, status bar, thread and settings pickers, login
src/App.jsx     auth gate and main layout
tests/          contract test against a recorded server run
```

## Getting started

**Prerequisites:** Node.js 20+, pnpm, and the backend running locally.

```bash
pnpm install
cp .env.example .env.local    # backend URL, Supabase URL and publishable key
pnpm dev                      # http://localhost:5173
pnpm test:contract            # validate the zod mirror against the recorded run
```

The backend must list `http://localhost:5173` in `CORS_ORIGINS`.

## Known limitations

- Messages are rendered as plain text, without Markdown.
- Threads can be created and switched; renaming and deleting exist in the API but not yet in the UI.
- Idle tabs are not synced live. A tab picks up changes from other tabs when it gets focus, and a write from an outdated view is rejected rather than applied.

## Development

The client is developed alongside the backend stages. Each completed stage is tagged (`ui-stage-11`, `ui-stage-12`, …).

## License

[MIT](LICENSE)
