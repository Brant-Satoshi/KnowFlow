import type { UIMessageChunk } from 'ai';
import type { Comparison, RetrievedChunk, StoredUiPart } from '@/lib/types';

/**
 * How an answer is stored (ADR-017): `messages.ui_parts` keeps the parts the
 * UI shows, in the order they streamed, and `content` / `retrieved_chunks` are
 * derived from them in the same INSERT so every reader of `content` (history,
 * the Python service, titles, the legacy eval) sees the whole answer as text.
 */
export interface StoredAnswer {
  content: string;
  retrievedChunks: RetrievedChunk[];
  uiParts: StoredUiPart[];
}

const cell = (s: string) => s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
const cite = (citations: number[]) => citations.map((n) => `[${n}]`).join('');

/**
 * The comparison as text: a Markdown table, so a model reading history sees a
 * table, with each row's validated citations after its aspect. Pure: the same
 * data always gives the same string (the eval judge relies on it).
 */
export function serializeComparison(c: Comparison): string {
  const header = ['Aspect', ...c.subjects].map(cell);
  const lines = [
    cell(c.title),
    '',
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...c.rows.map((row) => {
      const aspect = [cell(row.aspect), cite(row.citations)].filter(Boolean).join(' ');
      return `| ${[aspect, ...row.values.map(cell)].join(' | ')} |`;
    }),
  ];
  return lines.join('\n');
}

type Pending =
  | { type: 'text'; text: string }
  | { type: 'tool-show_comparison'; toolCallId: string; input?: unknown; output?: Comparison };

/**
 * Fold one answer's streamed chunks into what gets stored, or `null` when
 * there is nothing to show (no prose and no finished component). A tool part
 * that never reached `output-available` — a stop or a failure mid-table — is
 * left out; the prose streamed so far is kept.
 */
export function buildStoredAnswer(
  chunks: UIMessageChunk[],
  retrievedChunks: RetrievedChunk[],
): StoredAnswer | null {
  const ordered: Pending[] = [];
  const texts = new Map<string, Extract<Pending, { type: 'text' }>>();
  const tools = new Map<string, Extract<Pending, { type: 'tool-show_comparison' }>>();

  for (const chunk of chunks) {
    switch (chunk.type) {
      case 'text-start': {
        const part = { type: 'text' as const, text: '' };
        texts.set(chunk.id, part);
        ordered.push(part);
        break;
      }
      case 'text-delta': {
        const part = texts.get(chunk.id);
        if (part) part.text += chunk.delta;
        break;
      }
      case 'tool-input-start': {
        if (chunk.toolName !== 'show_comparison') break;
        const part = { type: 'tool-show_comparison' as const, toolCallId: chunk.toolCallId };
        tools.set(chunk.toolCallId, part);
        ordered.push(part);
        break;
      }
      case 'tool-input-available': {
        const part = tools.get(chunk.toolCallId);
        if (part) part.input = chunk.input;
        break;
      }
      case 'tool-output-available': {
        const part = tools.get(chunk.toolCallId);
        if (part) part.output = chunk.output as Comparison;
        break;
      }
    }
  }

  const shown: StoredUiPart[] = [];
  for (const part of ordered) {
    if (part.type === 'text') {
      if (part.text.length > 0) shown.push({ type: 'text', text: part.text });
    } else if (part.output) {
      shown.push({
        type: 'tool-show_comparison',
        toolCallId: part.toolCallId,
        state: 'output-available',
        input: part.input,
        output: part.output,
      });
    }
  }
  if (shown.length === 0) return null;

  return {
    content: contentOf(shown),
    retrievedChunks,
    uiParts: retrievedChunks.length > 0 ? [{ type: 'data-citations', data: retrievedChunks }, ...shown] : shown,
  };
}

/** Prose as streamed; with components, prose runs and tables joined by a blank line. */
function contentOf(parts: StoredUiPart[]): string {
  const segments: string[] = [];
  let prose: string | null = null;
  for (const part of parts) {
    if (part.type === 'text') {
      prose = (prose ?? '') + part.text;
    } else if (part.type === 'tool-show_comparison') {
      if (prose !== null) segments.push(prose);
      prose = null;
      segments.push(serializeComparison(part.output));
    }
  }
  if (prose !== null) segments.push(prose);
  if (segments.length === 1) return segments[0];
  return segments
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n\n');
}
