// Mirror of server/events.py (contract v2.0). Validated against the same
// recorded fixture as the server models: scripts/contract-test.js.
import { z } from "zod";

export const CONTRACT_VERSION = "2.0";
export const TERMINAL = new Set(["done", "gate", "error", "cancelled", "interrupted"]);
export const UNLOGGED = new Set(["hello", "heartbeat"]);

const base = { unpersisted: z.boolean().optional() };
const Args = z.record(z.string(), z.unknown());

const Hello = z.object({
  type: z.literal("hello"), contract_version: z.string(), run_id: z.string(),
  status: z.string(), last_seq: z.number().int(), ...base,
});
const Heartbeat = z.object({ type: z.literal("heartbeat"), ...base });
const Token = z.object({ type: z.literal("token"), content: z.string(), ...base });
const ToolStart = z.object({
  type: z.literal("tool_start"), id: z.string(), name: z.string(), args: Args, ...base,
});
const ToolEnd = z.object({
  type: z.literal("tool_end"), id: z.string(), name: z.string(), result: z.string(),
  status: z.enum(["ok", "error"]), ...base,
});
const GateCall = z.object({ id: z.string(), name: z.string(), args: Args, sensitive: z.boolean() });
const Gate = z.object({
  type: z.literal("gate"), gate_type: z.literal("tool_approval"),
  question: z.string(), calls: z.array(GateCall), ...base,
});
const Done = z.object({ type: z.literal("done"), ...base });
const ErrorEv = z.object({ type: z.literal("error"), error: z.string(), ...base });
const Cancelled = z.object({ type: z.literal("cancelled"), ...base });
const Interrupted = z.object({ type: z.literal("interrupted"), ...base });

export const Event = z.discriminatedUnion("type", [
  Hello, Heartbeat, Token, ToolStart, ToolEnd, Gate, Done, ErrorEv, Cancelled, Interrupted,
]);

/** Validate one wire event. `type` comes from the SSE envelope and is applied last. */
export const parseEvent = (type, data) => Event.safeParse({ ...data, type });