import { cookies } from 'next/headers';
import { success, error } from '@/lib/api/response';
import { SESSION_COOKIE } from '@/lib/auth/cookie';
import { getCurrentUser } from '@/lib/auth/current-user';
import { isSiteAdminEmail } from '@/lib/auth/site-admin';

export async function GET() {
  try {
    // Always 200 — an unauthenticated probe returns { user: null } rather than
    // 401, so the client's httpClient (which throws on ok !== true) can read it.
    const user = await getCurrentUser();
    if (!user) {
      // A present-but-invalid cookie (revoked/expired session) would make the
      // proxy bounce /login back to / forever now that / is anonymous; drop it.
      const cookieStore = await cookies();
      if (cookieStore.get(SESSION_COOKIE)) cookieStore.delete(SESSION_COOKIE);
      return Response.json(success({ user: null }));
    }
    return Response.json(success({ user: { ...user, isSiteAdmin: isSiteAdminEmail(user.email) } }));
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Failed to load session';
    return Response.json(error(message), { status: 500 });
  }
}
