import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { createChatTransport, type ChatRequestContext, type ChatResponseInfo } from "./chat-transport"
import type { ChatUIMessage } from "./ui-messages"

const QUESTION: ChatUIMessage = { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }

function setup(t: TestContext, res: () => Response, context: ChatRequestContext = { conversationId: "c1" }) {
  const requests: { url: string; init: RequestInit }[] = []
  const events: string[] = []
  const infos: ChatResponseInfo[] = []
  const controllers: AbortController[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    events.push("fetch")
    requests.push({ url, init })
    return res()
  })
  const transport = createChatTransport({
    getContext: () => context,
    onRequest: (controller) => {
      events.push("request")
      controllers.push(controller)
    },
    onResponse: (info) => {
      events.push("response")
      infos.push(info)
    },
  })
  const send = (body?: object, abortSignal?: AbortSignal) =>
    transport.sendMessages({
      chatId: "chat",
      trigger: "submit-message",
      messageId: undefined,
      messages: [{ ...QUESTION, id: "old" }, QUESTION],
      abortSignal,
      body,
    })
  return { transport, send, requests, events, infos, controllers }
}

const stream = () => new Response("", { status: 200, headers: { "x-run-id": "r1" } })

test("a question sends only the last turn, with the active settings", async (t) => {
  const { send, requests, events, infos } = setup(t, stream, {
    conversationId: "c1",
    knowledgeBaseId: "kb1",
    selectedModel: "m1",
    retrievalFilter: { fileIds: ["f1"] },
  })
  await send()
  assert.deepEqual(events, ["request", "fetch", "response"])
  assert.deepEqual(JSON.parse(requests[0].init.body as string), {
    conversationId: "c1",
    message: "hi",
    userMessageId: "u1",
    trigger: "submit-message",
    knowledgeBaseId: "kb1",
    model: "m1",
    filter: { fileIds: ["f1"] },
  })
  assert.equal(infos[0].response, "started")
  assert.equal(infos[0].runId, "r1")
  assert.equal(infos[0].isReconnect, false)
})

test("the conversation id in the request wins, and an empty filter is not sent", async (t) => {
  const { send, requests } = setup(t, stream, { conversationId: "old", retrievalFilter: { fileIds: [] } })
  await send({ conversationId: "new" })
  const body = JSON.parse(requests[0].init.body as string)
  assert.equal(body.conversationId, "new")
  assert.equal("filter" in body, false)
})

test("a reconnect asks for the conversation's run; 204 means there is none", async (t) => {
  const { transport, requests, infos } = setup(t, () => new Response(null, { status: 204 }))
  assert.equal(await transport.reconnectToStream({ chatId: "chat", body: { conversationId: "c2" } }), null)
  assert.equal(requests[0].url, "/api/chat/stream/c2")
  assert.equal(infos[0].response, "no_active_run")
  assert.equal(infos[0].isReconnect, true)
})

test("a 409 is a conflict; any other failure leaves the run unknown", async (t) => {
  let status = 409
  const { send, infos } = setup(t, () => new Response("{}", { status }))
  await assert.rejects(send())
  status = 500
  await assert.rejects(send())
  assert.deepEqual(infos.map((i) => i.response), ["conflict", "pending"])
})

test("both useChat's signal and the hook's controller abort the request", async (t) => {
  const { send, requests, controllers } = setup(t, stream)
  const outer = new AbortController()
  await send(undefined, outer.signal)
  outer.abort()
  assert.equal(requests[0].init.signal?.aborted, true)

  await send()
  assert.equal(requests[1].init.signal?.aborted, false)
  controllers[1].abort()
  assert.equal(requests[1].init.signal?.aborted, true)
})
