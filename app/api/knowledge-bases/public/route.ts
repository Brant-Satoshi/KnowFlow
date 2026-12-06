import { success } from '@/lib/api/response';
import { routeErrorResponse } from '@/lib/api/route';
import { listPublicKnowledgeBases } from '@/lib/db/knowledge-bases';

// The catalog is deliberately cross-tenant and anonymous (ADR-016): anyone,
// signed in or not, may browse what site admins have published. It exposes
// only catalog fields — never owner emails or private KBs.
export async function GET() {
  try {
    const knowledgeBases = await listPublicKnowledgeBases();
    return Response.json(success({ knowledgeBases }));
  } catch (e) {
    return routeErrorResponse(e, 'Failed to list public knowledge bases');
  }
}
