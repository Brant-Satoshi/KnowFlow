/**
 * E2E (UI): opening a citation scrolls the file preview to the cited chunk,
 * on the first open and on every later one (when the chunks are already loaded).
 *
 * Every API the chat page calls is mocked, as in chat-display-tool-ui.spec.ts.
 */
import { test, expect, type Page } from "@playwright/test"

const KB_ID = "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"
const CONVERSATION_ID = "8b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e"
const FILE_ID = "9c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f"

const ok = (data: unknown) => JSON.stringify({ requestId: "req-mock", ok: true, data })

const chunkId = (idx: number) => `00000000-0000-4000-8000-${String(idx).padStart(12, "0")}`
const CHUNKS = Array.from({ length: 60 }, (_, idx) => {
  const text = `Chunk number ${idx}. ${"Filler text. ".repeat(30)}\n\n`
  return { id: chunkId(idx), fileId: FILE_ID, idx, text, meta: {} }
})

const citation = (fileName: string, index: number, idx: number) => ({
  index,
  chunkId: chunkId(idx),
  fileId: FILE_ID,
  fileName,
  quote: `Chunk number ${idx}.`,
  score: 0.9,
  scoreType: "rerank",
})

async function mockChatPage(page: Page, fileName: string) {
  const now = new Date().toISOString()
  const conversation = {
    id: CONVERSATION_ID,
    knowledgeBaseId: KB_ID,
    title: "Preview",
    model: null,
    createdAt: now,
    updatedAt: now,
  }
  const message = { conversationId: CONVERSATION_ID, retrievedChunks: null, uiParts: null, createdAt: now }
  const responses: Record<string, unknown> = {
    "/api/knowledge-bases": {
      knowledgeBase: { id: KB_ID, name: "Preview e2e", description: "", createdAt: now, updatedAt: now },
    },
    "/api/conversations": { conversations: [conversation] },
    [`/api/conversations/${CONVERSATION_ID}`]: {
      conversation: {
        ...conversation,
        messages: [
          { ...message, id: "00000000-0000-4000-8000-0000000000a1", role: "user", content: "Question?" },
          {
            ...message,
            id: "00000000-0000-4000-8000-0000000000a2",
            role: "assistant",
            content: "First fact [1]. Second fact [2].",
            retrievedChunks: [citation(fileName, 1, 30), citation(fileName, 2, 50)],
          },
        ],
      },
    },
    "/api/files": { files: [] },
    [`/api/files/${FILE_ID}/chunks`]: { chunkCount: CHUNKS.length, chunks: CHUNKS },
  }
  for (const [pathname, data] of Object.entries(responses)) {
    await page.route(
      (url) => url.pathname === pathname,
      (route) => route.fulfill({ contentType: "application/json", body: ok(data) }),
    )
  }
}

// Plain text renders chunk by chunk; markdown renders as one document.
for (const fileName of ["notes.txt", "notes.md"]) {
  test(`every citation click scrolls the ${fileName} preview to its highlighted chunk`, async ({ page }) => {
    await mockChatPage(page, fileName)
    await page.goto(`/knowledge-bases/${KB_ID}/chat?chatid=${CONVERSATION_ID}`)

    const sheet = page.getByRole("dialog", { name: fileName })
    const openAndExpect = async (citationIndex: number, idx: number) => {
      await page.getByTestId("citation").nth(citationIndex).click()
      const highlight = sheet.locator("mark")
      await expect(highlight).toHaveCount(1)
      await expect(highlight).toContainText(`Chunk number ${idx}.`)
      await expect(highlight).toBeInViewport()
      await page.keyboard.press("Escape")
      await expect(sheet).toHaveCount(0)
    }

    await openAndExpect(0, 30)
    await openAndExpect(0, 30) // same citation again
    await openAndExpect(1, 50) // another chunk of the same, already loaded file
  })
}
