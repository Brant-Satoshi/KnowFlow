"use client"

import { AlertCircle } from "lucide-react"
import type { useLanguage } from "@/lib/i18n/LanguageContext"
import type { ComparisonPart } from "@/lib/chat/answer-components"
import { InlineCitation } from "@/components/chat/inline-citation"
import { Skeleton } from "@/components/ui/skeleton"

type ChatT = ReturnType<typeof useLanguage>["t"]

/**
 * The `show_comparison` Answer Component (ADR-017). Renders only the validated
 * `output`; while the tool input is still streaming it shows a placeholder,
 * never half-parsed JSON. Citations resolve through the card's CitationContext.
 * A turn that ended (stopped, failed) before the tool's output arrived will
 * never get one, so it reads as failed rather than loading forever.
 */
export function ComparisonTable({
  part,
  isStreaming,
  t,
}: {
  part: ComparisonPart
  isStreaming: boolean
  t: ChatT
}) {
  const ready = part.state === "output-available" && part.output
  if (part.state === "output-error" || (!ready && !isStreaming)) {
    return (
      <div
        role="alert"
        data-testid="comparison-error"
        className="mt-4 inline-flex items-start gap-1.5 rounded-[7px] border border-destructive/20 bg-destructive/10 px-2.5 py-1.5 text-[12.5px] font-medium text-destructive"
      >
        <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" />
        <span>{t.comparison.failed}</span>
      </div>
    )
  }

  if (!ready) {
    return (
      <div data-testid="comparison-pending" role="status" className="mt-4 space-y-2">
        <p className="text-sm text-muted-foreground">{t.comparison.generating}</p>
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }

  const { title, subjects, rows } = part.output!
  return (
    <figure data-testid="comparison-table" className="mt-4">
      <figcaption className="mb-2 text-sm font-semibold text-foreground">{title}</figcaption>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="bg-muted/50">
            <tr className="border-b border-border">
              <th className="border-r border-border px-3 py-2 font-semibold text-foreground">
                {t.comparison.aspect}
              </th>
              {subjects.map((subject, i) => (
                <th
                  key={i}
                  className="border-r border-border px-3 py-2 font-semibold text-foreground last:border-r-0"
                >
                  {subject}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r} className="border-b border-border last:border-b-0">
                <th
                  scope="row"
                  className="border-r border-border px-3 py-2 align-top font-medium text-foreground"
                >
                  {row.aspect}
                  {row.citations.map((n) => (
                    <InlineCitation key={n} index={n} />
                  ))}
                </th>
                {row.values.map((value, i) => (
                  <td
                    key={i}
                    className="border-r border-border px-3 py-2 align-top leading-6 last:border-r-0"
                  >
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  )
}
