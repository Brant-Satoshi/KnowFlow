import type { UIMessage } from "ai"
import { trailingSegmentStart } from "@/components/markdown/stream-fade"
import type { Comparison } from "@/lib/types"

/**
 * Client-side view of Answer Components (ADR-017) inside a UIMessage. The
 * server's Display Tools stream as `tool-<name>` parts; these helpers read
 * them without importing the tool definitions (zod, server code).
 */

export type ComparisonPart = {
  type: "tool-show_comparison"
  toolCallId: string
  state: "input-streaming" | "input-available" | "output-available" | "output-error"
  output?: Comparison
  errorText?: string
}

export function isComparisonPart(part: UIMessage["parts"][number]): part is UIMessage["parts"][number] & ComparisonPart {
  return part.type === "tool-show_comparison"
}

/** The source numbers an answer's components actually show (validated output only). */
export function componentCitationIndices(message: UIMessage): number[] {
  const indices: number[] = []
  for (const part of message.parts) {
    if (!isComparisonPart(part) || part.state !== "output-available" || !part.output) continue
    for (const row of part.output.rows) indices.push(...row.citations)
  }
  return indices
}

/** Text runs and components in the order the model produced them. */
export type AnswerSegment =
  | { kind: "text"; text: string }
  | { kind: "comparison"; part: ComparisonPart }

export function answerSegments(parts: UIMessage["parts"]): AnswerSegment[] {
  const segments: AnswerSegment[] = []
  for (const part of parts) {
    if (part.type === "text") {
      const last = segments[segments.length - 1]
      if (last?.kind === "text") last.text += part.text
      else segments.push({ kind: "text", text: part.text })
    } else if (isComparisonPart(part)) {
      segments.push({ kind: "comparison", part })
    }
  }
  return segments
}

/**
 * Hold back the partial word at the end of a streaming answer. Only a last part
 * that is text can still be growing; prose before a component is complete.
 * Returns `parts` itself when there is nothing to hold back.
 */
export function holdTrailingSegment<P extends UIMessage["parts"][number]>(parts: P[]): P[] {
  const last = parts[parts.length - 1]
  if (last?.type !== "text") return parts
  const boundary = trailingSegmentStart(last.text)
  if (boundary === last.text.length) return parts
  return [...parts.slice(0, -1), { ...last, text: last.text.slice(0, boundary) }]
}
