import {
  KnowledgeBase,
  KnowledgeBaseVisibility,
  PublicKnowledgeBase,
  WorkspaceRole,
} from '@/lib/types';
import { db } from './pg';
import { chunks, files, knowledgeBases } from '@/lib/db/schema/core';
import { and, asc, count, countDistinct, desc, eq, inArray, sql } from 'drizzle-orm';
import { workspaceMembers, workspaces } from './schema/auth';

/** Subquery of every workspace the user belongs to — the KB tenant boundary. */
function userWorkspaceIds(userId: string) {
  return db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, userId));
}

type KbRow = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  visibility: string;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toKnowledgeBase(
  row: KbRow,
  chunkCount?: number,
  role?: WorkspaceRole
): KnowledgeBase {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description ?? undefined,
    visibility: row.visibility as KnowledgeBaseVisibility,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(chunkCount !== undefined ? { chunkCount } : {}),
    ...(role !== undefined ? { role } : {}),
  };
}

export const DEFAULT_KB_NAME = 'Default Knowledge Base';

export type KnowledgeBaseDeleteFile = {
  id: string;
  name: string;
  knowledgeBaseId: string;
};

export async function listKnowledgeBases(
  userId: string,
  workspaceId?: string
): Promise<KnowledgeBase[]> {
  const rows = await db
    .select({
      id: knowledgeBases.id,
      workspaceId: knowledgeBases.workspaceId,
      name: knowledgeBases.name,
      description: knowledgeBases.description,
      visibility: knowledgeBases.visibility,
      publishedAt: knowledgeBases.publishedAt,
      createdAt: knowledgeBases.createdAt,
      updatedAt: knowledgeBases.updatedAt,
      chunkCount: count(chunks.id),
      role: workspaceMembers.role,
    })
    .from(knowledgeBases)
    // The caller's role rides along so the UI can gate the publish menu;
    // the join doubles as the membership filter.
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, knowledgeBases.workspaceId),
        eq(workspaceMembers.userId, userId)
      )
    )
    .leftJoin(files, eq(files.knowledgeBaseId, knowledgeBases.id))
    .leftJoin(chunks, eq(chunks.fileId, files.id))
    .where(
      and(
        // Membership filter stays even when scoping by workspace — defense in depth.
        inArray(knowledgeBases.workspaceId, userWorkspaceIds(userId)),
        ...(workspaceId ? [eq(knowledgeBases.workspaceId, workspaceId)] : [])
      )
    )
    .groupBy(knowledgeBases.id, workspaceMembers.role)
    .orderBy(desc(knowledgeBases.createdAt));

  return rows.map((r) => toKnowledgeBase(r, r.chunkCount, r.role as WorkspaceRole));
}

export async function getKnowledgeBaseById(
  id: string,
  userId: string
): Promise<KnowledgeBase | undefined> {
  const rows = await db
    .select()
    .from(knowledgeBases)
    .where(
      and(
        eq(knowledgeBases.id, id),
        inArray(knowledgeBases.workspaceId, userWorkspaceIds(userId))
      )
    )
    .limit(1);
  return rows[0] ? toKnowledgeBase(rows[0]) : undefined;
}

async function getDefaultWorkspaceId(userId: string) {
  const [member] = await db
    .select({
      workspaceId: workspaceMembers.workspaceId,
    })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, userId))
    // Deterministic once a user belongs to several workspaces: prefer the one
    // they own, then the oldest membership.
    .orderBy(
      sql`case when ${workspaceMembers.role} = 'owner' then 0 else 1 end`,
      asc(workspaceMembers.createdAt)
    )
    .limit(1);

  if (!member) {
    throw new Error('User has no workspace');
  }
  return member.workspaceId;
}

