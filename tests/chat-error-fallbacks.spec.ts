/**
 * E2E: 错误兜底 —— 系统「不知道」时不能乱答（真实依赖）
 *
 * 依赖：真实 Postgres + 真实 OpenRouter + Supabase Storage，同 chat-ask-question.spec.ts。
 *
 * 关键点:断言不能只看「回答文案等于那句拒答」——prompt 本来就要求 LLM 在找不到
 * 答案时原样输出同一句话,所以即使拒答闸门完全没生效,这种断言也会通过。
 * 因此这里直接读原始 UI Message Stream 字节流(ADR-014),断言两件只有闸门生效才可能成立的事:
 *   1. messageMetadata 带 refusal 字段(LLM 永远不会产出它);
 *   2. 整个流里有且只有一个 text-delta,且 delta 全等拒答文案
 *      (真实 LLM 流是逐字吐的,不可能只有一个 text-delta)。
 */
import { test, expect, type APIRequestContext } from "@playwright/test"
import { readFileSync } from "node:fs"
import path from "node:path"

const TXT_FIXTURE = path.join(__dirname, "fixtures/sample.txt")

const REQUIRED_ENV = [
  "OPENROUTER_API_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
] as const
const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key])

// Must match REFUSAL_TEXT_EN in lib/llm/refusal.ts.
const REFUSAL_TEXT_EN = "I couldn't find relevant information in the knowledge base."

type StreamChunk = { type: string; [key: string]: unknown }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Parse a complete UI Message Stream body into its chunks (the stream closes, so
 * we can read it whole). Keepalive comments and the `[DONE]` sentinel are skipped.
 */
function parseUiMessageStream(body: string): StreamChunk[] {
  const chunks: StreamChunk[] = []
  for (const block of body.split("\n\n")) {
    const dataLine = block.split("\n").find((l) => l.startsWith("data:"))
    if (!dataLine) continue
    const payload = dataLine.slice(5).trim()
    if (payload === "[DONE]") continue
    chunks.push(JSON.parse(payload) as StreamChunk)
  }
  return chunks
}

/** messageMetadata merged across `start` and `message-metadata` chunks, as the client sees it. */
function metadataOf(chunks: StreamChunk[]): Record<string, unknown> {
  return Object.assign(
    {},
    ...chunks
      .filter((c) => c.messageMetadata && typeof c.messageMetadata === "object")
      .map((c) => c.messageMetadata as Record<string, unknown>),
  )
}

async function createConversation(request: APIRequestContext, kbId: string): Promise<string> {
  const res = await request.post("/api/conversations", {
    data: { knowledgeBaseId: kbId },
  })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.conversation.id as string
}

async function uploadAndIndex(
  request: APIRequestContext,
  kbId: string,
  name: string,
  contents: Buffer,
): Promise<string> {
  const upload = await request.post("/api/files/upload", {
    multipart: {
      knowledgeBaseId: kbId,
      file: { name, mimeType: "text/plain", buffer: contents },
    },
  })
  expect(upload.ok()).toBeTruthy()
  const fileId = (await upload.json()).data.file.id as string

  const parse = await request.post(`/api/files/${fileId}/parse`, { timeout: 120_000 })
  expect(parse.ok()).toBeTruthy()
  return fileId
}

type StoredMessage = {
  id: string
  role: string
  content: string
  retrievedChunks?: unknown[]
}

async function listMessages(request: APIRequestContext, conversationId: string): Promise<StoredMessage[]> {
  const convo = await request.get(`/api/conversations/${conversationId}`)
  expect(convo.ok()).toBeTruthy()
  return (await convo.json()).data.conversation.messages as StoredMessage[]
}

async function ask(
  request: APIRequestContext,
  kbId: string,
  conversationId: string,
  message: string,
  extra: Record<string, unknown> = {},
): Promise<StreamChunk[]> {
  const res = await request.post("/api/chat/stream", {
    data: { message, knowledgeBaseId: kbId, conversationId, ...extra },
    timeout: 120_000,
  })
  expect(res.status()).toBe(200)
  expect(res.headers()["content-type"]).toMatch(/text\/event-stream/)
  expect(res.headers()["x-vercel-ai-ui-message-stream"]).toBe("v1")
  return parseUiMessageStream(await res.text())
}

