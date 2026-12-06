import { success, error } from '@/lib/api/response';
import { parseUuidParam, withAuth } from '@/lib/api/route';
import { requireWorkspaceRole } from '@/lib/authz/access';
import { clonePublicKnowledgeBase, findCloneInWorkspace } from '@/lib/db/knowledge-bases';
import { isValidUuid } from '@/lib/validation';

type Ctx = { params: Promise<{ id: string }> };

export const POST = withAuth(
  'Failed to clone knowledge base',
  async (req, user, { params }: Ctx) => {
    const id = await parseUuidParam(params, 'id', 'knowledge base id');
    if (id instanceof Response) return id;

    const body: unknown = await req.json().catch(() => null);
    const workspaceId = (body as Record<string, unknown> | null)?.workspaceId;
    // Explicit target only — the home page can sit in "All workspaces", where
    // a silently-inferred default would clone into the wrong place.
    if (typeof workspaceId !== 'string' || !isValidUuid(workspaceId)) {
      return Response.json(error('workspaceId is required'), { status: 400 });
    }

    // Membership gate on the *target* workspace (strangers → 404). The source
    // is intentionally not run through requireKnowledgeBaseAccess: being
    // public is its access condition, re-checked inside the clone transaction
    // so an unpublish cannot race the copy.
    await requireWorkspaceRole(user.id, workspaceId);

    // A repeat clone opens the copy the workspace already has (ADR-016).
    const existing = await findCloneInWorkspace(id, workspaceId);
    if (existing) {
      return Response.json(success({ knowledgeBase: existing, existing: true }));
    }

    const knowledgeBase = await clonePublicKnowledgeBase({
      sourceKnowledgeBaseId: id,
      userId: user.id,
      targetWorkspaceId: workspaceId,
    });
    if (!knowledgeBase) {
      return Response.json(error('Knowledge base not found'), { status: 404 });
    }
    return Response.json(success({ knowledgeBase, existing: false }), { status: 201 });
  },
);
