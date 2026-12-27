// Keep this pattern in sync with CITATION_PATTERN in components/chat/inline-citation.tsx.
const CITATION = /(?<!\w)\[(\d+)\]/g;

function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
}

/** The [n] source numbers cited in prose, ignoring anything inside code. */
export function citedIndices(text: string): Set<number> {
  const indices = new Set<number>();
  for (const m of stripCode(text).matchAll(CITATION)) indices.add(parseInt(m[1], 10));
  return indices;
}