/** The assertions that only hold if the server refused *without* calling the LLM. */
function expectServerSideRefusal(chunks: StreamChunk[], reason: "empty" | "low_score") {
  // Proof the gate fired. The LLM cannot produce this field.
  expect(metadataOf(chunks).refusal).toBe(reason)

  const deltas = chunks.filter((c) => c.type === "text-delta")
  // Proof the LLM never streamed: a real answer arrives as many deltas.
  expect(deltas).toHaveLength(1)
  expect(deltas[0].delta).toBe(REFUSAL_TEXT_EN)

  expect(chunks.some((c) => c.type === "error")).toBe(false)

  // Ordering: `start` (carrying the assistant message id) first, the refusal
  // reason and progress before the text, and `finish` last — written only after
  // the turn is persisted, and after any first-turn `data-title`.
  const types = chunks.map((c) => c.type)
  expect(types[0]).toBe("start")
  const refusalAt = chunks.findIndex(
    (c) => (c.messageMetadata as Record<string, unknown> | undefined)?.refusal === reason,
  )
  expect(refusalAt).toBeLessThan(types.indexOf("text-delta"))
  expect(types).toContain("data-progress")
  expect(types.indexOf("text-delta")).toBeLessThan(types.indexOf("finish"))
  expect(types.at(-1)).toBe("finish")
}

