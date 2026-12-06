import { success, error } from '@/lib/api/response';
import { parseUuidParam, withAuth } from '@/lib/api/route';
import { isSiteAdminEmail } from '@/lib/auth/site-admin';
import { ForbiddenError, requireKnowledgeBaseAccess } from '@/lib/authz/access';
import { setKnowledgeBaseVisibility } from '@/lib/db/knowledge-bases';

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = withAuth(
  'Failed to change knowledge base visibility',
  async (req, user, { params }: Ctx) => {
    const id = await parseUuidParam(params, 'id', 'knowledge base id');
    if (id instanceof Response) return id;

    const body: unknown = await req.json().catch(() => null);
    const visibility = (body as Record<string, unknown> | null)?.visibility;
    if (visibility !== 'private' && visibility !== 'public') {
      return Response.json(error("visibility must be 'private' or 'public'"), {
        status: 400,
      });
    }

    // Tenancy gate first (cross-tenant → 404), then the site-admin gate (→ 403).
    // Workspace roles don't grant publishing: only site admins curate the
    // public catalog (ADR-016).
    await requireKnowledgeBaseAccess(user.id, id);
    if (!isSiteAdminEmail(user.email)) {
      throw new ForbiddenError(
        'Only site admins can change knowledge base visibility',
        'SITE_ADMIN_REQUIRED',
      );
    }

    const knowledgeBase = await setKnowledgeBaseVisibility(id, user.id, visibility);
    if (!knowledgeBase) {
      return Response.json(error('Knowledge base not found'), { status: 404 });
    }
    return Response.json(success({ knowledgeBase }));
  },
);