export async function createKnowledgeBase(
  name: string,
  userId: string,
  description?: string,
  workspaceId?: string
): Promise<KnowledgeBase> {
  const targetWorkspaceId = workspaceId ?? (await getDefaultWorkspaceId(userId));
  const rows = await db
    .insert(knowledgeBases)
    .values({
      name,
      description: description ?? null,
      userId,
      workspaceId: targetWorkspaceId,
    })
    .returning();
  return toKnowledgeBase(rows[0]);
}

export type UpdateKnowledgeBaseInput = {
  name?: string;
  description?: string;
};

export async function updateKnowledgeBase(
  id: string,
  userId: string,
  data: UpdateKnowledgeBaseInput
): Promise<KnowledgeBase | undefined> {
  const patch: Partial<{ name: string; description: string | null }> = {};
  if (data.name !== undefined) patch.name = data.name;
  if (data.description !== undefined) patch.description = data.description ?? null;

  if (Object.keys(patch).length === 0) {
    return getKnowledgeBaseById(id, userId);
  }

  const rows = await db
    .update(knowledgeBases)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(
      and(
        eq(knowledgeBases.id, id),
        inArray(knowledgeBases.workspaceId, userWorkspaceIds(userId))
      )
    )
    .returning();
  return rows[0] ? toKnowledgeBase(rows[0]) : undefined;
}

export async function listKnowledgeBaseDeleteFiles(
  knowledgeBaseId: string,
  userId: string
): Promise<KnowledgeBaseDeleteFile[]> {
  return db
    .select({
      id: files.id,
      name: files.name,
      knowledgeBaseId: files.knowledgeBaseId,
    })
    .from(files)
    .innerJoin(knowledgeBases, eq(knowledgeBases.id, files.knowledgeBaseId))
    .where(
      and(
        eq(files.knowledgeBaseId, knowledgeBaseId),
        inArray(knowledgeBases.workspaceId, userWorkspaceIds(userId))
      )
    )
    .orderBy(desc(files.createdAt));
}

export async function deleteKnowledgeBase(id: string, userId: string): Promise<boolean> {
  const rows = await db
    .delete(knowledgeBases)
    .where(
      and(
        eq(knowledgeBases.id, id),
        inArray(knowledgeBases.workspaceId, userWorkspaceIds(userId))
      )
    )
    .returning({ id: knowledgeBases.id });
  return rows.length > 0;
}

export async function listPublicKnowledgeBases(): Promise<PublicKnowledgeBase[]> {
  const rows = await db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      description: knowledgeBases.description,
      publishedAt: knowledgeBases.publishedAt,
      workspaceName: workspaces.name,
      indexedFileCount: countDistinct(files.id),
      chunkCount: count(chunks.id),
    })
    .from(knowledgeBases)
    .innerJoin(workspaces, eq(workspaces.id, knowledgeBases.workspaceId))
    // Indexed files only — the catalog counts must match what a clone copies.
    .leftJoin(
      files,
      and(eq(files.knowledgeBaseId, knowledgeBases.id), eq(files.status, 'indexed'))
    )
    .leftJoin(chunks, eq(chunks.fileId, files.id))
    .where(eq(knowledgeBases.visibility, 'public'))
    .groupBy(knowledgeBases.id, workspaces.name)
    .orderBy(desc(knowledgeBases.publishedAt));

  // published_at is CHECK-guaranteed non-null while public; flatMap keeps the mapper total.
  return rows.flatMap((r) =>
    r.publishedAt
      ? [
          {
            id: r.id,
            name: r.name,
            description: r.description ?? undefined,
            workspaceName: r.workspaceName,
            indexedFileCount: r.indexedFileCount,
            chunkCount: r.chunkCount,
            publishedAt: r.publishedAt.toISOString(),
          },
        ]
      : []
  );
}

