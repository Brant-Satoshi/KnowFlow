/**
 * E2E (API): 断线重连 / 显式停止 —— ADR-015, issue #77（真实依赖）
 *
 * 依赖：真实 Postgres + 真实 OpenRouter + Supabase Storage，同 chat-error-fallbacks.spec.ts。
 *
 * 一次生成（Run）不再跟发起它的请求绑定：
 *   - 同一对话同时最多一个进行中的生成，第二次 POST 得到 409 active_run_exists；
 *   - 客户端中途断开后，生成照常跑完并入库；GET 重连先重放已输出的全部内容，再接实时输出；
 *   - 没有进行中的生成时 GET 返回 204；
 *   - 停止是显式的 DELETE，按 runId 幂等，旧 runId 不会误杀新的生成。
 *
 * Playwright 的 request fixture 只能整段读响应体，所以「读到一半就断开」用 Node fetch +
 * 同一个会话 cookie 来做。
 */
import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test"
import { readFileSync } from "node:fs"
import path from "node:path"

const BASE_URL = "http://localhost:3000"
const TXT_FIXTURE = path.join(__dirname, "fixtures/sample.txt")

const REQUIRED_ENV = [
  "OPENROUTER_API_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
] as const
const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key])

// A question with a long answer, so there is time to disconnect or stop mid-stream.
const LONG_QUESTION =
  "Describe every fact in the Olympus Initiative brief in detail: its stations, funding, timeline and findings. Write at least 300 words."

type StreamChunk = { type: string; [key: string]: unknown }

/** An SSE response read chunk by chunk, so a test can stop reading part-way. */
class LiveStream {
  private buffer = ""
  private readonly decoder = new TextDecoder()
  readonly chunks: StreamChunk[] = []

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  /** Read until `until` matches a chunk (returns it) or the stream ends (returns null). */
  async readUntil(until: (chunk: StreamChunk) => boolean): Promise<StreamChunk | null> {
    for (;;) {
      const sep = this.buffer.indexOf("\n\n")
      if (sep >= 0) {
        const block = this.buffer.slice(0, sep)
        this.buffer = this.buffer.slice(sep + 2)
        const dataLine = block.split("\n").find((l) => l.startsWith("data:"))
        if (!dataLine) continue
        const payload = dataLine.slice(5).trim()
        if (payload === "[DONE]") continue
        const chunk = JSON.parse(payload) as StreamChunk
        this.chunks.push(chunk)
        if (until(chunk)) return chunk
        continue
      }
      const { done, value } = await this.reader.read()
      if (done) return null
      this.buffer += this.decoder.decode(value, { stream: true })
    }
  }

  async readToEnd(): Promise<StreamChunk[]> {
    await this.readUntil(() => false)
    return this.chunks
  }

  /** Drop the connection, as a network loss or page close would. */
  async disconnect() {
    await this.reader.cancel()
  }
}

function textOf(chunks: StreamChunk[]): string {
  return chunks
    .filter((c) => c.type === "text-delta")
    .map((c) => c.delta as string)
    .join("")
}

async function cookieHeader(request: APIRequestContext): Promise<string> {
  const { cookies } = await request.storageState()
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ")
}

async function startAsk(
  cookie: string,
  kbId: string,
  conversationId: string,
  message: string,
): Promise<{ status: number; runId: string; stream: LiveStream }> {
  const res = await fetch(`${BASE_URL}/api/chat/stream`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ message, knowledgeBaseId: kbId, conversationId }),
  })
  expect(res.status).toBe(200)
  const stream = new LiveStream(res.body!.getReader())
  const start = await stream.readUntil((c) => c.type === "start")
  expect(start).not.toBeNull()
  return { status: res.status, runId: start!.messageId as string, stream }
}

async function reconnect(cookie: string, conversationId: string): Promise<Response> {
  return fetch(`${BASE_URL}/api/chat/stream/${conversationId}`, { headers: { cookie } })
}

