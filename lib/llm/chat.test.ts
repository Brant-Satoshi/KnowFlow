import assert from 'node:assert/strict';
import { mock, test, type Mock } from 'node:test';

// resolveChatProvider() reads this lazily, per call — the fetch below is mocked,
// so no test ever reaches the network.
process.env.OPENROUTER_API_KEY = 'test-key';

import type { UIMessageChunk } from 'ai';
import { KIMI_CHAT_MODEL_ID } from './catalog';
import { generateConversationTitle, streamLlmAnswer } from './chat';
import { classifyChatError } from './errors';
import { createDisplayTools } from './tools/show-comparison';

type Sent = { event: string; data: Record<string, unknown> };

/** The sink streamLlmAnswer writes to: SDK UI chunks plus the pipeline's own events. */
function collector() {
  const sent: Sent[] = [];
  const chunks: UIMessageChunk[] = [];
  return {
    sent,
    chunks,
    sink: {
      send: (event: string, data: unknown) => {
        sent.push({ event, data: data as Record<string, unknown> });
      },
      write: (chunk: UIMessageChunk) => {
        chunks.push(chunk);
      },
    },
    /** The answer text as the client would assemble it from text-delta chunks. */
    text: () =>
      chunks
        .filter((c): c is Extract<UIMessageChunk, { type: 'text-delta' }> => c.type === 'text-delta')
        .map((c) => c.delta),
  };
}

const encoder = new TextEncoder();

/**
 * A fetch stand-in that behaves like undici: the response body errors with the
 * abort reason when the request signal is aborted. Without that linkage a stall
 * test would prove nothing, because the reader would simply never settle.
 */
function fakeFetch(
  onStart: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
  init: { status?: number; body?: unknown } = {},
): Mock<typeof fetch> {
  const impl = (async (_url: string | URL | Request, opts?: RequestInit) => {
    const signal = opts?.signal ?? undefined;

    if (init.status && init.status >= 400) {
      return new Response(JSON.stringify(init.body ?? {}), { status: init.status });
    }

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        onStart(controller);
      },
    });

    return new Response(stream, { status: 200 });
  }) as unknown as typeof fetch;

  return mock.method(globalThis, 'fetch', impl) as unknown as Mock<typeof fetch>;
}

function sseData(content: string): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
}

test.afterEach(() => {
  mock.restoreAll();
});

test('a stream that responds and then never produces output times out', async () => {
  // Headers arrive, body never yields. This is the case the client's idle
  // watchdog cannot catch, because the route keeps sending SSE keepalives.
  fakeFetch(() => {
    /* never enqueue, never close */
  });

  const c = collector();
  const persisted: string[] = [];

  await assert.rejects(
    () =>
      streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-1', {
        timeouts: { connectMs: 5_000, streamIdleMs: 60 },
        onComplete: (text) => {
          persisted.push(text);
        },
      }),
    (err: unknown) => {
      assert.equal(classifyChatError(err), 'timeout');
      return true;
    },
  );

  // A stalled turn is still finalized: nothing streamed, so nothing is saved,
  // and `done` must not be emitted.
  assert.deepEqual(persisted, ['']);
  assert.equal(c.sent.some((s) => s.event === 'done'), false);
});

test('upstream heartbeat comments do NOT reset the idle watchdog', async () => {
  // OpenRouter emits ": OPENROUTER PROCESSING" while a request is queued. A
  // byte-level idle timer would be kicked by these forever and never fire —
  // which is exactly how the browser-side watchdog fails. The watchdog must
  // measure model output, not traffic.
  fakeFetch((controller) => {
    const beat = setInterval(() => {
      try {
        controller.enqueue(encoder.encode(': OPENROUTER PROCESSING\n\n'));
      } catch {
        clearInterval(beat);
      }
    }, 10);
  });

  const c = collector();

  await assert.rejects(
    () =>
      streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-2', {
        timeouts: { connectMs: 5_000, streamIdleMs: 80 },
      }),
    (err: unknown) => {
      assert.equal(classifyChatError(err), 'timeout');
      return true;
    },
  );

  assert.deepEqual(c.text(), []);
});

