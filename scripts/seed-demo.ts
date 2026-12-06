import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { chunkText } from '@/lib/rag/chunks';
import { cleanText } from '@/lib/rag/text';
import { SEED_EVAL_DATASETS } from '@/lib/eval/dataset';

const DEMO_USER_ID = '00000000-0000-4000-8000-000000000101';
const DEMO_WORKSPACE_ID = '00000000-0000-4000-8000-000000000102';
export const DEMO_KNOWLEDGE_BASE_ID = '00000000-0000-4000-8000-000000000103';

const FIXTURES = [
  { id: '00000000-0000-4000-8000-000000000111', name: 'sample-zh.txt' },
  { id: '00000000-0000-4000-8000-000000000112', name: 'sample.txt' },
] as const;

// Public showcase KBs (ADR-016): fictional Chinese corpora in
// tests/fixtures/public-kbs/<dir>/, published from a dedicated workspace the
// demo account owns. Ids are fixed so re-seeding updates them in place and
// users' clones keep their lineage (cloned_from_knowledge_base_id).
const SHOWCASE_WORKSPACE_ID = '00000000-0000-4000-8000-000000000200';
const SHOWCASE_WORKSPACE_NAME = 'KnowFlow 示例';
const SHOWCASE_KBS = [
  {
    id: '00000000-0000-4000-8000-000000000201',
    dir: 'leave-policy',
    name: '员工休假制度',
    description: '虚构公司"星槎科技"的年假、病事假、婚产假与请假审批制度。',
  },
  {
    id: '00000000-0000-4000-8000-000000000202',
    dir: 'hotel-policy',
    name: '酒店服务与入住规范',
    description: '虚构酒店"栖岸酒店"的入住退房、客房服务、会员积分与宠物入住规定。',
  },
  {
    id: '00000000-0000-4000-8000-000000000203',
    dir: 'ecommerce-rules',
    name: '电商售后与运营规则',
    description: '虚构平台"鲸选商城"的退换货、发货物流与优惠券促销规则。',
  },
  {
    id: '00000000-0000-4000-8000-000000000204',
    dir: 'store-handbook',
    name: '门店管理手册',
    description: '虚构茶饮品牌"禾一茶饮"的开闭店、食品安全、排班考勤与库存订货手册。',
  },
] as const;

/** `00000000-0000-4000-8000-0000000021NN`-style ids: KB index 1–4, file 01–99. */
function showcaseFileId(kbIndex: number, fileIndex: number): string {
  return `00000000-0000-4000-8000-000000002${kbIndex + 1}${String(fileIndex + 1).padStart(2, '0')}`;
}

type SeedKb = {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  isPublic: boolean;
  files: { id: string; name: string; type: string; text: string }[];
};