async function createConversation(request: APIRequestContext, kbId: string): Promise<string> {
  const res = await request.post("/api/conversations", { data: { knowledgeBaseId: kbId } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.conversation.id as string
}

async function uploadAndIndex(request: APIRequestContext, kbId: string) {
  const upload = await request.post("/api/files/upload", {
    multipart: {
      knowledgeBaseId: kbId,
      file: { name: "sample.txt", mimeType: "text/plain", buffer: readFileSync(TXT_FIXTURE) },
    },
  })
  expect(upload.ok()).toBeTruthy()
  const fileId = (await upload.json()).data.file.id as string
  const parse = await request.post(`/api/files/${fileId}/parse`, { timeout: 120_000 })
  expect(parse.ok()).toBeTruthy()
}

type StoredMessage = {
  id: string
  role: string
  content: string
  uiParts?: { type: string; text?: string }[] | null
}

/** The answer's prose as streamed: its stored text parts, or `content` for a prose-only row. */
function storedProse(m: StoredMessage): string {
  if (!m.uiParts) return m.content
  return m.uiParts
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("")
}

async function listMessages(request: APIRequestContext, conversationId: string): Promise<StoredMessage[]> {
  const res = await request.get(`/api/conversations/${conversationId}`)
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.conversation.messages as StoredMessage[]
}

/** Poll until the run's assistant message is stored (the run finished on the server). */
async function waitForStoredAnswer(
  request: APIRequestContext,
  conversationId: string,
  runId: string,
): Promise<StoredMessage> {
  let found: StoredMessage | undefined
  await expect
    .poll(
      async () => {
        found = (await listMessages(request, conversationId)).find((m) => m.id === runId)
        return Boolean(found)
      },
      { timeout: 120_000, intervals: [500] },
    )
    .toBe(true)
  return found!
}

async function stopRun(request: APIRequestContext, conversationId: string, runId: string) {
  const res = await request.delete(`/api/chat/stream/${conversationId}?runId=${runId}`)
  return { status: res.status(), body: await res.json() }
}

test.describe("Chat — resumable runs and explicit stop (real services)", () => {
  test.skip(missingEnv.length > 0, `Missing required env: ${missingEnv.join(", ")}`)
  test.setTimeout(240_000)

  let kbId: string
  let cookie: string

  test.beforeAll(async ({ request }) => {
    const res = await request.post("/api/knowledge-bases", {
      data: { name: `E2E Resume ${Date.now()}`, description: "" },
    })
    kbId = (await res.json()).data?.knowledgeBase?.id
    expect(kbId).toBeTruthy()
    await uploadAndIndex(request, kbId)
    cookie = await cookieHeader(request)
  })

  test.afterAll(async ({ request }) => {
    if (kbId) await request.delete(`/api/knowledge-bases/${kbId}`)
  })

  test("a second question while a run is active gets 409 active_run_exists with the active runId", async ({
    request,
  }) => {
    const conversationId = await createConversation(request, kbId)
    const first = await startAsk(cookie, kbId, conversationId, LONG_QUESTION)

    // Sent as soon as `start` arrives, so it lands while the first run is still
    // in retrieval (embedding + rerank round trips): no model is fast enough to
    // have finished by then.
    const second = await request.post("/api/chat/stream", {
      data: { message: "Who is the lead researcher?", knowledgeBaseId: kbId, conversationId },
    })
    expect(second.status()).toBe(409)
    const body = await second.json()
    expect(body.ok).toBe(false)
    expect(body.error).toBe("active_run_exists")
    expect(body.data.activeRunId).toBe(first.runId)

    // Another conversation is not blocked.
    const other = await createConversation(request, kbId)
    const parallel = await startAsk(cookie, kbId, other, "Who is the lead researcher?")
    await parallel.stream.readToEnd()

    await first.stream.readToEnd()
    // The rejected question was never stored.
    const stored = await listMessages(request, conversationId)
    expect(stored.filter((m) => m.role === "user")).toHaveLength(1)
  })

  test("a disconnect does not stop the run; reconnecting replays from the start, then follows it live", async ({
    request,
  }) => {
    const conversationId = await createConversation(request, kbId)
    const first = await startAsk(cookie, kbId, conversationId, LONG_QUESTION)
    await first.stream.readUntil((c) => c.type === "text-delta")
    const seenBeforeDrop = textOf(first.stream.chunks)
    await first.stream.disconnect()

    const res = await reconnect(cookie, conversationId)
    expect(res.status).toBe(200)
    expect(res.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1")
    const replay = await new LiveStream(res.body!.getReader()).readToEnd()

    const types = replay.map((c) => c.type)
    expect(types[0]).toBe("start")
    expect(replay[0].messageId).toBe(first.runId)
    expect(types.at(-1)).toBe("finish")
    expect(types.filter((t) => t === "text-start")).toHaveLength(1)
    expect(types.filter((t) => t === "data-citations")).toHaveLength(1)

    const replayedText = textOf(replay)
    expect(replayedText.startsWith(seenBeforeDrop)).toBe(true)

    // The replay is the same run the DB stored, not a second generation. Compare
    // the prose: `content` also carries any Answer Component as text (ADR-017).
    const stored = await waitForStoredAnswer(request, conversationId, first.runId)
    expect(replayedText).toBe(storedProse(stored))
  })

  test("with no active run, reconnect answers 204", async ({ request }) => {
    const conversationId = await createConversation(request, kbId)
    const first = await startAsk(cookie, kbId, conversationId, "Who is the lead researcher?")
    await first.stream.readToEnd()

    const res = await reconnect(cookie, conversationId)
    expect(res.status).toBe(204)
  })

  test("stop aborts the active run and keeps the partial answer; it is idempotent", async ({ request }) => {
    // Stopping after the first token covers the partial answer, but whether the
    // run is still going by then depends on the model: a fast one (DeepSeek on
    // the short Olympus brief) can finish the whole answer before the stop
    // lands. So branch on what the server says happened instead of on timing.
    let conversationId = await createConversation(request, kbId)
    let run = await startAsk(cookie, kbId, conversationId, LONG_QUESTION)
    await run.stream.readUntil((c) => c.type === "text-delta")
    let stopped = await stopRun(request, conversationId, run.runId)
    expect(stopped.status).toBe(200)

    if (stopped.body.data.stopped) {
      // Stopped mid-answer: the partial text, then `finish`, no error part, and
      // exactly that partial text is what was stored.
      const chunks = await run.stream.readToEnd()
      expect(chunks.at(-1)?.type).toBe("finish")
      expect(chunks.some((c) => c.type === "error")).toBe(false)
      const partial = textOf(chunks)
      expect(partial.length).toBeGreaterThan(0)
      const stored = await waitForStoredAnswer(request, conversationId, run.runId)
      expect(storedProse(stored)).toBe(partial)
    } else {
      // The model outran the stop. Nothing was there to stop, and nothing was
      // cut short: the full answer streamed and was stored.
      expect(stopped.body.data).toEqual({ stopped: false })
      const chunks = await run.stream.readToEnd()
      expect(chunks.at(-1)?.type).toBe("finish")
      const stored = await waitForStoredAnswer(request, conversationId, run.runId)
      expect(storedProse(stored)).toBe(textOf(chunks))

      // Still prove stop aborts an active run, at a point no model can outrun:
      // right after `start`, while retrieval's embedding call is in flight and
      // before the LLM is called. No text was produced, so nothing is stored.
      conversationId = await createConversation(request, kbId)
      run = await startAsk(cookie, kbId, conversationId, LONG_QUESTION)
      stopped = await stopRun(request, conversationId, run.runId)
      expect(stopped.status).toBe(200)
      expect(stopped.body.data).toEqual({ stopped: true })
      const stoppedChunks = await run.stream.readToEnd()
      expect(stoppedChunks.at(-1)?.type).toBe("finish")
      expect(stoppedChunks.some((c) => c.type === "error")).toBe(false)
      expect(textOf(stoppedChunks)).toBe("")
      const messages = await listMessages(request, conversationId)
      expect(messages.map((m) => m.role)).toEqual(["user"])
    }

    const again = await stopRun(request, conversationId, run.runId)
    expect(again.status).toBe(200)
    expect(again.body.data).toEqual({ stopped: false })
  })

  test("a stale runId never stops a newer run", async ({ request }) => {
    const conversationId = await createConversation(request, kbId)
    const old = await startAsk(cookie, kbId, conversationId, "Who is the lead researcher?")
    await old.stream.readToEnd()

    const current = await startAsk(cookie, kbId, conversationId, "When was the initiative founded?")
    const stale = await stopRun(request, conversationId, old.runId)
    expect(stale.status).toBe(200)
    expect(stale.body.data).toEqual({ stopped: false })

    const chunks = await current.stream.readToEnd()
    expect(chunks.at(-1)?.type).toBe("finish")
    const stored = await waitForStoredAnswer(request, conversationId, current.runId)
    expect(storedProse(stored)).toBe(textOf(chunks))
  })

  test("stop and reconnect: 401 when signed out, 404 for another workspace's conversation", async ({
    request,
  }) => {
    const conversationId = await createConversation(request, kbId)
    const runId = crypto.randomUUID()

    // An explicit empty storageState: newContext would otherwise inherit the project's signed-in one.
    const signedOut = { cookies: [], origins: [] }
    const anonymous = await playwrightRequest.newContext({ baseURL: BASE_URL, storageState: signedOut })
    expect((await anonymous.get(`/api/chat/stream/${conversationId}`)).status()).toBe(401)
    expect((await anonymous.delete(`/api/chat/stream/${conversationId}?runId=${runId}`)).status()).toBe(401)
    await anonymous.dispose()

    const stranger = await playwrightRequest.newContext({ baseURL: BASE_URL, storageState: signedOut })
    const register = await stranger.post("/api/auth/register", {
      data: { email: `e2e-resume-${Date.now()}@knowflow.test`, password: "playwright-e2e-pass" },
    })
    expect(register.status()).toBe(201)
    expect((await stranger.get(`/api/chat/stream/${conversationId}`)).status()).toBe(404)
    expect((await stranger.delete(`/api/chat/stream/${conversationId}?runId=${runId}`)).status()).toBe(404)
    await stranger.dispose()
  })
})
