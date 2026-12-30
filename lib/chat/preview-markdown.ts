import type { ExtraProps } from "react-markdown"
import type { Chunk } from "@/lib/types"

export interface SourceRange {
  start: number
  end: number
}

type HastElement = NonNullable<ExtraProps["node"]>
type HastNode = HastElement["children"][number]

/**
 * Rebuild the original document text from its chunks, and where each chunk sits
 * in it. Chunks arrive ordered by `idx` and overlap by ~50 chars, so naive
 * concatenation would duplicate text at every seam. We use the absolute
 * `meta.start`/`meta.end` offsets to drop the overlapping prefix of each chunk.
 * Falls back to plain joining when offsets are unavailable (older rows). Only
 * used for markdown rendering, where broken mid-element splits would otherwise
 * render incorrectly.
 */
export function reconstructDocument(chunks: Chunk[]): { text: string; ranges: Map<string, SourceRange> } {
  const ranges = new Map<string, SourceRange>()
  const hasOffsets = chunks.every(
    (c) => typeof c.meta?.start === "number" && typeof c.meta?.end === "number",
  )
  let text = ""

  if (!hasOffsets) {
    chunks.forEach((c, i) => {
      if (i > 0) text += "\n"
      ranges.set(c.id, { start: text.length, end: text.length + c.text.length })
      text += c.text
    })
    return { text, ranges }
  }

  let cursor = -1
  for (const c of chunks) {
    const start = c.meta.start as number
    const end = c.meta.end as number
    if (end > cursor) {
      if (cursor >= 0 && start > cursor) text += "\n" // seam with no overlap
      text += cursor > start ? c.text.slice(cursor - start) : c.text
      cursor = end
    }
    // `text` now ends at source offset `cursor`, so count back from there.
    ranges.set(c.id, { start: text.length - (cursor - start), end: text.length - (cursor - end) })
  }
  return { text, ranges }
}

const BLOCK_TAGS = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "hr",
  "table", "thead", "tbody", "tr", "th", "td", "section",
])

const isBlock = (node: HastNode) => node.type === "element" && BLOCK_TAGS.has(node.tagName)

/**
 * Rehype plugin: wrap the content of every block the source range touches in a
 * `<mark>`. The whole block is marked even when the range cuts through it. The
 * mark goes inside the block (`li > mark`, `td > mark`), because wrapping a list
 * item or a table row itself would be invalid HTML. The first mark carries
 * `data-first`, so the preview knows where to scroll.
 */
export function markSourceRange(range: SourceRange) {
  return (tree: { type: string; children: HastNode[] }, file: { value: unknown }) => {
    // A chunk often starts or ends on the blank line next to a block.
    const passage = String(file.value).slice(range.start, range.end)
    const start = range.start + (passage.length - passage.trimStart().length)
    const end = range.end - (passage.length - passage.trimEnd().length)

    const touches = (run: HastNode[]) =>
      run.some(({ position }) => {
        const from = position?.start.offset
        const to = position?.end.offset
        return from !== undefined && to !== undefined && from < end && to > start
      })

    let isFirst = true
    const visit = (parent: { children: HastNode[] }) => {
      const children: HastNode[] = []
      let run: HastNode[] = []
      const flush = () => {
        if (touches(run)) {
          children.push({ type: "element", tagName: "mark", properties: isFirst ? { dataFirst: "" } : {}, children: run })
          isFirst = false
        } else {
          children.push(...run)
        }
        run = []
      }
      for (const child of parent.children) {
        if (isBlock(child)) {
          flush()
          visit(child as HastElement)
          children.push(child)
        } else {
          run.push(child)
        }
      }
      flush()
      parent.children = children
    }
    visit(tree)
  }
}