test('a stall mid-answer keeps the partial text and reports a timeout', async () => {
  fakeFetch((controller) => {
    controller.enqueue(sseData('The lead '));
    controller.enqueue(sseData('researcher is'));
    // ...and then the provider goes silent.
  });

  const c = collector();
  const persisted: string[] = [];

  await assert.rejects(
    () =>
      streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-3', {
        timeouts: { connectMs: 5_000, streamIdleMs: 60 },
        onComplete: (text) => {
          persisted.push(text);
        },
      }),
    (err: unknown) => {
      assert.equal(classifyChatError(err), 'timeout');
      return true;
    },
  );

  assert.deepEqual(c.text(), ['The lead ', 'researcher is']);
  assert.deepEqual(persisted, ['The lead researcher is']);
});

test('output keeps the watchdog alive across a slow stream', async () => {
  // Deltas spaced wider apart than a single idle window, but each one re-arms it.
  fakeFetch((controller) => {
    let i = 0;
    const words = ['slow ', 'but ', 'alive'];
    const tick = setInterval(() => {
      if (i < words.length) {
        controller.enqueue(sseData(words[i++]));
        return;
      }
      clearInterval(tick);
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    }, 40);
  });

  const c = collector();

  await streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-4', {
    timeouts: { connectMs: 5_000, streamIdleMs: 100 },
  });

  assert.equal(c.text().join(''), 'slow but alive');
  assert.equal(c.sent.at(-1)?.event, 'done');
  // The route owns start/finish and error reporting; the SDK only supplies the
  // answer's parts, opened and closed.
  const types = c.chunks.map((ch) => ch.type);
  assert.equal(types.includes('start'), false);
  assert.equal(types.includes('finish'), false);
  assert.equal(types.includes('error'), false);
  // Same parts on the wire as before the SDK: no step bookkeeping.
  assert.equal(types.includes('start-step'), false);
  assert.equal(types.includes('finish-step'), false);
  assert.ok(types.indexOf('text-start') < types.indexOf('text-delta'));
  assert.ok(types.indexOf('text-delta') < types.lastIndexOf('text-end'));
});

test('a rate-limited upstream is reported as rate_limited, not a raw 429', async () => {
  const fetchMock = fakeFetch(() => {}, { status: 429, body: { error: { message: 'rate limit exceeded' } } });

  const c = collector();
  await streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-5');

  const error = c.sent.find((s) => s.event === 'error');
  assert.ok(error);
  assert.equal(error.data.code, 'rate_limited');
  assert.equal(error.data.status, 429);
  // The upstream text stays on the payload for the server log; the code is what
  // the client turns into a sentence.
  assert.equal(error.data.message, 'rate limit exceeded');
  assert.equal(c.sent.some((s) => s.event === 'done'), false);
  // No silent retries: one request, one answer, the same as before the SDK.
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(c.chunks.some((ch) => ch.type === 'error'), false);
});

test('an upstream outage is reported as llm_unavailable', async () => {
  fakeFetch(() => {}, { status: 503, body: { error: { message: 'no instances available' } } });

  const c = collector();
  await streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-6');

  assert.equal(c.sent.find((s) => s.event === 'error')?.data.code, 'llm_unavailable');
});

test('stopping mid-answer saves the partial text and is not a timeout', async () => {
  const stop = new AbortController();
  fakeFetch((controller) => {
    controller.enqueue(sseData('Half an '));
    controller.enqueue(sseData('answer'));
    setTimeout(() => stop.abort(new DOMException('stopped', 'AbortError')), 20);
  });

  const c = collector();
  const persisted: string[] = [];

  await assert.rejects(
    () =>
      streamLlmAnswer(c.sink, 'prompt', stop.signal, 'req-7', {
        timeouts: { connectMs: 5_000, streamIdleMs: 5_000 },
        onComplete: (text) => {
          persisted.push(text);
        },
      }),
    (err: unknown) => {
      assert.notEqual(classifyChatError(err), 'timeout');
      return true;
    },
  );

  assert.deepEqual(persisted, ['Half an answer']);
  assert.equal(c.sent.some((s) => s.event === 'done'), false);
  assert.equal(c.chunks.some((ch) => ch.type === 'abort' || ch.type === 'error'), false);
  // The partial answer's text part is still closed, so the client (and a
  // replay after reconnect) doesn't leave it stuck in 'streaming'.
  const types = c.chunks.map((ch) => ch.type);
  assert.ok(types.lastIndexOf('text-delta') < types.lastIndexOf('text-end'));
});

