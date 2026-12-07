"use client"

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport, type UIMessage } from "ai"
import { trailingSegmentStart } from "@/components/markdown/stream-fade"
import { httpClient } from "@/lib/http/client"
import { isChatErrorCode, type ChatErrorCode } from "@/lib/llm/errors"
import {
  INITIAL_CONNECTION,
  isNetworkError,
  reduceConnection,
  type ConnectionEvent,
  type ConnectionState,
} from "@/lib/llm/reconnect-policy"
import { RUN_ID_HEADER } from "@/lib/llm/ui-stream-response"
import { componentCitationIndices } from "@/lib/chat/answer-components"
import type { RefusalReason, RetrievalFilter, RetrievedChunk, StoredMessage } from "@/lib/types"

interface UseChatStreamParams {
  knowledgeBaseId?: string
  conversationId?: string
  /** OpenRouter model id (from catalog). When omitted, server uses its own default. */
  selectedModel?: string
  /** Retrieval filter sent with each request when any dimension is active. */
  retrievalFilter?: RetrievalFilter
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollToBottom: (behavior?: ScrollBehavior) => void
  onConversationTitleUpdated?: (conversationId: string, title: string) => void
}

export type SendResult = "sent" | "active_run_exists"

export type { ConnectionState }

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

/**
 * Rebuild stored rows into the shape the stream produces. An answer stored with
 * its UI parts (ADR-017) comes back exactly as streamed, components included;
 * an older row is rebuilt as text + `data-citations`.
 */
