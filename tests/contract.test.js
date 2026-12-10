import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Event, TERMINAL, UNLOGGED } from "../src/schemas/events.js";

const lines = readFileSync(new URL("./fixtures/run_v2.jsonl", import.meta.url), "utf8")
  .split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));

test("every recorded event validates and the mirror knows every field", () => {
  for (const l of lines) {
    const r = Event.safeParse({ ...l.data, type: l.event });
    assert.ok(r.success, `${l.event}:${l.id} — ${r.error?.message}`);
    const unknown = Object.keys(l.data).filter((k) => !(k in r.data));
    assert.deepEqual(unknown, [], `${l.event}: fields missing in the zod mirror`);
  }
});

test("ids follow the contract", () => {
  for (const l of lines) {
    if (UNLOGGED.has(l.event)) assert.equal(l.id, null, `${l.event} must not carry an id`);
    else assert.ok(Number.isInteger(l.id), `${l.event} must carry an id`);
  }
});

test("terminal set matches the recording", () => {
  assert.ok(lines.some((l) => TERMINAL.has(l.event)));
});

test("drift guard: a renamed field is rejected", () => {
  const r = Event.safeParse({ type: "tool_end", id: "x", name: "n", resutl: "r", status: "ok" });
  assert.equal(r.success, false);
});