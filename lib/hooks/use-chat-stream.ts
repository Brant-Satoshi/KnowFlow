"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport, type UIMessage } from "ai"
import { trailingSegmentStart } from "@/components/markdown/stream-fade"
import { httpClient } from "@/lib/http/client"
import { isChatErrorCode, type ChatErrorCode } from "@/lib/llm/errors"
import type { RefusalReason, RetrievalFilter, RetrievedChunk, StoredMessage } from "@/lib/types"

interface UseChatStreamParams {
  knowledgeBaseId?: string
  conversationId?: string
  /** OpenRouter model id (from catalog). When omitted, server uses its own default. */
  selectedModel?: string
  /** Retrieval filter sent with each request when any dimension is active. */
  retrievalFilter?: RetrievalFilter
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollToBottom: () => void
  onConversationTitleUpdated?: (conversationId: string, title: string) => void
}

export type ProgressStage =
  | "understanding"
  | "searching"
  | "searched"
  | "reranking"
  | "reranked"
  | "generating"
  | "done"
  | "error"
  | "stopped"

export type ActiveProgressStage =
  | "understanding"
  | "searching"
  | "reranking"
  | "generating"

export interface ProgressStep {
  stage: ProgressStage
  at: number
  meta?: { count?: number; skipped?: boolean }
}

export interface AssistantProgress {
  startedAt: number
  completedAt?: number
  steps: ProgressStep[]
  currentStage: ProgressStage
  failedStage?: ActiveProgressStage
  rerankSkipped?: boolean
  /** Raw server/network text. Kept for debugging; the UI prefers `errorCode`. */
  errorMessage?: string
  /** What the UI actually renders, via t.errors[code]. */
  errorCode?: ChatErrorCode
}

/** The UI Message Stream contract of /api/chat/stream (ADR-014). */
type ChatMetadata = {
  requestId?: string
  conversationId?: string
  model?: string | null
  refusal?: RefusalReason
}

type ChatDataParts = {
  progress: {
    messageId: string
    stage: string
    recalledCount?: number
    finalCount?: number
    rerankSkipped?: boolean
  }
  citations: RetrievedChunk[]
  title: { conversationId: string; title: string }
}

type ChatUIMessage = UIMessage<ChatMetadata, ChatDataParts>

const NO_CHUNKS: RetrievedChunk[] = []

function isProgressStage(stage: string): stage is ProgressStage {
  return (
    stage === "understanding" ||
    stage === "searching" ||
    stage === "searched" ||
    stage === "reranking" ||
    stage === "reranked" ||
    stage === "generating" ||
    stage === "done" ||
    stage === "error" ||
    stage === "stopped"
  )
}

function getLastActiveStage(progress: AssistantProgress): ActiveProgressStage {
  for (let i = progress.steps.length - 1; i >= 0; i--) {
    const stage = progress.steps[i].stage
    if (stage === "searched") return "searching"
    if (stage === "reranked") return "reranking"
    if (
      stage === "understanding" ||
      stage === "searching" ||
      stage === "reranking" ||
      stage === "generating"
    ) {
      return stage
    }
  }
  return "understanding"
}

function getMessageText(message: UIMessage): string {
  return message.parts
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("")
}

function getRetrievedChunks(message: ChatUIMessage): RetrievedChunk[] {
  for (const part of message.parts) {
    if (part.type === "data-citations") return part.data
  }
  return NO_CHUNKS
}

function isNearBottom(element: HTMLElement) {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 100
}

