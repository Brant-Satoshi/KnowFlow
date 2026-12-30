import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import type { Chunk } from "@/lib/types"
import { markSourceRange, reconstructDocument } from "./preview-markdown"

/** Cuts `source` at the given [start, end) offsets, as the indexer stores chunks. */
function chunksOf(source: string, offsets: [number, number][]): Chunk[] {
  return offsets.map(([start, end], idx) => ({
    id: `c${idx}`,
    fileId: "f",
    idx,
    text: source.slice(start, end),
    meta: { start, end },
  }))
}

/** The highlighted runs of the rendered document, tags stripped. */
function marked(source: string, passage: string): string[] {
  const start = source.indexOf(passage)
  assert.notEqual(start, -1)
  const html = renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      { remarkPlugins: [remarkGfm], rehypePlugins: [[markSourceRange, { start, end: start + passage.length }]] },
      source,
    ),
  )
  return [...html.matchAll(/<mark[^>]*>([\s\S]*?)<\/mark>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim())
}

test("overlapping chunks are joined once and each keeps its own range", () => {
  const source = "# Title\n\nFirst paragraph.\n\nSecond paragraph."
  const chunks = chunksOf(source, [[0, 25], [15, 44], [20, 30]]) // the last is inside the second
  const { text, ranges } = reconstructDocument(chunks)
  assert.equal(text, source)
  for (const c of chunks) {
    const range = ranges.get(c.id)!
    assert.equal(text.slice(range.start, range.end), c.text)
  }
})

test("chunks with a gap, or without offsets, still get the right range", () => {
  const gap = chunksOf("aaa---bbb", [[0, 3], [6, 9]])
  const noOffsets = gap.map((c) => ({ ...c, meta: {} }))
  for (const chunks of [gap, noOffsets]) {
    const { text, ranges } = reconstructDocument(chunks)
    assert.equal(text, "aaa\nbbb")
    assert.deepEqual(ranges.get("c1"), { start: 4, end: 7 })
  }
})

test("a passage marks every block it touches in full, and no other", () => {
  const source = "# Heading\n\nBefore.\n\nStart **bold** end.\n\nNext one here.\n\nAfter."
  assert.deepEqual(marked(source, "bold** end.\n\nNext"), ["Start bold end.", "Next one here."])
})

test("whitespace at a passage's edges does not pull in neighbours", () => {
  assert.deepEqual(marked("One.\n\nTwo.\n\nThree.", "\n\nTwo.\n\n"), ["Two."])
})

test("a parent list item and its nested items are separate blocks", () => {
  const source = "- parent\n  - child one\n  - child two\n- sibling"
  assert.deepEqual(marked(source, "parent"), ["parent"])
  assert.deepEqual(marked(source, "child two"), ["child two"])
  assert.deepEqual(marked(source, "parent\n  - child one"), ["parent", "child one"])
})

test("table cells and code blocks can be marked", () => {
  assert.deepEqual(marked("| A | B |\n|---|---|\n| one | two |\n| three | four |", "| three | four |"), ["three", "four"])
  assert.deepEqual(marked("Intro.\n\n```ts\nconst a = 1\nconst b = 2\n```\n\nOutro.", "const b = 2"), [
    "const a = 1\nconst b = 2",
  ])
})
