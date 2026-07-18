import { success } from '@/lib/api/response';
import { withAuth } from '@/lib/api/route';
import { listPublicKnowledgeBases } from '@/lib/db/knowledge-bases';

// The catalog is deliberately cross-tenant: any signed-in user may browse
// what has been published. withAuth still gates anonymous access.
export const GET = withAuth('Failed to list public knowledge bases', async () => {
  const knowledgeBases = await listPublicKnowledgeBases();
  return Response.json(success({ knowledgeBases }));
});
