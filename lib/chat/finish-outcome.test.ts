import assert from "node:assert/strict"
import { test } from "node:test"
import { resolveFinish } from "./finish-outcome"

type Facts = Parameters<typeof resolveFinish>[0]

function outcome(facts: Partial<Facts>) {
  return resolveFinish({
    response: "started",
    isAbort: false,
    isError: false,
    finishReason: undefined,
    error: null,
    reconnecting: false,
    ...facts,
  }).type
}

const NETWORK = new TypeError("Failed to fetch")
const SERVER = new Error("llm_error")

test("a stream with the server's finish is done", () => {
  assert.equal(outcome({ finishReason: "stop" }), "done")
})

test("a stream that closes without finish was cut off", () => {
  assert.equal(outcome({}), "cut_off")
})

test("204 and 409 win over what the empty or failed stream looks like", () => {
  assert.equal(outcome({ response: "no_active_run" }), "no_active_run")
  assert.equal(outcome({ response: "conflict", isError: true, error: SERVER }), "conflict")
})

test("a local abort is a stop, not a cut connection", () => {
  assert.equal(outcome({ isAbort: true }), "stopped")
})

test("a network error is a lost connection only if a run may be going", () => {
  assert.equal(outcome({ isError: true, error: NETWORK }), "network_error")
  assert.equal(outcome({ response: "pending", reconnecting: true, isError: true, error: NETWORK }), "network_error")
  assert.equal(outcome({ response: "pending", isError: true, error: NETWORK }), "failed")
})

test("an error the server sent is a failure, even mid-stream or while reconnecting", () => {
  assert.equal(outcome({ isError: true, error: SERVER }), "failed")
  assert.equal(outcome({ reconnecting: true, isError: true, error: SERVER }), "failed")
})
