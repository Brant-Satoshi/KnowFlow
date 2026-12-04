/**
 * E2E (UI): 断线重连 / 显式停止 —— ADR-015, issue #77（真实依赖）
 *
 * 依赖同 chat-resume-api.spec.ts。断网、刷新、切换对话的时机都等到第一段回答
 * 文字出现之后再触发，不用固定等待。
 *
 * 「没有重复」的断言：页面上只有一条助手消息，且渲染出的文字长度和库里存的回答
 * 相当。重放若被合并进半截消息，文字会接近翻倍。
 *
 * 断网：context.setOffline(true) 只让新请求失败，不会切断已经建立的流式连接
 * （实测流照常跑完）。所以页面经由一个本地转发代理访问 dev server，「断网」=
 * 销毁代理上的全部 socket + setOffline 让重连请求失败。cookie 不区分端口，登录态照用。
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test"
import { readFileSync } from "node:fs"
import http from "node:http"
import net, { type AddressInfo, type Socket } from "node:net"
import path from "node:path"

const APP_PORT = 3000

const TXT_FIXTURE = path.join(__dirname, "fixtures/sample.txt")

const REQUIRED_ENV = [
  "OPENROUTER_API_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
] as const
const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key])

// The picker's default (openrouter/free) can take over a minute to its first
// token; a fixed model keeps the stream timing these tests depend on.
const CHAT_MODEL = "deepseek/deepseek-chat-v3.1"

const LONG_QUESTION =
  "Describe every fact in the Olympus Initiative brief in detail: its stations, funding, timeline and findings. Write at least 300 words."

type StoredMessage = { id: string; role: string; content: string }

async function listMessages(request: APIRequestContext, conversationId: string): Promise<StoredMessage[]> {
  const res = await request.get(`/api/conversations/${conversationId}`)
  expect(res.ok()).toBeTruthy()
  return (await res.json()).data.conversation.messages as StoredMessage[]
}

/** Poll until the conversation's answer is stored (the run ended on the server). */
async function waitForStoredAnswer(request: APIRequestContext, conversationId: string): Promise<StoredMessage> {
  let answer: StoredMessage | undefined
  await expect
    .poll(
      async () => {
        answer = (await listMessages(request, conversationId)).find((m) => m.role === "assistant")
        return Boolean(answer)
      },
      { timeout: 120_000, intervals: [500] },
    )
    .toBe(true)
  return answer!
}

/**
 * A pass-through proxy to the dev server whose open HTTP connections can be cut.
 * WebSocket upgrades (Next's HMR, which the dev page needs to boot) are
 * forwarded too, but survive a cut: dropping HMR would make Next reload the page.
 */
