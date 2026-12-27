import type { ToolSet, UIMessageChunk } from 'ai';
import type { Comparison } from '@/lib/types';
import { buildStoredAnswer } from '@/lib/chat/stored-answer';
import { citedIndices } from '@/lib/chat/citations';
import { streamLlmAnswer } from '@/lib/llm/chat';

/**
 * One eval answer as the reader would see it (ADR-017): the prose, the
 * components the model showed, and `visible` — prose plus each component's
 * serialization, the same text stored as `messages.content`.
 */
export interface GeneratedAnswer {
  prose: string;
  components: Comparison[];
  visible: string;
}

export function generatedAnswerFrom(chunks: UIMessageChunk[]): GeneratedAnswer {
  const stored = buildStoredAnswer(chunks, []);
  if (!stored) return { prose: '', components: [], visible: '' };
  let prose = '';
  const components: Comparison[] = [];
  for (const part of stored.uiParts) {
    if (part.type === 'text') prose += part.text;
    else if (part.type === 'tool-show_comparison') components.push(part.output);
  }
  return { prose, components, visible: stored.content };
}

export interface CitationScores {
  /** Primary: any source shown anywhere (prose ∪ components) is relevant. */
  groundedCitationHit: boolean;
  proseCitationHit: boolean;
  /** null when the answer has no component. */
  componentCitationHit: boolean | null;
  /** The [n] sources the answer shows, deduplicated, ascending. */
  citedSources: number[];
}

/**
 * Score the citations an answer actually shows against the case's relevance
 * grades (`grades[n - 1]` is source [n]'s grade, as in gradeRecalled). A source
 * counts when graded ≥ 2, the same bar as retrievalHit; a number past the
 * sources resolves to nothing. Out of scope inverts it: the hit is citing
 * nothing at all, as in the legacy citationHit.
 */
export function scoreCitations(
  answer: GeneratedAnswer,
  grades: number[],
  outOfScope: boolean,
): CitationScores {
  const prose = citedIndices(answer.prose);
  const component = new Set(answer.components.flatMap((c) => c.rows.flatMap((r) => r.citations)));
  const union = new Set([...prose, ...component]);

  const hit = (sources: Set<number>) =>
    outOfScope ? sources.size === 0 : [...sources].some((n) => (grades[n - 1] ?? 0) >= 2);

  return {
    groundedCitationHit: hit(union),
    proseCitationHit: hit(prose),
    componentCitationHit: answer.components.length > 0 ? hit(component) : null,
    citedSources: [...union].sort((a, b) => a - b),
  };
}

/**
 * The pre-ADR-017 citation score, kept as the legacy measure: any [n] in the
 * text plus a keyword overlap (out of scope: no [n] at all). The runner passes
 * the prose only, so with tools off it scores exactly what it scored before.
 * Not comparable with `groundedCitationHit`.
 */
export function legacyCitationHit(prose: string, expectedKeywords: string[], outOfScope: boolean): boolean {
  const hasCitation = /\[\d+\]/.test(prose);
  if (outOfScope) return !hasCitation;
  const lowered = prose.toLowerCase();
  const hasKeyword =
    expectedKeywords.length === 0 || expectedKeywords.some((kw) => lowered.includes(kw.toLowerCase()));
  return hasCitation && hasKeyword;
}

/**
 * Generate one eval answer on chat's own path — `streamLlmAnswer`, the same
 * `streamText` configuration and model — with or without the Display Tools.
 * Tools off is the control arm: the identical request minus tools.
 */
export async function generateEvalAnswer(
  prompt: string,
  opts: { signal?: AbortSignal; tools?: ToolSet; modelId?: string },
): Promise<GeneratedAnswer> {
  const chunks: UIMessageChunk[] = [];
  let failure: unknown = null;
  let done = false;
  await streamLlmAnswer(
    {
      write: (chunk) => chunks.push(chunk),
      send: (event, data) => {
        if (event === 'error') failure = data;
        if (event === 'done') done = true;
      },
    },
    prompt,
    opts.signal ?? new AbortController().signal,
    `eval-${crypto.randomUUID()}`,
    { tools: opts.tools, modelId: opts.modelId },
  );
  if (failure || !done) throw new Error(`LLM request failed: ${JSON.stringify(failure)}`);
  const answer = generatedAnswerFrom(chunks);
  if (!answer.visible) throw new Error('Empty LLM response');
  return answer;
}
