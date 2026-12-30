import type { UIMessage } from "ai"
import { componentCitationIndices } from "@/lib/chat/answer-components"
import { citedIndices } from "@/lib/chat/citations"
import type { ProgressData } from "@/lib/chat/progress"
import type { RefusalReason, RetrievedChunk, StoredMessage } from "@/lib/types"

/** The UI Message Stream contract of /api/chat/stream (ADR-014), as the client reads it. */
type ChatMetadata = {
  requestId?: string
  conversationId?: string
  model?: string | null
  refusal?: RefusalReason
}

type ChatDataParts = {
  progress: ProgressData
  citations: RetrievedChunk[]
  title: { conversationId: string; title: string }
}

export type ChatUIMessage = UIMessage<ChatMetadata, ChatDataParts>

export interface MessageSources {
  retrievedChunks: RetrievedChunk[]
  /** The retrieved chunks the reader can see used. */
  citations: RetrievedChunk[]
}

const NO_CHUNKS: RetrievedChunk[] = []

export function getMessageText(message: UIMessage): string {
  return message.parts
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("")
}

/**
 * Rebuild stored rows into the shape the stream produces. An answer stored with
 * its UI parts (ADR-017) comes back exactly as streamed, components included;
 * an older row is rebuilt as text + `data-citations`.
 */
export function hydrateFromStored(stored: StoredMessage[]): ChatUIMessage[] {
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

/** Used sources are the prose's [n] plus the citations shown inside Answer Components (ADR-017). */
export function getMessageSources(message: ChatUIMessage): MessageSources {
  const retrievedChunks = getRetrievedChunks(message)
  const used = citedIndices(getMessageText(message))
  for (const n of componentCitationIndices(message)) used.add(n)
  const cited = retrievedChunks.filter((c) => used.has(c.index))
  return { retrievedChunks, citations: cited.length > 0 ? cited : NO_CHUNKS }
}

/**
 * During an in-page reconnect, keep the removed partial answer (`snapshot`) on
 * screen until the replay, which reuses its message id, has caught up with it.
 */
export function withResumeSnapshot(messages: ChatUIMessage[], snapshot: ChatUIMessage | null): ChatUIMessage[] {
  if (!snapshot) return messages
  const last = messages[messages.length - 1]
  if (last?.role !== "assistant") return [...messages, snapshot]
  if (last.id === snapshot.id && !hasCaughtUp(messages, snapshot)) {
    return [...messages.slice(0, -1), snapshot]
  }
  return messages
}

/** Whether the replayed answer is now at least as long as the snapshot it replaces. */
export function hasCaughtUp(messages: ChatUIMessage[], snapshot: ChatUIMessage): boolean {
  const last = messages[messages.length - 1]
  return (
    last?.role === "assistant" &&
    last.id === snapshot.id &&
    getMessageText(last).length >= getMessageText(snapshot).length
  )
}

function getRetrievedChunks(message: ChatUIMessage): RetrievedChunk[] {
  for (const part of message.parts) {
    if (part.type === "data-citations") return part.data
  }
  return NO_CHUNKS
}
