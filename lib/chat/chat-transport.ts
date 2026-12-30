import { DefaultChatTransport } from "ai"
import type { RunResponse } from "@/lib/chat/finish-outcome"
import { getMessageText, type ChatUIMessage } from "@/lib/chat/ui-messages"
import { RUN_ID_HEADER } from "@/lib/llm/ui-stream-response"
import type { RetrievalFilter } from "@/lib/types"

export interface ChatRequestContext {
  knowledgeBaseId?: string
  conversationId?: string
  selectedModel?: string
  retrievalFilter?: RetrievalFilter
}

export interface ChatResponseInfo {
  response: RunResponse
  /** Only meaningful when a run answered (`started`). */
  runId: string | null
  isReconnect: boolean
  /** Drop this response without reading it. */
  abort: () => void
}

interface ChatTransportOptions {
  /** Read for every request: the transport outlives the props it was created with. */
  getContext: () => ChatRequestContext
  /** Before the request goes out. Aborting the controller also cancels a reconnect GET, which useChat's stop() can't. */
  onRequest: (controller: AbortController) => void
  /** When the headers arrive, before the first chunk. Not called if the request itself fails. */
  onResponse: (info: ChatResponseInfo) => void
}

/** The requests useChat makes to /api/chat/stream: POST to ask, GET to reconnect (ADR-015). */
export function createChatTransport({ getContext, onRequest, onResponse }: ChatTransportOptions) {
  return new DefaultChatTransport<ChatUIMessage>({
    api: "/api/chat/stream",
    fetch: async (input, init) => {
      const controller = new AbortController()
      const outer = init?.signal
      if (outer) {
        if (outer.aborted) controller.abort(outer.reason)
        else outer.addEventListener("abort", () => controller.abort(outer.reason), { once: true })
      }
      onRequest(controller)

      const res = await fetch(input, { ...init, signal: controller.signal })

      onResponse({
        response: toRunResponse(res),
        runId: res.headers.get(RUN_ID_HEADER),
        isReconnect: (init?.method ?? "GET").toUpperCase() === "GET",
        abort: () => controller.abort(),
      })
      return res
    },
    // The server reads history from the DB: send only the turn being asked.
    prepareSendMessagesRequest: ({ messages, trigger, body }) => {
      const ctx = getContext()
      const last = messages[messages.length - 1]
      const filter = ctx.retrievalFilter
      const hasFilter =
        !!filter && !!(filter.fileIds?.length || filter.fileTypes?.length || filter.titleQuery)
      return {
        body: {
          conversationId: getConversationId(body) ?? ctx.conversationId,
          message: last ? getMessageText(last) : "",
          userMessageId: last?.id,
          trigger,
          ...(ctx.knowledgeBaseId ? { knowledgeBaseId: ctx.knowledgeBaseId } : {}),
          ...(ctx.selectedModel ? { model: ctx.selectedModel } : {}),
          ...(hasFilter ? { filter } : {}),
        },
      }
    },
    prepareReconnectToStreamRequest: ({ body }) => ({
      api: `/api/chat/stream/${getConversationId(body) ?? getContext().conversationId}`,
    }),
  })
}

function toRunResponse(res: Response): RunResponse {
  if (res.status === 204) return "no_active_run"
  if (res.status === 409) return "conflict"
  return res.ok ? "started" : "pending"
}

/** A new chat's id reaches the request body before it reaches the hook's props. */
function getConversationId(body: object | undefined): string | undefined {
  return (body as { conversationId?: string } | undefined)?.conversationId
}