config({ path: '.env.local', quiet: true });

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const email = process.env.DEMO_SEED_EMAIL?.trim() || 'demo@knowflow.local';
  const password = process.env.DEMO_SEED_PASSWORD || 'KnowFlowDemo2026!';

  const fixturesDir = resolve(process.cwd(), 'tests', 'fixtures');
  const seedKbs: SeedKb[] = [
    {
      id: DEMO_KNOWLEDGE_BASE_ID,
      workspaceId: DEMO_WORKSPACE_ID,
      name: 'Olympus Demo',
      description: 'Deterministic bilingual corpus for chat and retrieval evaluation demos.',
      isPublic: false,
      files: await Promise.all(
        FIXTURES.map(async fixture => ({
          id: fixture.id,
          name: fixture.name,
          type: 'text/plain',
          text: await readFile(resolve(fixturesDir, fixture.name), 'utf8'),
        })),
      ),
    },
    ...(await Promise.all(
      SHOWCASE_KBS.map(async (kb, kbIndex) => {
        const dir = resolve(fixturesDir, 'public-kbs', kb.dir);
        const names = (await readdir(dir)).filter(name => name.endsWith('.md')).sort();
        return {
          id: kb.id,
          workspaceId: SHOWCASE_WORKSPACE_ID,
          name: kb.name,
          description: kb.description,
          isPublic: true,
          files: await Promise.all(
            names.map(async (name, fileIndex) => ({
              id: showcaseFileId(kbIndex, fileIndex),
              name,
              type: 'text/markdown',
              text: await readFile(resolve(dir, name), 'utf8'),
            })),
          ),
        };
      }),
    )),
  ];

  const chunkInputs = seedKbs.map(kb => ({
    ...kb,
    files: kb.files.map(file => ({
      ...file,
      chunks: chunkText(cleanText(file.text), file.id, { fileName: file.name }),
    })),
  }));
  const allFiles = chunkInputs.flatMap(kb => kb.files);
  const totalChunks = allFiles.reduce((sum, file) => sum + file.chunks.length, 0);

  if (dryRun) {
    console.log(`Demo seed dry run: ${chunkInputs.length} knowledge bases, ${allFiles.length} files, ${totalChunks} chunks`);
    for (const kb of chunkInputs) {
      console.log(`  ${kb.isPublic ? 'public ' : 'private'} ${kb.id} ${kb.name}: ${kb.files.length} files, ${kb.files.reduce((sum, f) => sum + f.chunks.length, 0)} chunks`);
    }
    return;
  }

  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set (checked process env and .env.local)');
  }
  if (!process.env.OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_API_KEY is not set; demo chunks must be embedded before they can be seeded');
  }

  const [passwordModule, embeddingsModule, pgModule, authSchema, coreSchema, drizzle] = await Promise.all([
    import('@/lib/auth/password'),
    import('@/lib/rag/embeddings'),
    import('@/lib/db/pg'),
    import('@/lib/db/schema/auth'),
    import('@/lib/db/schema/core'),
    import('drizzle-orm'),
  ]);

  try {
    const passwordHash = await passwordModule.hashPassword(password);
    const embeddedKbs = await Promise.all(
      chunkInputs.map(async kb => ({
        ...kb,
        files: await Promise.all(
          kb.files.map(async file => ({
            ...file,
            chunks: await embeddingsModule.embedChunk(file.chunks),
          })),
        ),
      })),
    );

    const { db } = pgModule;
    const { users, workspaces, workspaceMembers } = authSchema;
    const { knowledgeBases, files, chunks } = coreSchema;

    // Upsert in place rather than delete-and-recreate: deleting the demo user
    // would cascade to the public KBs and null every clone's lineage. Only the
    // seeded KBs' files/chunks are replaced; their conversations survive.
    await db.transaction(async tx => {
      // Another account squatting on the demo email blocks the upsert below.
      await tx
        .delete(users)
        .where(
          drizzle.and(
            drizzle.ne(users.id, DEMO_USER_ID),
            drizzle.sql`lower(${users.email}) = lower(${email})`,
          ),
        );

      await tx
        .insert(users)
        .values({ id: DEMO_USER_ID, email, passwordHash })
        .onConflictDoUpdate({ target: users.id, set: { email, passwordHash } });

      for (const workspace of [
        { id: DEMO_WORKSPACE_ID, name: 'KnowFlow Demo Workspace' },
        { id: SHOWCASE_WORKSPACE_ID, name: SHOWCASE_WORKSPACE_NAME },
      ]) {
        await tx
          .insert(workspaces)
          .values({ ...workspace, ownerId: DEMO_USER_ID })
          .onConflictDoUpdate({
            target: workspaces.id,
            set: { name: workspace.name, ownerId: DEMO_USER_ID },
          });
        await tx
          .insert(workspaceMembers)
          .values({ workspaceId: workspace.id, userId: DEMO_USER_ID, role: 'owner' })
          .onConflictDoNothing();
      }

      for (const kb of embeddedKbs) {
        const visibility = kb.isPublic ? ('public' as const) : ('private' as const);
        await tx
          .insert(knowledgeBases)
          .values({
            id: kb.id,
            userId: DEMO_USER_ID,
            workspaceId: kb.workspaceId,
            name: kb.name,
            description: kb.description,
            visibility,
            publishedAt: kb.isPublic ? new Date() : null,
          })
          .onConflictDoUpdate({
            target: knowledgeBases.id,
            set: {
              userId: DEMO_USER_ID,
              workspaceId: kb.workspaceId,
              name: kb.name,
              description: kb.description,
              visibility,
              // Keep the original publish date across re-seeds.
              publishedAt: kb.isPublic
                ? drizzle.sql`coalesce(${knowledgeBases.publishedAt}, now())`
                : null,
              updatedAt: drizzle.sql`now()`,
            },
          });

        // Chunks cascade with their files.
        await tx.delete(files).where(drizzle.eq(files.knowledgeBaseId, kb.id));
        for (const file of kb.files) {
          await tx.insert(files).values({
            id: file.id,
            name: file.name,
            type: file.type,
            size: Buffer.byteLength(file.text),
            status: 'indexed',
            knowledgeBaseId: kb.id,
          });
          await tx.insert(chunks).values(
            file.chunks.map(chunk => ({
              id: chunk.id,
              fileId: file.id,
              idx: chunk.idx,
              text: chunk.text,
              embeddingText: chunk.embeddingText ?? chunk.text,
              documentTitle: chunk.documentTitle ?? null,
              sectionTitle: chunk.sectionTitle ?? null,
              meta: chunk.meta,
              embedding: chunk.embedding,
            })),
          );
        }
      }
    });

    // Built-in eval datasets: created only when the name is absent — a
    // user-edited dataset of the same name is never restored to the template.
    const evalDatasetsModule = await import('@/lib/db/eval-datasets');
    for (const seed of SEED_EVAL_DATASETS) {
      const existing = await evalDatasetsModule.findEvalDatasetByName(seed.name);
      if (existing) {
        console.log(`Eval dataset "${seed.name}" already exists (${existing.caseCount} cases) — left untouched.`);
        continue;
      }
      const created = await evalDatasetsModule.createEvalDataset({
        name: seed.name,
        description: seed.description,
        cases: seed.cases,
      });
      if (created.kind === 'duplicate_name') {
        console.log(`Eval dataset "${seed.name}" already exists — left untouched.`);
      } else if (created.kind !== 'ok') {
        throw new Error(`Failed to seed eval dataset "${seed.name}": ${created.kind}`);
      } else {
        console.log(`Seeded eval dataset "${seed.name}" (${created.dataset.caseCount} cases).`);
      }
    }

    console.log(`Seeded ${embeddedKbs.length} knowledge bases, ${allFiles.length} files and ${totalChunks} chunks.`);
    console.log(`Login: ${email} / ${password}`);
    console.log(`Knowledge base id: ${DEMO_KNOWLEDGE_BASE_ID}`);
    console.log(`Public showcase KBs (workspace "${SHOWCASE_WORKSPACE_NAME}"): ${SHOWCASE_KBS.map(kb => kb.name).join(', ')}`);
    console.log('Re-running this command refreshes the demo account and its seeded KBs in place, seeds missing built-in eval datasets, and leaves all other data untouched.');
  } finally {
    await pgModule.closePool();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
