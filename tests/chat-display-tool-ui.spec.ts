/**
 * E2E (UI): the `show_comparison` Answer Component — ADR-017, issue #88
 *
 * Every API the chat page calls is mocked (as in batch-upload.spec.ts), and
 * POST /api/chat/stream is fulfilled with a hand-written UI Message Stream, so
 * this checks the renderer's side of the tool-part contract without OpenRouter:
 * prose and component render in part order, component citations resolve and
 * count as used sources, a failed tool keeps the prose, and labels follow the
 * language. The model side (a real tool call) is covered by lib/llm/chat.test.ts.
 */
import { test, expect, type Page } from "@playwright/test"

const KB_ID = "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"
const CONVERSATION_ID = "8b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e"
const FILE_ID = "9c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f"

const ok = (data: unknown) => JSON.stringify({ requestId: "req-mock", ok: true, data })

const chunk = (index: number) => ({
  index,
  chunkId: `00000000-0000-4000-8000-00000000000${index}`,
  fileId: FILE_ID,
  fileName: "olympus.md",
  quote: `Quote number ${index}.`,
  score: 0.9 - index / 10,
  scoreType: "rerank",
})
const CITATIONS = [chunk(1), chunk(2), chunk(3)]

const PROSE = "Zeus rules the sky [1], while Poseidon rules the sea."

const COMPARISON = {
  title: "Zeus vs Poseidon",
  subjects: ["Zeus", "Poseidon"],
  rows: [
    { aspect: "Domain", values: ["Sky", "Sea"], citations: [2] },
    { aspect: "Symbol", values: ["Thunderbolt", "Trident"], citations: [] },
  ],
}

/** How the tool part ends: validated output, input that failed the schema, or never (the turn ended first). */
type ToolOutcome = "available" | "error" | "unfinished"

function streamBody(requestId: string, outcome: ToolOutcome): string {
  const toolCallId = "call-1"
  const chunks: unknown[] = [
    { type: "start", messageId: requestId, messageMetadata: { requestId, conversationId: CONVERSATION_ID, model: null } },
    { type: "data-citations", data: CITATIONS },
    { type: "text-start", id: "0" },
    { type: "text-delta", id: "0", delta: PROSE },
    { type: "text-end", id: "0" },
    { type: "tool-input-start", toolCallId, toolName: "show_comparison" },
    // What the SDK writes when the model's input fails the schema (e.g. five subjects).
    ...(outcome === "error"
      ? [
          { type: "tool-input-error", toolCallId, toolName: "show_comparison", input: COMPARISON, errorText: "" },
          { type: "tool-output-error", toolCallId, errorText: "" },
        ]
      : [{ type: "tool-input-available", toolCallId, toolName: "show_comparison", input: COMPARISON }]),
    ...(outcome === "available" ? [{ type: "tool-output-available", toolCallId, output: COMPARISON }] : []),
    { type: "finish", finishReason: "stop" },
  ]
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n"
}

/** What GET /api/conversations/:id returns once both turns are stored (#89). */
function storedMessages(now: string) {
  const row = (id: string, role: string, content: string, extra: Record<string, unknown> = {}) => ({
    id,
    conversationId: CONVERSATION_ID,
    role,
    content,
    retrievedChunks: null,
    uiParts: null,
    createdAt: now,
    ...extra,
  })
  return [
    row("00000000-0000-4000-8000-0000000000a1", "user", "Who is Zeus?"),
    // An answer stored before ui_parts existed: rebuilt from content + retrieved chunks.
    row("00000000-0000-4000-8000-0000000000a2", "assistant", "Zeus is the king of the gods [1].", {
      retrievedChunks: CITATIONS,
    }),
    row("00000000-0000-4000-8000-0000000000a3", "user", "How do Zeus and Poseidon differ?"),
    row("00000000-0000-4000-8000-0000000000a4", "assistant", "(derived content, not shown)", {
      retrievedChunks: CITATIONS,
      uiParts: [
        { type: "data-citations", data: CITATIONS },
        { type: "text", text: PROSE },
        { type: "tool-show_comparison", toolCallId: "call-1", state: "output-available", input: COMPARISON, output: COMPARISON },
      ],
    }),
  ]
}

async function mockChatPage(page: Page, outcome: ToolOutcome, { stored = false } = {}) {
  const now = new Date().toISOString()
  const conversation = {
    id: CONVERSATION_ID,
    knowledgeBaseId: KB_ID,
    title: "New chat",
    model: null,
    createdAt: now,
    updatedAt: now,
  }
  await page.route(
    (url) => url.pathname === "/api/knowledge-bases",
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: ok({
          knowledgeBase: { id: KB_ID, name: "Display tool e2e", description: "", createdAt: now, updatedAt: now },
        }),
      }),
  )
  await page.route(
    (url) => url.pathname === "/api/conversations",
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ contentType: "application/json", body: ok({ conversation }) })
        : route.fulfill({
            contentType: "application/json",
            body: ok({ conversations: stored ? [conversation] : [] }),
          }),
  )
  await page.route(
    (url) => url.pathname === `/api/conversations/${CONVERSATION_ID}`,
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: ok({ conversation: { ...conversation, messages: stored ? storedMessages(now) : [] } }),
      }),
  )
  await page.route(
    (url) => url.pathname === "/api/files",
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: ok({
          files: [
            {
              id: FILE_ID,
              name: "olympus.md",
              type: "text/markdown",
              size: 64,
              status: "indexed",
              createdAt: now,
              knowledgeBaseId: KB_ID,
            },
          ],
        }),
      }),
  )
  await page.route(
    (url) => url.pathname === `/api/files/${FILE_ID}/chunks`,
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: ok({
          chunkCount: 1,
          chunks: [{ id: CITATIONS[1].chunkId, fileId: FILE_ID, idx: 0, text: "Zeus rules the sky.", meta: {} }],
        }),
      }),
  )
  await page.route(
    (url) => url.pathname === "/api/chat/stream",
    (route) =>
      route.fulfill({
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "x-vercel-ai-ui-message-stream": "v1",
          "x-run-id": "run-1",
        },
        body: streamBody("req-answer", outcome),
      }),
  )
}