test('an error payload inside a 200 stream fails the turn but keeps the partial text', async () => {
  // OpenRouter can report a provider failure mid-stream as a data payload.
  // The hand-written parser used to skip it and finish normally; now it ends
  // the turn as an error, after saving what was already streamed.
  fakeFetch((controller) => {
    controller.enqueue(sseData('Partial '));
    controller.enqueue(
      encoder.encode(`data: ${JSON.stringify({ error: { message: 'Provider returned error', code: 502 } })}\n\n`),
    );
    controller.close();
  });

  const c = collector();
  const persisted: string[] = [];

  await assert.rejects(
    () =>
      streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-8', {
        onComplete: (text) => {
          persisted.push(text);
        },
      }),
    (err: unknown) => {
      assert.equal(classifyChatError(err), 'llm_error');
      return true;
    },
  );

  assert.deepEqual(persisted, ['Partial ']);
  assert.equal(c.sent.some((s) => s.event === 'done'), false);
  const types = c.chunks.map((ch) => ch.type);
  assert.ok(types.lastIndexOf('text-delta') < types.lastIndexOf('text-end'));
});

function sseRaw(payload: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

/** Prose, then one show_comparison call streamed in two argument fragments. */
function proseThenComparison(controller: ReadableStreamDefaultController<Uint8Array>) {
  const args = JSON.stringify({
    title: 'Zeus vs Poseidon',
    subjects: ['Zeus', 'Poseidon'],
    rows: [{ aspect: 'Domain', values: ['Sky', 'Sea'], citations: [1, 9] }],
  });
  controller.enqueue(sseData('They rule different realms [1].'));
  controller.enqueue(
    sseRaw({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_1', type: 'function', function: { name: 'show_comparison', arguments: '' } },
            ],
          },
        },
      ],
    }),
  );
  for (const piece of [args.slice(0, 20), args.slice(20)]) {
    controller.enqueue(
      sseRaw({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: piece } }] } }] }),
    );
  }
  controller.enqueue(sseRaw({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }));
  controller.enqueue(encoder.encode('data: [DONE]\n\n'));
  controller.close();
}

function requestBody(fetchMock: Mock<typeof fetch>): Record<string, unknown> {
  const init = fetchMock.mock.calls[0].arguments[1] as RequestInit;
  return JSON.parse(String(init.body));
}

test('a tool-capable model streams prose, then a validated comparison component', async () => {
  const fetchMock = fakeFetch(proseThenComparison);
  const c = collector();
  const persisted: string[] = [];
  let persistedChunks: UIMessageChunk[] = [];

  await streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-9', {
    modelId: 'anthropic/claude-haiku-4-5',
    tools: createDisplayTools(2),
    onComplete: (text, chunks) => {
      persisted.push(text);
      persistedChunks = chunks;
    },
  });

  const body = requestBody(fetchMock);
  assert.ok(Array.isArray(body.tools) && body.tools.length === 1);
  // The prompt tells the model when to use it, ahead of the question.
  const [first] = body.messages as { role: string; content: unknown }[];
  assert.equal(first.role, 'system');
  assert.match(JSON.stringify(first.content), /show_comparison/);

  const types = c.chunks.map((ch) => ch.type);
  const textEnd = types.lastIndexOf('text-delta');
  assert.ok(textEnd >= 0 && textEnd < types.indexOf('tool-input-start'));
  assert.ok(types.indexOf('tool-input-start') < types.indexOf('tool-input-available'));
  assert.ok(types.indexOf('tool-input-available') < types.indexOf('tool-output-available'));

  // The component renders from the validated output: [9] pointed past the two
  // sources this turn retrieved, so it is gone; [1] stays.
  const output = c.chunks.find((ch) => ch.type === 'tool-output-available') as { output: unknown };
  assert.deepEqual(output.output, {
    title: 'Zeus vs Poseidon',
    subjects: ['Zeus', 'Poseidon'],
    rows: [{ aspect: 'Domain', values: ['Sky', 'Sea'], citations: [1] }],
  });

  // One model call: the tool result is not fed back for a second step.
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(c.sent.at(-1)?.event, 'done');
  assert.deepEqual(persisted, ['They rule different realms [1].']);
  // The caller gets exactly what the client got, to store the component too.
  assert.deepEqual(persistedChunks, c.chunks);
});

