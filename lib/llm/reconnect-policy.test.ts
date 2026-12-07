import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INITIAL_CONNECTION, reconnectDelayMs, reduceConnection } from './reconnect-policy';

const networkError = new TypeError('network error');

test('the n-th reconnect waits 1s, 2s, 4s, 8s, 16s, each within ±20% jitter', () => {
  const bases = [1000, 2000, 4000, 8000, 16000];
  bases.forEach((base, i) => {
    const attempt = i + 1;
    assert.equal(reconnectDelayMs(attempt, () => 0.5), base);
    assert.equal(reconnectDelayMs(attempt, () => 0), base * 0.8);
    assert.equal(reconnectDelayMs(attempt, () => 1), base * 1.2);
  });
});

test('there is no 6th automatic reconnect', () => {
  assert.equal(reconnectDelayMs(6, () => 0.5), null);
});

test('a network error on a live stream starts reconnecting at attempt 1', () => {
  const next = reduceConnection(INITIAL_CONNECTION, { type: 'stream_error', error: networkError }, () => 0.5);
  assert.deepEqual(next, { status: 'reconnecting', attempt: 1, delayMs: 1000, inFlight: false });
});

test('an error the server sent (a ChatErrorCode) is shown, never reconnected', () => {
  const next = reduceConnection(INITIAL_CONNECTION, { type: 'stream_error', error: new Error('rate_limited') });
  assert.deepEqual(next, INITIAL_CONNECTION);
});

const half = () => 0.5;

/** Drive the reducer through a list of events from the initial state. */
function run(events: Parameters<typeof reduceConnection>[1][]) {
  return events.reduce((state, event) => reduceConnection(state, event, half), INITIAL_CONNECTION);
}

const dropped = { type: 'stream_error', error: networkError } as const;
const started = { type: 'attempt_started' } as const;
const connected = { type: 'attempt_connected' } as const;

test('a failed reconnect attempt schedules the next one with a longer delay', () => {
  assert.deepEqual(run([dropped, started, dropped]), {
    status: 'reconnecting',
    attempt: 2,
    delayMs: 2000,
    inFlight: false,
  });
});

test('after the 5th failed attempt the client gives up and is disconnected', () => {
  const fourFailures = [dropped, started, dropped, started, dropped, started, dropped, started, dropped];
  assert.deepEqual(run(fourFailures), { status: 'reconnecting', attempt: 5, delayMs: 16000, inFlight: false });
  assert.deepEqual(run([...fourFailures, started, dropped]), { status: 'disconnected' });
});

test('an attempt that gets a response is connected again', () => {
  assert.deepEqual(run([dropped, started, connected]), INITIAL_CONNECTION);
});

test('a dropped connection after a successful reconnect starts over at attempt 1', () => {
  assert.deepEqual(run([dropped, started, dropped, started, connected, dropped]), {
    status: 'reconnecting',
    attempt: 1,
    delayMs: 1000,
    inFlight: false,
  });
});

test('a reconnect answered with a server error stops reconnecting; the error is shown instead', () => {
  assert.deepEqual(run([dropped, started, { type: 'stream_error', error: new Error('Conversation not found') }]), INITIAL_CONNECTION);
});

const online = { type: 'online' } as const;

test('coming back online retries right away instead of waiting out the backoff', () => {
  assert.deepEqual(run([dropped, started, dropped, online]), {
    status: 'reconnecting',
    attempt: 2,
    delayMs: 0,
    inFlight: false,
  });
});

test('coming back online never starts a second request while one is in flight', () => {
  const inFlight = run([dropped, started]);
  assert.equal(reduceConnection(inFlight, online), inFlight);
  assert.equal(reduceConnection(inFlight, started), inFlight);
});

test('coming back online after giving up tries again from attempt 1', () => {
  const gaveUp = run([dropped, ...Array.from({ length: 5 }, () => [started, dropped]).flat()]);
  assert.deepEqual(gaveUp, { status: 'disconnected' });
  assert.deepEqual(reduceConnection(gaveUp, online), { status: 'reconnecting', attempt: 1, delayMs: 0, inFlight: false });
});

test('the manual reconnect button tries again right away, from attempt 1', () => {
  const gaveUp = run([dropped, ...Array.from({ length: 5 }, () => [started, dropped]).flat()]);
  assert.deepEqual(reduceConnection(gaveUp, { type: 'manual_reconnect' }), {
    status: 'reconnecting',
    attempt: 1,
    delayMs: 0,
    inFlight: false,
  });
});

test('stop or switching conversation resets to connected, whatever the state', () => {
  const reset = { type: 'reset' } as const;
  assert.deepEqual(run([dropped, reset]), INITIAL_CONNECTION);
  assert.deepEqual(run([dropped, started, reset]), INITIAL_CONNECTION);
  assert.deepEqual(run([dropped, ...Array.from({ length: 5 }, () => [started, dropped]).flat(), reset]), INITIAL_CONNECTION);
});

test('online while connected changes nothing', () => {
  assert.equal(reduceConnection(INITIAL_CONNECTION, online), INITIAL_CONNECTION);
});