function stripCode(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]+`/g, "")
}

// Keep this regex in sync with CITATION_PATTERN in components/chat/inline-citation.tsx.
function parseUsedIndices(text: string): Set<number> {
  const prose = stripCode(text)
  const indices = new Set<number>()
  for (const m of prose.matchAll(/(?<!\w)\[(\d+)\]/g)) {
    indices.add(parseInt(m[1], 10))
  }
  return indices
}

/** Rebuild stored rows into the same shape the stream produces: text + `data-citations`. */
function hydrateFromStored(stored: StoredMessage[]): ChatUIMessage[] {
  return stored.map((m) => {
    const parts: ChatUIMessage["parts"] = [{ type: "text", text: m.content }]
    if (m.role === "assistant" && m.retrievedChunks && m.retrievedChunks.length > 0) {
      parts.push({ type: "data-citations", data: m.retrievedChunks })
    }
    return { id: m.id, role: m.role, parts }
  })
}

interface DerivedSources {
  retrievedChunks: RetrievedChunk[]
  citations: RetrievedChunk[]
}

export function useChatStream({
  knowledgeBaseId,
  conversationId,
  selectedModel,
  retrievalFilter,
  scrollRef,
  scrollToBottom,
  onConversationTitleUpdated,
}: UseChatStreamParams) {
  const [isHydrating, setIsHydrating] = useState(false)
  const [progressMap, setProgressMap] = useState<Map<string, AssistantProgress>>(new Map())

  // The transport and callbacks are created once by useChat; they read the
  // latest props through refs.
  const requestContextRef = useRef({ knowledgeBaseId, conversationId, selectedModel, retrievalFilter })
  requestContextRef.current = { knowledgeBaseId, conversationId, selectedModel, retrievalFilter }
  const onTitleRef = useRef(onConversationTitleUpdated)
  onTitleRef.current = onConversationTitleUpdated
  // When the current request was sent; the client-seeded "understanding" step
  // covers everything before the first server progress part.
  const submittedAtRef = useRef(Date.now())
  const lastErrorRef = useRef<Error | null>(null)
  const hydrationGenRef = useRef(0)
  const skipNextHydrationRef = useRef(false)

  // A turn's first progress update seeds the client-side "understanding" step.
  const updateProgress = useCallback(
    (assistantId: string, mutator: (prev: AssistantProgress) => AssistantProgress) => {
      setProgressMap((prev) => {
        const startedAt = submittedAtRef.current
        const current = prev.get(assistantId) ?? {
          startedAt,
          steps: [{ stage: "understanding", at: startedAt }],
          currentStage: "understanding",
        }
        const next = new Map(prev)
        next.set(assistantId, mutator(current))
        return next
      })
    },
    []
  )

  const transport = useMemo(
    () =>
      new DefaultChatTransport<ChatUIMessage>({
        api: "/api/chat/stream",
        // The server reads history from the DB: send only the turn being asked.
        prepareSendMessagesRequest: ({ messages, trigger, body }) => {
          const ctx = requestContextRef.current
          const last = messages[messages.length - 1]
          const filter = ctx.retrievalFilter
          const hasFilter =
            !!filter && !!(filter.fileIds?.length || filter.fileTypes?.length || filter.titleQuery)
          return {
            body: {
              conversationId:
                (body as { conversationId?: string } | undefined)?.conversationId ?? ctx.conversationId,
              message: last ? getMessageText(last) : "",
              userMessageId: last?.id,
              trigger,
              ...(ctx.knowledgeBaseId ? { knowledgeBaseId: ctx.knowledgeBaseId } : {}),
              ...(ctx.selectedModel ? { model: ctx.selectedModel } : {}),
              ...(hasFilter ? { filter } : {}),
            },
          }
        },
      }),
    []
  )

  const {
    messages: chatMessages,
    setMessages,
    sendMessage: sendChatMessage,
    regenerate,
    stop,
    status,
  } = useChat<ChatUIMessage>({
    transport,
    // User message ids are UUIDs so the server can store (and later regenerate) them.
    generateId: () => crypto.randomUUID(),
    experimental_throttle: 50,
    onData: (part) => {
      if (part.type === "data-progress") {
        const { messageId, stage } = part.data
        if (!isProgressStage(stage)) return
        const meta: ProgressStep["meta"] = {}
        if (typeof part.data.recalledCount === "number") meta.count = part.data.recalledCount
        if (typeof part.data.finalCount === "number") meta.count = part.data.finalCount
        if (part.data.rerankSkipped === true) meta.skipped = true
        const step: ProgressStep = {
          stage,
          at: Date.now(),
          meta: Object.keys(meta).length > 0 ? meta : undefined,
        }
        updateProgress(messageId, (prev) => ({
          ...prev,
          steps: [...prev.steps, step],
          currentStage: stage,
          rerankSkipped: stage === "reranked" && meta.skipped === true ? true : prev.rerankSkipped,
        }))
        return
      }
      if (part.type === "data-title") {
        onTitleRef.current?.(part.data.conversationId, part.data.title)
      }
    },
    onError: (error) => {
      lastErrorRef.current = error
    },
    onFinish: ({ message, isAbort, isError }) => {
      const at = Date.now()
      if (isAbort) {
        updateProgress(message.id, (prev) => ({
          ...prev,
          completedAt: at,
          currentStage: "stopped",
          failedStage: getLastActiveStage(prev),
        }))
        return
      }
      if (isError) {
        const error = lastErrorRef.current
        lastErrorRef.current = null
        // Stream errors carry only a ChatErrorCode as their text (ADR-014).
        const errorCode = error && isChatErrorCode(error.message) ? error.message : undefined
        updateProgress(message.id, (prev) => ({
          ...prev,
          completedAt: at,
          currentStage: "error",
          failedStage: getLastActiveStage(prev),
          errorMessage: error?.message,
          errorCode,
        }))
        // Failed before the server's `start` (e.g. an HTTP error): there is no
        // assistant message yet, so add one to carry the error and a retry.
        setMessages((prev) =>
          prev.some((m) => m.id === message.id)
            ? prev
            : [...prev, { id: message.id, role: "assistant", parts: [] }]
        )
        return
      }
      updateProgress(message.id, (prev) => ({
        ...prev,
        completedAt: at,
        currentStage: "done",
      }))
    },
  })

  const isLoading = status === "submitted" || status === "streaming"
  const isStreaming = isLoading

  // Hold the trailing partial word of the streaming answer back so committed
  // text always ends on a word boundary: the stream-fade animation plays on
  // mount only, so a word must arrive complete to fade in. Other messages keep
  // their identity so memoized cards don't re-render.
  const messages = useMemo(() => {
    if (status !== "streaming") return chatMessages
    const last = chatMessages[chatMessages.length - 1]
    if (!last || last.role !== "assistant") return chatMessages
    const text = getMessageText(last)
    const boundary = trailingSegmentStart(text)
    if (boundary === text.length) return chatMessages
    const held: ChatUIMessage = {
      ...last,
      parts: last.parts.map((part) =>
        part.type === "text" ? { ...part, text: text.slice(0, boundary) } : part
      ),
    }
    return [...chatMessages.slice(0, -1), held]
  }, [chatMessages, status])

  // Sources per message, cached by message object so unchanged messages hand
  // memoized cards the same array identities.
  const sourcesCacheRef = useRef(new WeakMap<ChatUIMessage, DerivedSources>())
  const { citationsMap, retrievedChunksMap } = useMemo(() => {
    const citations = new Map<string, RetrievedChunk[]>()
    const retrieved = new Map<string, RetrievedChunk[]>()
    for (const message of chatMessages) {
      if (message.role !== "assistant") continue
      let derived = sourcesCacheRef.current.get(message)
      if (!derived) {
        const chunks = getRetrievedChunks(message)
        const used = parseUsedIndices(getMessageText(message))
        const cited = chunks.filter((c) => used.has(c.index))
        derived = { retrievedChunks: chunks, citations: cited.length > 0 ? cited : NO_CHUNKS }
        sourcesCacheRef.current.set(message, derived)
      }
      if (derived.retrievedChunks.length > 0) retrieved.set(message.id, derived.retrievedChunks)
      if (derived.citations.length > 0) citations.set(message.id, derived.citations)
    }
    return { citationsMap: citations, retrievedChunksMap: retrieved }
  }, [chatMessages])

  // Follow the streaming answer while the reader is near the bottom.
  useEffect(() => {
    if (status !== "streaming") return
    const element = scrollRef.current
    if (!element || isNearBottom(element)) {
      requestAnimationFrame(() => scrollToBottom())
    }
  }, [messages, status, scrollRef, scrollToBottom])

  // Hydrate from server when conversation changes.
  useEffect(() => {
    // When ensureConversation() flips a freshly-created id into state right
    // before firing sendMessage(), the request is already in flight. Bail out
    // before stopping it, or the answer is cut off mid-stream (marked stopped).
    if (conversationId && skipNextHydrationRef.current) {
      skipNextHydrationRef.current = false
      return
    }

    void stop()

    if (!conversationId) {
      setMessages([])
      setProgressMap(new Map())
      setIsHydrating(false)
      return
    }

    const generation = ++hydrationGenRef.current
    setIsHydrating(true)

    const controller = new AbortController()
    const load = async () => {
      try {
        const data = await httpClient.get<{ conversation?: { messages?: StoredMessage[] } }>(
          `/api/conversations/${conversationId}`,
          { signal: controller.signal }
        )
        if (generation !== hydrationGenRef.current) return
        setMessages(hydrateFromStored(data?.conversation?.messages ?? []))
        setProgressMap(new Map())
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return
        if (generation !== hydrationGenRef.current) return
        setMessages([])
        setProgressMap(new Map())
      } finally {
        if (generation === hydrationGenRef.current) {
          setIsHydrating(false)
        }
      }
    }
    void load()

    return () => {
      controller.abort()
    }
  }, [conversationId, setMessages, stop])

  const handleStop = useCallback(() => {
    if (!isLoading) return
    void stop()
  }, [isLoading, stop])

  const skipNextHydration = useCallback(() => {
    skipNextHydrationRef.current = true
  }, [])

  const sendMessage = useCallback(
    async (text: string, overrideConversationId?: string) => {
      const trimmedText = text.trim()
      const effectiveConvId = overrideConversationId ?? conversationId
      if (!trimmedText || isLoading || !effectiveConvId) return

      submittedAtRef.current = Date.now()
      lastErrorRef.current = null
      requestAnimationFrame(() => {
        scrollToBottom()
      })
      await sendChatMessage({ text: trimmedText }, { body: { conversationId: effectiveConvId } })
    },
    [conversationId, isLoading, scrollToBottom, sendChatMessage]
  )

  // Regenerate from a specific assistant turn. useChat drops that turn and
  // everything after it locally; the server keeps the user message it answers,
  // deletes the rest, and streams a fresh answer — all in one request.
  const regenerateFrom = useCallback(
    async (assistantId: string) => {
      if (isLoading || !conversationId) return
      submittedAtRef.current = Date.now()
      lastErrorRef.current = null
      await regenerate({ messageId: assistantId, body: { conversationId } })
    },
    [conversationId, isLoading, regenerate]
  )

  return {
    messages,
    isLoading,
    isStreaming,
    isHydrating,
    citationsMap,
    retrievedChunksMap,
    progressMap,
    handleStop,
    sendMessage,
    regenerateFrom,
    skipNextHydration,
  }
}