export async function setKnowledgeBaseVisibility(
  id: string,
  userId: string,
  visibility: KnowledgeBaseVisibility
): Promise<KnowledgeBase | undefined> {
  const rows = await db
    .update(knowledgeBases)
    // Republishing stamps a fresh published_at; unpublishing clears it
    // (kb_published_at_check couples the two columns).
    .set(
      visibility === 'public'
        ? { visibility, publishedAt: sql`now()`, updatedAt: sql`now()` }
        : { visibility, publishedAt: null, updatedAt: sql`now()` }
    )
    .where(
      and(
        eq(knowledgeBases.id, id),
        inArray(knowledgeBases.workspaceId, userWorkspaceIds(userId))
      )
    )
    .returning();
  return rows[0] ? toKnowledgeBase(rows[0]) : undefined;
}

/**
 * The workspace's existing clone of `sourceKnowledgeBaseId`, if any (newest
 * first). Callers have already checked membership of `workspaceId`.
 */
export async function findCloneInWorkspace(
  sourceKnowledgeBaseId: string,
  workspaceId: string
): Promise<KnowledgeBase | undefined> {
  const [row] = await db
    .select()
    .from(knowledgeBases)
    .where(
      and(
        eq(knowledgeBases.clonedFromKnowledgeBaseId, sourceKnowledgeBaseId),
        eq(knowledgeBases.workspaceId, workspaceId)
      )
    )
    .orderBy(desc(knowledgeBases.createdAt))
    .limit(1);
  return row ? toKnowledgeBase(row) : undefined;
}

export type ClonePublicKnowledgeBaseInput = {
  sourceKnowledgeBaseId: string;
  userId: string;
  targetWorkspaceId: string;
};

/**
 * Copy a public KB (indexed files + chunks, embeddings included — no
 * re-embedding) into the target workspace in one transaction. The public
 * check runs inside the transaction so an unpublish cannot race a clone.
 * Returns undefined when the source is missing or not public (route maps it
 * to 404, hiding private KBs' existence). The clone is always private and
 * never copies conversations, messages or eval runs. Non-indexed source
 * files are skipped: their chunks are incomplete and their storage objects
 * belong to the source file ids.
 */
export async function clonePublicKnowledgeBase(
  input: ClonePublicKnowledgeBaseInput
): Promise<KnowledgeBase | undefined> {
  const { sourceKnowledgeBaseId, userId, targetWorkspaceId } = input;
  return db.transaction(async (tx) => {
    const [source] = await tx
      .select()
      .from(knowledgeBases)
      .where(
        and(
          eq(knowledgeBases.id, sourceKnowledgeBaseId),
          eq(knowledgeBases.visibility, 'public')
        )
      )
      .limit(1);
    if (!source) return undefined;

    const [created] = await tx
      .insert(knowledgeBases)
      .values({
        name: source.name,
        description: source.description,
        userId,
        workspaceId: targetWorkspaceId,
        clonedFromKnowledgeBaseId: source.id,
        // visibility defaults to 'private': clones never start public.
      })
      .returning();

    const sourceFiles = await tx
      .select()
      .from(files)
      .where(
        and(eq(files.knowledgeBaseId, source.id), eq(files.status, 'indexed'))
      )
      .orderBy(asc(files.createdAt));

    for (const sourceFile of sourceFiles) {
      const newFileId = crypto.randomUUID();
      await tx.insert(files).values({
        id: newFileId,
        name: sourceFile.name,
        type: sourceFile.type,
        size: sourceFile.size,
        status: 'indexed',
        knowledgeBaseId: created.id,
      });
      // In-database copy: embeddings are copied as vectors (never through JS);
      // chunk ids follow the `${fileId}-${idx}` convention of lib/rag/chunks.ts.
      await tx.execute(sql`
        insert into chunks
          (id, file_id, idx, text, embedding_text, document_title, section_title, meta, embedding)
        select ${newFileId}::text || '-' || idx::text, ${newFileId}::uuid, idx, text,
               embedding_text, document_title, section_title, meta, embedding
        from chunks
        where file_id = ${sourceFile.id}::uuid
      `);
    }

    return toKnowledgeBase(created);
  });
}