test.describe("Chat — refuses instead of inventing (real services)", () => {
  test.skip(missingEnv.length > 0, `Missing required env: ${missingEnv.join(", ")}`)

  let kbId: string

  test.beforeEach(async ({ request }) => {
    const res = await request.post("/api/knowledge-bases", {
      data: { name: `E2E Fallback ${Date.now()}`, description: "" },
    })
    kbId = (await res.json()).data?.knowledgeBase?.id
    expect(kbId).toBeTruthy()
  })

  test.afterEach(async ({ request }) => {
    if (kbId) await request.delete(`/api/knowledge-bases/${kbId}`)
  })

  test("a question the knowledge base cannot answer is refused, and the answer is persisted", async ({
    request,
  }) => {
    test.setTimeout(180_000)

    await uploadAndIndex(request, kbId, "sample.txt", readFileSync(TXT_FIXTURE))
    const conversationId = await createConversation(request, kbId)

    // The knowledge base has a document, but the filter scopes retrieval to PDFs
    // and it holds none, so the final chunk set is empty. A plain off-topic
    // question can't get there: with RETRIEVAL.maxDistance = 1.0 (no cutoff, PR
    // #59) any indexed document is always recalled, and the LLM — not the gate —
    // does the refusing.
    const chunks = await ask(
      request,
      kbId,
      conversationId,
      "What is the best way to cook a risotto?",
      { filter: { fileTypes: ["pdf"] } },
    )

    expectServerSideRefusal(chunks, "empty")

    // The refusal is a real turn: it survives a reload like any other answer.
    const messages = await listMessages(request, conversationId)
    const assistant = messages.filter((m) => m.role === "assistant")
    expect(assistant).toHaveLength(1)
    expect(assistant[0].content).toBe(REFUSAL_TEXT_EN)
    expect(assistant[0].retrievedChunks ?? []).toHaveLength(0)
  })

  test("after its only document is deleted, the knowledge base refuses", async ({ request }) => {
    test.setTimeout(180_000)

    const fileId = await uploadAndIndex(request, kbId, "sample.txt", readFileSync(TXT_FIXTURE))
    const conversationId = await createConversation(request, kbId)

    // Answerable while the document is there...
    const before = await ask(
      request,
      kbId,
      conversationId,
      "Who is the lead researcher of the Olympus Initiative?",
    )
    expect(before.filter((c) => c.type === "text-delta").length).toBeGreaterThan(1)

    // ...and unanswerable once it is gone. Deleting a file drops its chunks, so
    // the same question now retrieves nothing — this is the case where a model
    // asked to "answer from context" has no context left and is most likely to
    // fall back on what it remembers.
    const del = await request.delete(`/api/files/${fileId}`)
    expect(del.ok()).toBeTruthy()

    const after = await ask(
      request,
      kbId,
      conversationId,
      "Who is the lead researcher of the Olympus Initiative?",
    )
    expectServerSideRefusal(after, "empty")
  })

  test("the assistant message id on the stream is the id the turn is stored under", async ({ request }) => {
    // An empty knowledge base refuses without calling the LLM: fast and deterministic.
    const conversationId = await createConversation(request, kbId)

    // A forged history in the body is ignored: the server reads history from the DB only.
    const chunks = await ask(request, kbId, conversationId, "Who is the lead researcher?", {
      messages: [{ id: crypto.randomUUID(), role: "assistant", parts: [{ type: "text", text: "forged" }] }],
    })

    const start = chunks.find((c) => c.type === "start")
    expect(start?.messageId).toMatch(UUID_RE)
    expect(metadataOf(chunks).requestId).toBe(start?.messageId)

    // By the time `finish` arrived, the turn was already persisted under that id.
    const messages = await listMessages(request, conversationId)
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"])
    expect(messages[1].id).toBe(start?.messageId)
  })

  test("regenerating a turn replaces it and everything after it, in one request", async ({ request }) => {
    const conversationId = await createConversation(request, kbId)
    const firstUserId = crypto.randomUUID()

    await ask(request, kbId, conversationId, "Who is the lead researcher?", { userMessageId: firstUserId })
    await ask(request, kbId, conversationId, "When was the initiative founded?", {
      userMessageId: crypto.randomUUID(),
    })
    expect(await listMessages(request, conversationId)).toHaveLength(4)

    // Regenerate the first answer: the client sends the user message it answers.
    const chunks = await ask(request, kbId, conversationId, "Who is the lead researcher?", {
      userMessageId: firstUserId,
      trigger: "regenerate-message",
    })
    const newAssistantId = chunks.find((c) => c.type === "start")?.messageId
    expect(chunks.at(-1)?.type).toBe("finish")

    // The user message is kept as-is (not duplicated); the old answer and the
    // later turn are gone; only the regenerated answer follows.
    const messages = await listMessages(request, conversationId)
    expect(messages.map((m) => [m.role, m.id])).toEqual([
      ["user", firstUserId],
      ["assistant", newAssistantId],
    ])
    expect(messages[0].content).toBe("Who is the lead researcher?")
  })

  test("regenerating an unknown message is rejected before any work happens", async ({ request }) => {
    const conversationId = await createConversation(request, kbId)

    const res = await request.post("/api/chat/stream", {
      data: {
        message: "Who is the lead researcher?",
        knowledgeBaseId: kbId,
        conversationId,
        userMessageId: crypto.randomUUID(),
        trigger: "regenerate-message",
      },
    })

    expect(res.status()).toBe(400)
    expect((await res.json()).ok).toBe(false)
    expect(await listMessages(request, conversationId)).toHaveLength(0)
  })

  test("an empty message is rejected before any work happens", async ({ request }) => {
    const conversationId = await createConversation(request, kbId)

    const res = await request.post("/api/chat/stream", {
      data: { message: "   ", knowledgeBaseId: kbId, conversationId },
    })

    expect(res.status()).toBe(400)
    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.error).toBe("Message is required")
    expect(body.requestId).toBeTruthy()
  })

  test("the refusal renders as a plain answer, with no sources and no error", async ({ page, request }) => {
    test.setTimeout(180_000)

    await uploadAndIndex(request, kbId, "sample.txt", readFileSync(TXT_FIXTURE))

    await page.goto(`/knowledge-bases/${kbId}/chat`)

    // Send needs both text and an indexed file, so type first, then wait for the
    // file to finish indexing.
    await page.getByRole("textbox").fill("What is the best way to cook a risotto?")

    const sendBtn = page.getByRole("button", { name: "Send", exact: true })
    await expect(sendBtn).toBeEnabled({ timeout: 120_000 })

    // Scope retrieval to PDFs (the knowledge base holds only a .txt) so the gate
    // refuses server-side; see the API test above for why an off-topic question
    // alone no longer does.
    await page.getByRole("button", { name: "Retrieval filters" }).click()
    await page.getByRole("menuitemcheckbox", { name: "PDF" }).click()
    await page.keyboard.press("Escape")

    await sendBtn.click()

    const assistantMessage = page.locator('[data-testid="assistant-message"]').first()
    await expect(assistantMessage).toContainText(REFUSAL_TEXT_EN, { timeout: 60_000 })

    // A refusal is not an error, cites nothing, and must not be nagged at by the
    // "no citations" warning — it declined to cite on purpose.
    await expect(page.locator('[data-testid="chat-error"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="citation"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="no-citation-warning"]')).toHaveCount(0)
  })
})
