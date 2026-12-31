import { isNetworkError } from "@/lib/llm/reconnect-policy"

/**
 * What the server answered to the current request. `pending` covers both "no
 * response yet" and an HTTP failure: either way, no run is known to have started.
 */
export type RunResponse =
  | "pending"
  /** 200: a run is streaming to us. */
  | "started"
  /** 204 to a reconnect: the run already ended, and its answer is stored. */
  | "no_active_run"
  /** 409: the conversation already has an active run (another tab, or one we lost track of). */
  | "conflict"

export type FinishOutcome =
  | { type: "no_active_run" }
  | { type: "conflict" }
  /** The stream closed without the server's `finish`: the connection was cut, not the run. */
  | { type: "cut_off"; error: Error }
  /** The connection dropped while a run was, or may have been, going. */
  | { type: "network_error"; error: Error }
  /** Aborted locally. */
  | { type: "stopped" }
  | { type: "failed"; error: Error | null }
  | { type: "done" }

interface FinishFacts {
  response: RunResponse
  isAbort: boolean
  isError: boolean
  /** The server's `finish` always carries one (ADR-015). */
  finishReason: string | undefined
  error: Error | null
  /** A reconnect request was out when this finished. */
  reconnecting: boolean
}

/**
 * useChat calls `onFinish` for every way a request can end; this says which one
 * it was. The order matters: a 204 or a 409 also looks like an empty or failed
 * stream, so the server's answer is checked first.
 */
export function resolveFinish(facts: FinishFacts): FinishOutcome {
  const { response, isAbort, isError, finishReason, error, reconnecting } = facts

  if (response === "no_active_run") return { type: "no_active_run" }
  if (response === "conflict") return { type: "conflict" }
  if (isAbort) return { type: "stopped" }
  if (isError) {
    return error && isNetworkError(error) && (response === "started" || reconnecting)
      ? { type: "network_error", error }
      : { type: "failed", error }
  }
  // Browsers don't always surface a cut connection as an error.
  if (!finishReason && response === "started") {
    return { type: "cut_off", error: new TypeError("The stream closed before the run finished") }
  }
  return { type: "done" }
}
