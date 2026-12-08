/**
 * E2E (API): Answer Components are stored and replayed — ADR-017, issue #89 (real services)
 *
 * Needs real Postgres + OpenRouter + Supabase Storage, like chat-resume-api.spec.ts.
 * The model decides whether to call `show_comparison`; the question is an
 * explicit comparison so a tool-capable model (the default, Claude Haiku 4.5)
 * reliably does. If this flakes on "no component", the model skipped the tool.
 */
import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test"
import { readFileSync } from "node:fs"
import path from "node:path"

const TXT_FIXTURE = path.join(__dirname, "fixtures/sample.txt")
const CHAT_MODEL = "anthropic/claude-haiku-4-5"
const COMPARISON_QUESTION =
  "Compare Phase 1 and Phase 2 of the Olympus Initiative: timeline and focus. Answer in prose, then show a comparison table."

const REQUIRED_ENV = ["OPENROUTER_API_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"] as const
const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key])

type StreamChunk = { type: string; [key: string]: unknown }
type StoredPart = { type: string; [key: string]: unknown }
type StoredMessage = { id: string; role: string; content: string; uiParts: StoredPart[] | null }

/** Parse a whole SSE body into UI Message Stream chunks. */
function parseSse(body: string): StreamChunk[] {
  return body
    .split("\n\n")
    .map((block) => block.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim())
    .filter((payload): payload is string => !!payload && payload !== "[DONE]")
    .map((payload) => JSON.parse(payload) as StreamChunk)
}

async function cookieHeader(request: APIRequestContext): Promise<string> {
  const { cookies } = await request.storageState()
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ")
}

async function listMessages(request: APIRequestContext, conversationId: string): Promise<StoredMessage[]> {
  const res = await request.get(`/api/conversations/${conversationId}`)
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.conversation.messages as StoredMessage[]
}

test.describe("Chat — Answer Components are stored and replayed (real services)", () => {
  test.skip(missingEnv.length > 0, `Missing required env: ${missingEnv.join(", ")}`)
  test.setTimeout(240_000)

  let kbId: string
  let conversationId: string

  test.beforeAll(async ({ request }) => {
    const res = await request.post("/api/knowledge-bases", {
      data: { name: `E2E Display tools ${Date.now()}`, description: "" },
    })
    kbId = (await res.json()).data?.knowledgeBase?.id
    expect(kbId).toBeTruthy()
    const upload = await request.post("/api/files/upload", {
      multipart: {
        knowledgeBaseId: kbId,
        file: { name: "sample.txt", mimeType: "text/plain", buffer: readFileSync(TXT_FIXTURE) },
      },
    })
    expect(upload.ok()).toBeTruthy()
    const fileId = (await upload.json()).data.file.id as string
    expect((await request.post(`/api/files/${fileId}/parse`, { timeout: 120_000 })).ok()).toBeTruthy()
  })

  test.afterAll(async ({ request }) => {
    if (kbId) await request.delete(`/api/knowledge-bases/${kbId}`)
  })

  test("a reconnect replays the whole component, and the stored answer keeps prose and table in order", async ({
    request,
    baseURL,
  }) => {
    const created = await request.post("/api/conversations", { data: { knowledgeBaseId: kbId } })
    conversationId = (await created.json()).data.conversation.id as string
    expect((await request.put(`/api/conversations/${conversationId}`, { data: { model: CHAT_MODEL } })).ok()).toBeTruthy()
    const cookie = await cookieHeader(request)

    const ask = await fetch(`${baseURL}/api/chat/stream`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ message: COMPARISON_QUESTION, knowledgeBaseId: kbId, conversationId }),
    })
    expect(ask.status).toBe(200)
    // Reconnect while the run is still going: the prose comes first, so the
    // table is still ahead. The replay must carry the component to its output.
    const replayRes = await fetch(`${baseURL}/api/chat/stream/${conversationId}`, { headers: { cookie } })
    expect(replayRes.status).toBe(200)
    const [original, replay] = await Promise.all([ask.text(), replayRes.text()].map((p) => p.then(parseSse)))

    for (const chunks of [original, replay]) {
      const types = chunks.map((c) => c.type)
      expect(types).toContain("tool-output-available")
      expect(types.indexOf("text-delta")).toBeLessThan(types.indexOf("tool-input-start"))
      expect(types.at(-1)).toBe("finish")
    }
    const output = replay.find((c) => c.type === "tool-output-available")!.output as { rows: unknown[] }
    expect(output.rows.length).toBeGreaterThan(0)

    const answer = (await listMessages(request, conversationId)).find((m) => m.role === "assistant")!
    expect(answer.uiParts?.map((p) => p.type)).toEqual([
      "data-citations",
      ...answer.uiParts!.filter((p) => p.type === "text").map(() => "text"),
      "tool-show_comparison",
    ])
    const component = answer.uiParts!.find((p) => p.type === "tool-show_comparison")!
    expect(component.state).toBe("output-available")
    expect(component.output).toEqual(output)
    // `content` is the prose plus the table as text, for history and the Python service.
    expect(answer.content).toContain("| Aspect |")
  })

  test("another workspace still gets 404 for the conversation", async ({ baseURL }) => {
    expect(conversationId).toBeTruthy()
    const stranger = await playwrightRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
    const register = await stranger.post("/api/auth/register", {
      data: { email: `e2e-display-${Date.now()}@knowflow.test`, password: "playwright-e2e-pass" },
    })
    expect(register.status()).toBe(201)
    expect((await stranger.get(`/api/conversations/${conversationId}`)).status()).toBe(404)
    await stranger.dispose()
  })
})
