const AUTH_PATHS = ['/login', '/register'];

/**
 * Validates a post-login `next` redirect target. Only same-site absolute paths
 * pass; anything that could resolve to another origin (`//host`, `/\host`,
 * schemes, encoded slashes) or loop back to the auth pages returns null.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw || !raw.startsWith('/')) return null;
  if (raw.startsWith('//') || raw.includes('\\')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (decoded.startsWith('//') || decoded.includes('\\')) return null;
  const pathname = raw.split(/[?#]/)[0];
  if (AUTH_PATHS.includes(pathname)) return null;
  return raw;
}
