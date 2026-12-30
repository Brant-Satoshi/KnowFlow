import assert from "node:assert/strict"
import { test } from "node:test"
import type { RetrievedChunk, StoredMessage } from "@/lib/types"
import { getMessageSources, hasCaughtUp, hydrateFromStored, withResumeSnapshot, type ChatUIMessage } from "./ui-messages"

const CHUNKS: RetrievedChunk[] = [1, 2].map((index) => ({
  index,
  chunkId: `c${index}`,
  fileId: "f1",
  fileName: "a.txt",
  quote: "q",
}))

function message(id: string, role: "user" | "assistant", text: string): ChatUIMessage {
  return { id, role, parts: [{ type: "text", text }] }
}

test("an older stored answer is rebuilt as text and citations", () => {
  const stored = [
    { id: "u1", role: "user", content: "hi" },
    { id: "a1", role: "assistant", content: "yes [1]", retrievedChunks: CHUNKS },
  ] as StoredMessage[]
  assert.deepEqual(hydrateFromStored(stored), [
    message("u1", "user", "hi"),
    {
      id: "a1",
      role: "assistant",
      parts: [
        { type: "text", text: "yes [1]" },
        { type: "data-citations", data: CHUNKS },
      ],
    },
  ])
})

test("an answer stored with its UI parts comes back as they are", () => {
  const uiParts = [{ type: "text", text: "from parts" }]
  const [answer] = hydrateFromStored([{ id: "a1", role: "assistant", content: "from content", uiParts }] as StoredMessage[])
  assert.deepEqual(answer.parts, uiParts)
})

test("only the sources the prose cites count as citations", () => {
  const answer = message("a1", "assistant", "yes [2]")
  answer.parts.push({ type: "data-citations", data: CHUNKS })
  const sources = getMessageSources(answer)
  assert.deepEqual(sources.retrievedChunks, CHUNKS)
  assert.deepEqual(sources.citations, [CHUNKS[1]])
})

test("the partial answer stays on screen until the replay catches up", () => {
  const user = message("u1", "user", "hi")
  const snapshot = message("a1", "assistant", "partial")
  assert.deepEqual(withResumeSnapshot([user], snapshot), [user, snapshot])

  const behind = [user, message("a1", "assistant", "par")]
  assert.equal(hasCaughtUp(behind, snapshot), false)
  assert.deepEqual(withResumeSnapshot(behind, snapshot), [user, snapshot])

  const caughtUp = [user, message("a1", "assistant", "partial answer")]
  assert.equal(hasCaughtUp(caughtUp, snapshot), true)
  assert.equal(withResumeSnapshot(caughtUp, snapshot), caughtUp)
})

test("a snapshot never replaces a different answer", () => {
  const messages = [message("a2", "assistant", "x")]
  const snapshot = message("a1", "assistant", "partial")
  assert.equal(withResumeSnapshot(messages, snapshot), messages)
  assert.equal(hasCaughtUp(messages, snapshot), false)
})