async function ask(page: Page, question: string) {
  await page.goto(`/knowledge-bases/${KB_ID}/chat`)
  await page.getByRole("textbox").fill(question)
  await page.getByRole("button", { name: /^(Send|发送)$/ }).click()
}

test.describe("Chat — comparison table Answer Component", () => {
  test("renders after the prose, and its citations count as used sources", async ({ page }) => {
    await mockChatPage(page, "available")
    await ask(page, "How do Zeus and Poseidon differ?")

    const answer = page.getByTestId("assistant-message").last()
    const table = answer.getByTestId("comparison-table")
    await expect(table).toBeVisible()
    await expect(table.locator("figcaption")).toHaveText("Zeus vs Poseidon")
    await expect(table.getByRole("columnheader")).toHaveText(["Aspect", "Zeus", "Poseidon"])
    await expect(table.getByRole("rowheader").first()).toContainText("Domain")
    await expect(table.getByRole("cell").first()).toHaveText("Sky")

    // Order: the prose is laid out above the component.
    const proseBox = await answer.getByText("Zeus rules the sky").boundingBox()
    const tableBox = await table.boundingBox()
    expect(proseBox!.y).toBeLessThan(tableBox!.y)

    // The row's citation resolves against this turn's sources.
    const rowCitation = table.getByTestId("inline-citation")
    await expect(rowCitation).toHaveAttribute("aria-label", /2 — olympus\.md/)
    // …and opens that source, like a citation in the prose.
    await rowCitation.click()
    await expect(page.getByRole("dialog", { name: "olympus.md" })).toBeVisible()
    await page.keyboard.press("Escape")

    // Used sources = the prose's [1] ∪ the component's [2]; the uncited [3] is not listed.
    const sources = page.getByTestId("citation")
    await expect(sources).toHaveCount(2)
    await expect(sources.nth(0)).toContainText("[1]")
    await expect(sources.nth(1)).toContainText("[2]")
    await expect(page.getByTestId("no-citation-warning")).toHaveCount(0)
  })

  test("a failed tool shows a notice and keeps the prose", async ({ page }) => {
    await mockChatPage(page, "error")
    await ask(page, "How do Zeus and Poseidon differ?")

    const answer = page.getByTestId("assistant-message").last()
    await expect(answer.getByTestId("comparison-error")).toHaveText("The comparison table could not be shown.")
    await expect(answer).toContainText("Zeus rules the sky")
    await expect(answer.getByTestId("comparison-table")).toHaveCount(0)
    // The turn itself did not fail.
    await expect(page.getByTestId("chat-error")).toHaveCount(0)
  })

  test("a component the turn ended before finishing reads as failed, not loading", async ({ page }) => {
    await mockChatPage(page, "unfinished")
    await ask(page, "How do Zeus and Poseidon differ?")

    const answer = page.getByTestId("assistant-message").last()
    await expect(answer.getByTestId("comparison-error")).toBeVisible()
    await expect(answer.getByTestId("comparison-pending")).toHaveCount(0)
    await expect(answer).toContainText("Zeus rules the sky")
  })

  test("after a reload the stored answer keeps prose and table in order; an older answer shows as before", async ({
    page,
  }) => {
    await mockChatPage(page, "available", { stored: true })
    await page.goto(`/knowledge-bases/${KB_ID}/chat?chatid=${CONVERSATION_ID}`)

    const answers = page.getByTestId("assistant-message")
    await expect(answers).toHaveCount(2)

    const older = answers.nth(0)
    await expect(older).toContainText("Zeus is the king of the gods")
    await expect(older.getByTestId("comparison-table")).toHaveCount(0)

    const latest = answers.nth(1)
    const table = latest.getByTestId("comparison-table")
    await expect(table).toBeVisible()
    // Restored from ui_parts, not from the derived `content`.
    await expect(latest).not.toContainText("derived content")
    const proseBox = await latest.getByText("Zeus rules the sky").boundingBox()
    expect(proseBox!.y).toBeLessThan((await table.boundingBox())!.y)
  })

  test("labels follow the interface language when it is switched", async ({ page }) => {
    await mockChatPage(page, "available", { stored: true })
    await page.goto(`/knowledge-bases/${KB_ID}/chat?chatid=${CONVERSATION_ID}`)

    const header = page.getByTestId("comparison-table").getByRole("columnheader").first()
    await expect(header).toHaveText("Aspect")
    await page.getByRole("button", { name: "Settings" }).first().click()
    await page.getByRole("menuitemradio", { name: "Chinese" }).click()
    await expect(header).toHaveText("对比项")
  })
})
