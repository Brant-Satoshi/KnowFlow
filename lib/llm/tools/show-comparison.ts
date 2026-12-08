import { tool } from 'ai';
import { z } from 'zod';
import type { Comparison } from '@/lib/types';

/**
 * `show_comparison`, the first Display Tool (ADR-017): the model calls it after
 * its prose to show a comparison table. Nothing is retrieved or executed
 * remotely — `execute` only validates what the model sent, and its result is
 * never fed back to the model (single step).
 */
export const SHOW_COMPARISON = 'show_comparison';

const comparisonInput = z.object({
  title: z.string().describe('A short title for the comparison, in the language of the answer.'),
  subjects: z
    .array(z.string())
    .min(2)
    .max(4)
    .describe('The things being compared, one column each.'),
  rows: z
    .array(
      z.object({
        aspect: z.string().describe('What this row compares.'),
        values: z.array(z.string()).describe('One value per subject, in the same order as subjects.'),
        citations: z
          .array(z.number())
          .describe('The [n] numbers of the Context sources that support this row.'),
      }),
    )
    .min(1)
    .max(12),
});

const DESCRIPTION =
  'Show a comparison table at the end of your answer. Use it only when the question compares two to four ' +
  'things and the Context supports the comparison; write your prose answer first, then call this once. ' +
  'Every row must cite the [n] numbers of the Context sources it comes from. Never include facts that are ' +
  'not in the Context.';

/**
 * Keep only what can render truthfully: citations that point at one of this
 * turn's `sourceCount` sources (deduplicated, in the model's order), and one
 * value per subject. An invalid citation is dropped on its own — the row and
 * the table stay.
 */
export function normalizeComparison(
  input: z.infer<typeof comparisonInput>,
  sourceCount: number,
): Comparison {
  const width = input.subjects.length;
  return {
    title: input.title,
    subjects: input.subjects,
    rows: input.rows.map((row) => {
      const citations: number[] = [];
      for (const n of row.citations) {
        if (Number.isInteger(n) && n >= 1 && n <= sourceCount && !citations.includes(n)) {
          citations.push(n);
        }
      }
      const values = row.values.slice(0, width);
      while (values.length < width) values.push('');
      return { aspect: row.aspect, values, citations };
    }),
  };
}

/**
 * Sent as a system message only when the request carries Display Tools, so a
 * model without tool support gets exactly the plain prompt.
 */
export const DISPLAY_TOOL_GUIDANCE =
  `You may call ${SHOW_COMPARISON} to show a comparison table. Always write the prose answer first. ` +
  'Call it at most once, only when the question compares two to four things and the Context supports it. ' +
  'Its rows follow the same rules as the prose: cite the [n] Context numbers, and no outside knowledge.';

/** The Display Tools for one turn, bound to how many sources it retrieved. */
export function createDisplayTools(sourceCount: number) {
  return {
    [SHOW_COMPARISON]: tool({
      description: DESCRIPTION,
      inputSchema: comparisonInput,
      execute: async (input) => normalizeComparison(input, sourceCount),
    }),
  };
}
