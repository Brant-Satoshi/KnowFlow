/**
 * ADR-017 before/after: the same dataset, knowledge base and model, generated
 * once with the Display Tools off (control — what chat did before) and once
 * with them on (what chat does now). Retrieval and rerank are identical in both
 * arms; only the answer step differs. Write your predictions down first
 * (`rag-eval-loop`).
 *
 * Use a knowledge base holding only the dataset's own fixture: a bilingual KB
 * lets one language's document answer the other's negatives.
 *
 *   pnpm eval:display-tools -- --knowledge-base-id=<uuid> --dataset-id=<uuid> [--model=<catalog id>] [--serial] [--judge=off]
 */
import { config } from 'dotenv';
import { isValidUuid } from '@/lib/validation';
import type { EvalRunResult } from '@/lib/types';

config({ path: '.env.local', quiet: true });

function readFlag(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find(arg => arg.startsWith(prefix))?.slice(prefix.length);
}

const pct = (v: number | null | undefined) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const num = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(3));
const delta = (a: number | null | undefined, b: number | null | undefined, unit: 'pp' | 'abs') =>
  a == null || b == null ? '—' : unit === 'pp' ? `${((b - a) * 100).toFixed(1)} pp` : (b - a).toFixed(3);

async function main() {
  const knowledgeBaseId = readFlag('knowledge-base-id');
  const datasetId = readFlag('dataset-id');
  if (!knowledgeBaseId || !isValidUuid(knowledgeBaseId)) throw new Error('Missing --knowledge-base-id=<uuid>.');
  if (!datasetId || !isValidUuid(datasetId)) throw new Error('Missing --dataset-id=<uuid>.');
  const judge = readFlag('judge') !== 'off';
  const modelId = readFlag('model');
  // One model call at a time, for a provider account limited to 1 concurrent request.
  const serial = process.argv.includes('--serial');

  const [{ getEvalDatasetSnapshot }, { runComparison }, { resolveChatProvider }, { chatModelSupportsTools }] =
    await Promise.all([
      import('@/lib/db/eval-datasets'),
      import('@/lib/eval/runner'),
      import('@/lib/models'),
      import('@/lib/llm/catalog'),
    ]);
  const model = resolveChatProvider(modelId).model;
  // An unflagged model gets no tools, so both arms would send the same request.
  if (!chatModelSupportsTools(model)) throw new Error(`Model ${model} is not flagged supportsTools; the arms would be identical.`);
  const snapshot = await getEvalDatasetSnapshot(datasetId);
  if (!snapshot) throw new Error(`Eval dataset ${datasetId} not found.`);

  const run = async (displayTools: boolean): Promise<EvalRunResult> =>
    (await runComparison(snapshot.cases, { knowledgeBaseId, judge, useRerank: true, displayTools, modelId, serial })).withRerank;

  // Sequential: the arms must not compete for the same rate limits.
  const off = await run(false);
  const on = await run(true);

  console.log(
    `Display Tools before/after — dataset=${snapshot.name} (${snapshot.cases.length} cases), ` +
      `model=${model}, rerank=on, judge=${judge ? 'on' : 'off'}`,
  );
  console.log(`Knowledge base: ${knowledgeBaseId}\n`);
  console.log('| Metric | Tools off | Tools on | On − Off |');
  console.log('| --- | ---: | ---: | ---: |');
  const row = (label: string, a: number | null | undefined, b: number | null | undefined, fmt: 'pct' | 'num') =>
    console.log(
      `| ${label} | ${fmt === 'pct' ? pct(a) : num(a)} | ${fmt === 'pct' ? pct(b) : num(b)} | ${delta(a, b, fmt === 'pct' ? 'pp' : 'abs')} |`,
    );
  row('Grounded citation hit (prose ∪ component)', off.groundedCitationHitRate, on.groundedCitationHitRate, 'pct');
  row('Prose citation hit', off.proseCitationHitRate, on.proseCitationHitRate, 'pct');
  row('Component citation hit (cases with one)', off.componentCitationHitRate, on.componentCitationHitRate, 'pct');
  row('Answers with a component', off.componentRate, on.componentRate, 'pct');
  row('Legacy citation hit (regex + keyword, prose)', off.citationHitRate, on.citationHitRate, 'pct');
  row('Faithfulness (judge, visible answer)', off.avgFaithfulness, on.avgFaithfulness, 'num');
  row('Answer relevance (judge)', off.avgAnswerRelevance, on.avgAnswerRelevance, 'num');
  row('Out-of-scope refusal', off.oosRefusalRate, on.oosRefusalRate, 'pct');
  row('Retrieval hit (same retrieval, sanity check)', off.retrievalHitRate, on.retrievalHitRate, 'pct');
  console.log(`| Avg latency (ms) | ${off.avgLatencyMs} | ${on.avgLatencyMs} | ${on.avgLatencyMs - off.avgLatencyMs} |`);

  const withComponent = on.cases.filter(c => c.componentCitationHit != null);
  if (withComponent.length > 0) {
    console.log('\nCases that showed a component (tools on):');
    for (const c of withComponent) {
      console.log(`- ${c.caseId}: component hit=${c.componentCitationHit}, prose hit=${c.proseCitationHit} — ${c.question}`);
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