test('a comparison that fails validation fails only the component, not the answer', async () => {
  // Five subjects is over the schema's limit of four (seen live from DeepSeek).
  const args = JSON.stringify({
    title: 'Five gods',
    subjects: ['Zeus', 'Hera', 'Poseidon', 'Hades', 'Athena'],
    rows: [{ aspect: 'Domain', values: ['a', 'b', 'c', 'd', 'e'], citations: [1] }],
  });
  fakeFetch((controller) => {
    controller.enqueue(sseData('Several gods [1].'));
    controller.enqueue(
      sseRaw({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_1', type: 'function', function: { name: 'show_comparison', arguments: args } },
              ],
            },
          },
        ],
      }),
    );
    controller.enqueue(sseRaw({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }));
    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
    controller.close();
  });
  const c = collector();
  const persisted: string[] = [];

  await streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-10', {
    modelId: 'anthropic/claude-haiku-4-5',
    tools: createDisplayTools(2),
    onComplete: (text) => {
      persisted.push(text);
    },
  });

  const types = c.chunks.map((ch) => ch.type);
  assert.ok(types.includes('tool-output-error'));
  assert.equal(types.includes('tool-output-available'), false);
  assert.equal(c.sent.at(-1)?.event, 'done');
  assert.deepEqual(persisted, ['Several gods [1].']);
});

test('a model without tool support gets no tools in its request', async () => {
  const fetchMock = fakeFetch((controller) => {
    controller.enqueue(sseData('Plain answer.'));
    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
    controller.close();
  });
  const c = collector();

  await streamLlmAnswer(c.sink, 'prompt', new AbortController().signal, 'req-10', {
    modelId: 'meta-llama/llama-3.3-70b-instruct:free',
    tools: createDisplayTools(2),
  });

  const body = requestBody(fetchMock);
  assert.equal(body.tools, undefined);
  // Nor the guidance about them: the prompt is exactly the plain one.
  assert.deepEqual(
    (body.messages as { role: string }[]).map((m) => m.role),
    ['user'],
  );
  assert.equal(c.text().join(''), 'Plain answer.');
});

test('Kimi streams replies and generates titles directly with only the Kimi key', async (t) => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, KIMI_API_KEY: 'kimi-test-key' };
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.KIMI_BASE_URL;

  const endpoint = 'https://api.moonshot.cn/v1/chat/completions';
  const request = mock.method(globalThis, 'fetch', async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.stream) {
      const events = [
        { choices: [{ delta: { reasoning_content: 'internal reasoning' } }] },
        { choices: [{ delta: { content: 'Kimi answer' } }] },
      ];
      return new Response(events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('')
        + 'data: [DONE]\n\n');
    }
    return Response.json({ choices: [{ message: { content: 'Kimi title' } }] });
  });

  const c = collector();
  const history = [{ role: 'assistant' as const, content: 'Earlier answer' }];
  const signal = new AbortController().signal;
  const persisted: string[] = [];
  await streamLlmAnswer(c.sink, 'Follow-up', signal, 'req-kimi', {
    history,
    modelId: KIMI_CHAT_MODEL_ID,
    onComplete: (answer) => { persisted.push(answer); },
  });
  const title = await generateConversationTitle('First question', { modelId: KIMI_CHAT_MODEL_ID, signal });

  // Kimi's reasoning_content stays off the wire; only the answer streams.
  assert.equal(c.text().join(''), 'Kimi answer');
  assert.deepEqual(c.sent, [{ event: 'done', data: { requestId: 'req-kimi' } }]);
  assert.deepEqual(persisted, ['Kimi answer']);
  assert.equal(title, 'Kimi title');
  assert.equal(request.mock.callCount(), 2);

  const bodies = request.mock.calls.map(({ arguments: [url, init] }) => {
    assert.equal(url, endpoint);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer kimi-test-key');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, KIMI_CHAT_MODEL_ID);
    assert.equal(body.reasoning_effort, 'low');
    return body;
  });
  assert.equal(bodies[0].stream, true);
  assert.deepEqual(bodies[0].messages, [...history, { role: 'user', content: 'Follow-up' }]);
  assert.equal(bodies[1].stream, false);
});