function hydrateFromStored(stored: StoredMessage[]): ChatUIMessage[] {
  return stored.map((m) => {
    if (m.uiParts && m.uiParts.length > 0) {
      return { id: m.id, role: m.role, parts: m.uiParts as ChatUIMessage["parts"] }
    }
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

  // Disconnect, reconnect, stop and regenerate are four separate paths (ADR-015).
  // The connection state is ours, separate from useChat's `status`: the run can
  // keep going on the server while this client is disconnected.
  const [connection, dispatchConnection] = useReducer(
    (state: ConnectionState, event: ConnectionEvent) => reduceConnection(state, event),
    INITIAL_CONNECTION
  )
  const connectionRef = useRef(connection)
  connectionRef.current = connection
  // The partial answer removed before an in-page reconnect replays the run from
  // its start. Shown in its place until the replay catches up, so the text
  // doesn't vanish and reappear.
  const [resumeSnapshot, setResumeSnapshot] = useState<ChatUIMessage | null>(null)
  // What the transport learned about the current request (see `fetch` below).
  const requestAbortRef = useRef<AbortController | null>(null)
  const runIdRef = useRef<string | null>(null)
  const runStartedRef = useRef(false)
  const noActiveRunRef = useRef(false)
  const conflictRef = useRef(false)
  // Survives onFinish (which clears conflictRef) so sendMessage can report it.
  const lastSendConflictedRef = useRef(false)
  const pendingStopRef = useRef(false)
  // Why the current resume was started: an in-page reconnect, or the check made
  // whenever a conversation is loaded.
  const resumeKindRef = useRef<"in-page" | "on-load">("on-load")
  // Messages whose next progress part starts a fresh timeline (a replay resends it).
  const freshProgressIdsRef = useRef(new Set<string>())

  // A turn's first progress update seeds the client-side "understanding" step.
  const updateProgress = useCallback(
    (assistantId: string, mutator: (prev: AssistantProgress) => AssistantProgress) => {
      setProgressMap((prev) => {
        const startedAt = submittedAtRef.current
        const fresh = freshProgressIdsRef.current.delete(assistantId)
        const current = (!fresh && prev.get(assistantId)) || {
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

  const requestStop = useCallback((conversationId: string, runId: string) => {
    void httpClient
      .delete(`/api/chat/stream/${conversationId}?runId=${encodeURIComponent(runId)}`)
      .catch((err) => console.error("[chat] stop request failed:", err))
  }, [])

  const transport = useMemo(
    () =>
      new DefaultChatTransport<ChatUIMessage>({
        api: "/api/chat/stream",
        // Every request goes through here so the hook can (1) abort a reconnect
        // GET, which useChat's stop() can't, (2) read the run id before the first
        // chunk, and (3) tell a 409 or a 204 apart from a failure.
        fetch: async (input, init) => {
          const controller = new AbortController()
          const outer = init?.signal
          if (outer) {
            if (outer.aborted) controller.abort(outer.reason)
            else outer.addEventListener("abort", () => controller.abort(outer.reason), { once: true })
          }
          requestAbortRef.current = controller
          runStartedRef.current = false
          noActiveRunRef.current = false
          conflictRef.current = false
          const isReconnect = (init?.method ?? "GET").toUpperCase() === "GET"

          const res = await fetch(input, { ...init, signal: controller.signal })

          if (isReconnect && (res.ok || res.status === 204)) dispatchConnection({ type: "attempt_connected" })
          if (res.status === 204) noActiveRunRef.current = true
          if (res.status === 409) conflictRef.current = true
          if (res.ok) {
            runStartedRef.current = true
            runIdRef.current = res.headers.get(RUN_ID_HEADER)
            // Stop was pressed before the run id was known: stop it now.
            const conversationId = requestContextRef.current.conversationId
            if (pendingStopRef.current && conversationId && runIdRef.current) {
              pendingStopRef.current = false
              requestStop(conversationId, runIdRef.current)
              controller.abort()
            }
          }
          return res
        },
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
        prepareReconnectToStreamRequest: ({ body }) => {
          const conversationId =
            (body as { conversationId?: string } | undefined)?.conversationId ??
            requestContextRef.current.conversationId
          return { api: `/api/chat/stream/${conversationId}` }
        },
      }),
    [requestStop]
  )

  const {
    messages: chatMessages,
    setMessages,
    sendMessage: sendChatMessage,
    regenerate,
    stop,
    resumeStream,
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
    onFinish: ({ message, isAbort, isError, finishReason }) => {
      const at = Date.now()
      if (noActiveRunRef.current) {
        // Reconnect found no active run: it ended, and its answer is stored.
        noActiveRunRef.current = false
        if (resumeKindRef.current === "in-page") reloadRef.current()
        return
      }
      if (conflictRef.current) {
        // 409: this conversation already has an active run (another tab, or one
        // we lost track of). Show the stored conversation and follow that run.
        conflictRef.current = false
        lastSendConflictedRef.current = true
        lastErrorRef.current = null
        reloadRef.current()
        return
      }
      if (!isAbort && !isError && !finishReason && runStartedRef.current) {
        // The stream closed before the server's `finish` (which always carries a
        // finishReason): the connection was cut, not the run. Browsers don't
        // always surface that as an error.
        dispatchConnection({
          type: "stream_error",
          error: new TypeError("The stream closed before the run finished"),
        })
        return
      }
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
        const current = connectionRef.current
        const attemptInFlight = current.status === "reconnecting" && current.inFlight
        if (isNetworkError(error) && (runStartedRef.current || attemptInFlight)) {
          // The connection dropped, not the run: keep what is shown and reconnect.
          dispatchConnection({ type: "stream_error", error })
          return
        }
        if (attemptInFlight) dispatchConnection({ type: "stream_error", error })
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

  const chatMessagesRef = useRef(chatMessages)
  chatMessagesRef.current = chatMessages

  const isStreaming = status === "submitted" || status === "streaming"
  // Busy while a run may still be going for this conversation, connected or not:
  // sending would only get a 409, and the Stop button must stay reachable.
  const isLoading = isStreaming || connection.status !== "connected"

  // During an in-page reconnect, keep the removed partial answer on screen until
  // the replay (same message id, from the `start` chunk) has caught up with it.
  const visibleMessages = useMemo(() => {
    if (!resumeSnapshot) return chatMessages
    const last = chatMessages[chatMessages.length - 1]
    if (last?.role !== "assistant") return [...chatMessages, resumeSnapshot]
    if (
      last.id === resumeSnapshot.id &&
      getMessageText(last).length < getMessageText(resumeSnapshot).length
    ) {
      return [...chatMessages.slice(0, -1), resumeSnapshot]
    }
    return chatMessages
  }, [chatMessages, resumeSnapshot])

  useEffect(() => {
    if (!resumeSnapshot) return
    const last = chatMessages[chatMessages.length - 1]
    if (
      last?.role === "assistant" &&
      last.id === resumeSnapshot.id &&
      getMessageText(last).length >= getMessageText(resumeSnapshot).length
    ) {
      setResumeSnapshot(null)
    }
  }, [chatMessages, resumeSnapshot])

  // Hold the trailing partial word of the streaming answer back so committed
  // text always ends on a word boundary: the stream-fade animation plays on
  // mount only, so a word must arrive complete to fade in. Other messages keep
  // their identity so memoized cards don't re-render.
  const messages = useMemo(() => {
    if (status !== "streaming") return visibleMessages
    const last = visibleMessages[visibleMessages.length - 1]
    if (!last || last.role !== "assistant") return visibleMessages
    const text = getMessageText(last)
    const boundary = trailingSegmentStart(text)
    if (boundary === text.length) return visibleMessages
    const held: ChatUIMessage = {
      ...last,
      parts: last.parts.map((part) =>
        part.type === "text" ? { ...part, text: text.slice(0, boundary) } : part
      ),
    }
    return [...visibleMessages.slice(0, -1), held]
  }, [visibleMessages, status])

  // Sources per message, cached by message object so unchanged messages hand
  // memoized cards the same array identities.
  const sourcesCacheRef = useRef(new WeakMap<ChatUIMessage, DerivedSources>())
  const { citationsMap, retrievedChunksMap } = useMemo(() => {
    const citations = new Map<string, RetrievedChunk[]>()
    const retrieved = new Map<string, RetrievedChunk[]>()
    for (const message of visibleMessages) {
      if (message.role !== "assistant") continue
      let derived = sourcesCacheRef.current.get(message)
      if (!derived) {
        const chunks = getRetrievedChunks(message)
        // Sources the reader can see used: the prose's [n] plus the citations
        // shown inside Answer Components (ADR-017).
        const used = parseUsedIndices(getMessageText(message))
        for (const n of componentCitationIndices(message)) used.add(n)
        const cited = chunks.filter((c) => used.has(c.index))
        derived = { retrievedChunks: chunks, citations: cited.length > 0 ? cited : NO_CHUNKS }
        sourcesCacheRef.current.set(message, derived)
      }
      if (derived.retrievedChunks.length > 0) retrieved.set(message.id, derived.retrievedChunks)
      if (derived.citations.length > 0) citations.set(message.id, derived.citations)
    }
    return { citationsMap: citations, retrievedChunksMap: retrieved }
  }, [visibleMessages])

  // Follow the streaming answer while the reader is near the bottom.
  useEffect(() => {
    if (status !== "streaming") return
    const element = scrollRef.current
    if (!element || isNearBottom(element)) {
      requestAnimationFrame(() => scrollToBottom("instant"))
    }
  }, [messages, status, scrollRef, scrollToBottom])

  // Disconnect (GLOSSARY): stop receiving locally. The run keeps going on the
  // server — this never calls the stop endpoint.
  const disconnectLocal = useCallback(() => {
    pendingStopRef.current = false
    requestAbortRef.current?.abort()
    void stop()
    dispatchConnection({ type: "reset" })
    setResumeSnapshot(null)
  }, [stop])

  // Reconnect (GLOSSARY): replay the active run from its start, then follow it.
  // `on-load` runs on every conversation load (the request doubles as "is a run
  // active?"); `in-page` follows a dropped connection.
  const resume = useCallback(
    (kind: "in-page" | "on-load", conversationId: string) => {
      resumeKindRef.current = kind
      submittedAtRef.current = Date.now()
      lastErrorRef.current = null
      void resumeStream({ body: { conversationId } })
    },
    [resumeStream]
  )

  const loadConversation = useCallback(
    async (conversationId: string, signal?: AbortSignal) => {
      const generation = ++hydrationGenRef.current
      setIsHydrating(true)
      try {
        const data = await httpClient.get<{ conversation?: { messages?: StoredMessage[] } }>(
          `/api/conversations/${conversationId}`,
          { signal }
        )
        if (generation !== hydrationGenRef.current) return
        const stored = data?.conversation?.messages ?? []
        setMessages(hydrateFromStored(stored))
        setProgressMap(new Map())
        setResumeSnapshot(null)
        // An active run's answer is stored only when it ends, so a run can be
        // active only if the last stored message is the user's.
        if (stored[stored.length - 1]?.role === "user") resume("on-load", conversationId)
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
    },
    [resume, setMessages]
  )

  // onFinish is bound once by useChat; it reaches the latest loader through a ref.
  const reloadRef = useRef(() => {})
  reloadRef.current = () => {
    const id = requestContextRef.current.conversationId
    if (id) void loadConversation(id)
  }

  // Hydrate from server when conversation changes.
  useEffect(() => {
    // When ensureConversation() flips a freshly-created id into state right
    // before firing sendMessage(), the request is already in flight. Bail out
    // before disconnecting it, or the answer is cut off mid-stream.
    if (conversationId && skipNextHydrationRef.current) {
      skipNextHydrationRef.current = false
      return
    }

    // Switching conversations only disconnects: the other run keeps going.
    disconnectLocal()

    if (!conversationId) {
      hydrationGenRef.current++
      setMessages([])
      setProgressMap(new Map())
      setIsHydrating(false)
      return
    }

    const controller = new AbortController()
    void loadConversation(conversationId, controller.signal)
    return () => {
      controller.abort()
    }
  }, [conversationId, disconnectLocal, loadConversation, setMessages])

  // Run the scheduled reconnect attempt. One timer at a time: every state change
  // clears the previous one, and none is armed while an attempt is in flight.
  useEffect(() => {
    if (connection.status !== "reconnecting" || connection.inFlight) return
    const timer = setTimeout(() => {
      const id = requestContextRef.current.conversationId
      if (!id) return
      dispatchConnection({ type: "attempt_started" })
      // Full replay: drop the partial answer first, or the replay would be merged
      // into it and repeat its text and citations. It stays on screen meanwhile.
      const last = chatMessagesRef.current[chatMessagesRef.current.length - 1]
      if (last?.role === "assistant") {
        setResumeSnapshot(last)
        setMessages(chatMessagesRef.current.slice(0, -1))
        freshProgressIdsRef.current.add(last.id)
      }
      resume("in-page", id)
    }, connection.delayMs)
    return () => clearTimeout(timer)
  }, [connection, resume, setMessages])

  // Unmount disconnects too: abort the in-flight request, including a reconnect
  // GET that useChat's own cleanup can't reach. The run keeps going.
  useEffect(() => () => requestAbortRef.current?.abort(), [])

  // Back online: retry now instead of waiting out the backoff.
  useEffect(() => {
    const onOnline = () => dispatchConnection({ type: "online" })
    window.addEventListener("online", onOnline)
    return () => window.removeEventListener("online", onOnline)
  }, [])

  // Stop (GLOSSARY): end the run on the server, then disconnect locally. The
  // partial answer is saved as the turn.
  const handleStop = useCallback(() => {
    if (!isLoading) return
    const id = requestContextRef.current.conversationId
    if (isStreaming && !runStartedRef.current) {
      // The run id isn't known until the response headers arrive; the transport
      // sends the stop then.
      pendingStopRef.current = true
      return
    }
    if (id && runIdRef.current) requestStop(id, runIdRef.current)
    if (!isStreaming && resumeSnapshot) {
      // Stopped while reconnecting: keep the partial answer as shown.
      const snapshot = resumeSnapshot
      setMessages((prev) => (prev.some((m) => m.id === snapshot.id) ? prev : [...prev, snapshot]))
      updateProgress(snapshot.id, (prev) => ({
        ...prev,
        completedAt: Date.now(),
        currentStage: "stopped",
        failedStage: getLastActiveStage(prev),
      }))
    }
    disconnectLocal()
  }, [disconnectLocal, isLoading, isStreaming, requestStop, resumeSnapshot, setMessages, updateProgress])

  const manualReconnect = useCallback(() => {
    dispatchConnection({ type: "manual_reconnect" })
  }, [])

  const skipNextHydration = useCallback(() => {
    skipNextHydrationRef.current = true
  }, [])

  // A new chat has no conversation until POST /api/conversations returns. Show
  // the user's message right away; sendMessage(..., pendingId) then sends that
  // same message, or dropPendingMessage removes it if creation failed.
  const showPendingMessage = useCallback(
    (text: string): string => {
      const id = crypto.randomUUID()
      setMessages((prev) => [...prev, { id, role: "user", parts: [{ type: "text", text: text.trim() }] }])
      requestAnimationFrame(() => {
        scrollToBottom("instant")
      })
      return id
    },
    [scrollToBottom, setMessages]
  )

  const dropPendingMessage = useCallback(
    (id: string) => {
      setMessages((prev) => prev.filter((m) => m.id !== id))
    },
    [setMessages]
  )

  const sendMessage = useCallback(
    async (text: string, overrideConversationId?: string, pendingId?: string): Promise<SendResult> => {
      const trimmedText = text.trim()
      const effectiveConvId = overrideConversationId ?? conversationId
      if (!trimmedText || isLoading || !effectiveConvId) {
        if (pendingId) dropPendingMessage(pendingId)
        return "sent"
      }

      submittedAtRef.current = Date.now()
      lastErrorRef.current = null
      lastSendConflictedRef.current = false
      requestAnimationFrame(() => {
        scrollToBottom("instant")
      })
      await sendChatMessage(
        // With messageId, useChat replaces the pending message instead of adding a second one.
        { text: trimmedText, ...(pendingId ? { messageId: pendingId } : {}) },
        { body: { conversationId: effectiveConvId } }
      )
      return lastSendConflictedRef.current ? "active_run_exists" : "sent"
    },
    [conversationId, dropPendingMessage, isLoading, scrollToBottom, sendChatMessage]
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
    connection,
    handleStop,
    manualReconnect,
    sendMessage,
    showPendingMessage,
    dropPendingMessage,
    regenerateFrom,
    skipNextHydration,
  }
}