async function startCuttableProxy() {
  const sockets = new Set<Socket>()
  const upgraded = new Set<Socket>()
  const server = http.createServer((req, res) => {
    const upstream = http.request(
      { host: "localhost", port: APP_PORT, path: req.url, method: req.method, headers: req.headers },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(res)
      },
    )
    upstream.on("error", () => res.destroy())
    req.pipe(upstream)
  })
  server.on("upgrade", (req, socket: Socket, head) => {
    sockets.delete(socket)
    upgraded.add(socket)
    const upstream = net.connect(APP_PORT, "localhost", () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`]
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`)
      upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    })
    upstream.on("error", () => socket.destroy())
    socket.on("error", () => upstream.destroy())
    socket.on("close", () => upgraded.delete(socket))
  })
  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve))
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    /** Drop every open connection, as a lost network would. */
    cut() {
      for (const socket of sockets) socket.destroy()
    },
    close() {
      for (const socket of [...sockets, ...upgraded]) socket.destroy()
      return new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

const assistantMessages = (page: Page) => page.locator('[data-testid="assistant-message"]')
const stopButton = (page: Page) => page.getByRole("button", { name: "Stop", exact: true })

/**
 * Ask in a new conversation; resolves once the answer has started streaming.
 * The conversation is created up front and opened by URL: without `chatid` the
 * page opens the most recent conversation of the knowledge base.
 */
async function askAndWaitForText(
  page: Page,
  request: APIRequestContext,
  kbId: string,
  origin = "",
): Promise<string> {
  const res = await request.post("/api/conversations", { data: { knowledgeBaseId: kbId } })
  expect(res.ok()).toBeTruthy()
  const conversationId = (await res.json()).data.conversation.id as string
  const setModel = await request.put(`/api/conversations/${conversationId}`, { data: { model: CHAT_MODEL } })
  expect(setModel.ok()).toBeTruthy()

  await page.goto(`${origin}/knowledge-bases/${kbId}/chat?chatid=${conversationId}`)
  await page.getByRole("textbox").fill(LONG_QUESTION)
  const sendBtn = page.getByRole("button", { name: "Send", exact: true })
  await expect(sendBtn).toBeEnabled({ timeout: 120_000 })
  await sendBtn.click()
  await expect(assistantMessages(page).last()).toContainText(/\w{3,}/, { timeout: 90_000 })
  return conversationId
}

/** The stream ended in the UI, and what it shows is the stored answer exactly once. */
async function expectShowsStoredAnswerOnce(page: Page, request: APIRequestContext, conversationId: string) {
  const stored = await waitForStoredAnswer(request, conversationId)
  await expect(stopButton(page)).toBeHidden({ timeout: 120_000 })
  await expect(assistantMessages(page)).toHaveCount(1)
  // Rendered markdown drops some syntax, so compare lengths loosely: a duplicated
  // replay would be close to twice as long. Polled: after a reconnect that finds
  // the run finished, the page reloads the stored answer asynchronously.
  await expect
    .poll(async () => (await assistantMessages(page).innerText()).length, { timeout: 30_000 })
    .toBeGreaterThan(stored.content.length * 0.6)
  const shown = await assistantMessages(page).innerText()
  expect(shown.length).toBeLessThan(stored.content.length * 1.3)
}

test.describe("Chat UI — reconnect and stop (real services)", () => {
  test.skip(missingEnv.length > 0, `Missing required env: ${missingEnv.join(", ")}`)
  test.setTimeout(300_000)

  let kbId: string

  test.beforeAll(async ({ request }) => {
    const res = await request.post("/api/knowledge-bases", {
      data: { name: `E2E Resume UI ${Date.now()}`, description: "" },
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
    const parse = await request.post(`/api/files/${fileId}/parse`, { timeout: 120_000 })
    expect(parse.ok()).toBeTruthy()
  })

  test.afterAll(async ({ request }) => {
    if (kbId) await request.delete(`/api/knowledge-bases/${kbId}`)
  })

  test("a dropped connection mid-answer shows reconnecting, then the answer keeps streaming without repeats", async ({
    page,
    context,
    request,
  }) => {
    const proxy = await startCuttableProxy()
    try {
      const conversationId = await askAndWaitForText(page, request, kbId, proxy.origin)

      await context.setOffline(true)
      proxy.cut()
      await expect(page.getByTestId("chat-reconnecting")).toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(3_000)
      await context.setOffline(false)

      await expect(page.getByTestId("chat-reconnecting")).toBeHidden({ timeout: 30_000 })
      await expectShowsStoredAnswerOnce(page, request, conversationId)
      await expect(page.getByTestId("chat-error")).toHaveCount(0)
    } finally {
      await proxy.close()
    }
  })

  test("reloading mid-answer picks the same run back up", async ({ page, request }) => {
    const conversationId = await askAndWaitForText(page, request, kbId)

    await page.reload()

    await expectShowsStoredAnswerOnce(page, request, conversationId)
  })

  test("switching to another conversation and back does not stop the run", async ({ page, request }) => {
    const deletes: string[] = []
    page.on("request", (r) => {
      if (r.method() === "DELETE" && r.url().includes("/api/chat/stream/")) deletes.push(r.url())
    })
    const conversationId = await askAndWaitForText(page, request, kbId)

    await page.getByRole("button", { name: "New chat" }).click()
    await expect(page).not.toHaveURL(/chatid=/)
    await page.locator(`[data-conversation-id="${conversationId}"]`).click()

    await expectShowsStoredAnswerOnce(page, request, conversationId)
    expect(deletes).toEqual([])
  })

  test("Stop sends the stop request; after a reload the partial answer is what was kept", async ({
    page,
    request,
  }) => {
    const conversationId = await askAndWaitForText(page, request, kbId)

    const stopRequest = page.waitForRequest(
      (r) => r.method() === "DELETE" && r.url().includes(`/api/chat/stream/${conversationId}?runId=`),
    )
    await stopButton(page).click()
    await stopRequest

    const stored = await waitForStoredAnswer(request, conversationId)
    await page.reload()
    await expect(assistantMessages(page)).toHaveCount(1)
    const shown = await assistantMessages(page).innerText()
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.length).toBeLessThan(stored.content.length * 1.3)
    await expect(stopButton(page)).toBeHidden()
  })

  test("when every retry fails, the shown text stays and a manual reconnect recovers", async ({
    page,
    request,
  }) => {
    const proxy = await startCuttableProxy()
    try {
      const conversationId = await askAndWaitForText(page, request, kbId, proxy.origin)

      // Every reconnect fails until we let them through.
      let blockReconnects = true
      await page.route(`**/api/chat/stream/${conversationId}`, (route) =>
        blockReconnects && route.request().method() === "GET"
          ? route.abort("internetdisconnected")
          : route.continue(),
      )
      proxy.cut()
      await expect(page.getByTestId("chat-reconnecting")).toBeVisible({ timeout: 15_000 })

      // 1 + 2 + 4 + 8 + 16 s of backoff, ±20%.
      await expect(page.getByTestId("chat-disconnected")).toBeVisible({ timeout: 60_000 })
      await expect(assistantMessages(page).last()).toContainText(/\w{3,}/)
      // Manual reconnect is the way out, not regenerate (the run may still be going).
      for (const regenerate of await page.getByRole("button", { name: "Regenerate" }).all()) {
        await expect(regenerate).toBeDisabled()
      }

      blockReconnects = false
      await page.getByRole("button", { name: "Reconnect" }).click()

      await expect(page.getByTestId("chat-disconnected")).toBeHidden({ timeout: 30_000 })
      await expectShowsStoredAnswerOnce(page, request, conversationId)
    } finally {
      await proxy.close()
    }
  })
})
