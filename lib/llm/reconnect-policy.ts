/**
 * Client-side reconnect policy for the chat stream (ADR-015). A pure reducer:
 * the hook owns the timers and requests, this module decides what happens next.
 *
 * The connection state is separate from useChat's `status` and from the run's
 * progress stage: a run can keep going on the server while we are disconnected.
 * Keep this module dependency-free — the browser imports it.
 */

export const MAX_RECONNECT_ATTEMPTS = 5;
const BASE_DELAY_MS = 1000;
const JITTER = 0.2;

export type ConnectionState =
  | { status: 'connected' }
  /** `delayMs`: wait before this attempt. `inFlight`: the attempt's request is out. */
  | { status: 'reconnecting'; attempt: number; delayMs: number; inFlight: boolean }
  | { status: 'disconnected' };

export type ConnectionEvent =
  /** The live stream or a reconnect request failed. */
  | { type: 'stream_error'; error: unknown }
  /** The hook sent the scheduled reconnect request. */
  | { type: 'attempt_started' }
  /** The reconnect request got a response (a replay, or 204: no active run). */
  | { type: 'attempt_connected' }
  /** The browser fired `online`: don't wait out the backoff. */
  | { type: 'online' }
  /** The user pressed the manual reconnect button. */
  | { type: 'manual_reconnect' }
  /** Stop, conversation switch, unmount: forget any pending reconnect. */
  | { type: 'reset' };

export const INITIAL_CONNECTION: ConnectionState = { status: 'connected' };

/** Delay before reconnect attempt `attempt` (1-based); null once attempts are exhausted. */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number | null {
  if (attempt < 1 || attempt > MAX_RECONNECT_ATTEMPTS) return null;
  const base = BASE_DELAY_MS * 2 ** (attempt - 1);
  return base * (1 + JITTER * (2 * random() - 1));
}

/**
 * Only a dropped connection is worth reconnecting to. fetch reports one as a
 * TypeError in every browser ("network error", "Failed to fetch", "Load failed");
 * a server `error` part arrives as a plain Error carrying a ChatErrorCode.
 */
export function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError;
}

function startAttempt(attempt: number, random: () => number): ConnectionState {
  const delayMs = reconnectDelayMs(attempt, random);
  if (delayMs === null) return { status: 'disconnected' };
  return { status: 'reconnecting', attempt, delayMs, inFlight: false };
}

/** A fresh round of attempts, the first sent immediately. */
function retryNow(): ConnectionState {
  return { status: 'reconnecting', attempt: 1, delayMs: 0, inFlight: false };
}

export function reduceConnection(
  state: ConnectionState,
  event: ConnectionEvent,
  random: () => number = Math.random,
): ConnectionState {
  switch (event.type) {
    case 'stream_error': {
      const inFlightAttempt = state.status === 'reconnecting' && state.inFlight;
      if (!isNetworkError(event.error)) return inFlightAttempt ? INITIAL_CONNECTION : state;
      if (state.status === 'connected') return startAttempt(1, random);
      if (state.status === 'reconnecting' && state.inFlight) return startAttempt(state.attempt + 1, random);
      return state;
    }
    case 'attempt_started': {
      if (state.status !== 'reconnecting' || state.inFlight) return state;
      return { ...state, inFlight: true };
    }
    case 'attempt_connected': {
      return state.status === 'reconnecting' && state.inFlight ? INITIAL_CONNECTION : state;
    }
    case 'online': {
      if (state.status === 'reconnecting' && !state.inFlight) return { ...state, delayMs: 0 };
      if (state.status === 'disconnected') return retryNow();
      return state;
    }
    case 'manual_reconnect': {
      return state.status === 'disconnected' ? retryNow() : state;
    }
    case 'reset': {
      return INITIAL_CONNECTION;
    }
  }
}
