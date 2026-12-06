/**
 * Site admins curate the public catalog: only they may publish or unpublish
 * (ADR-016). They are listed in SITE_ADMIN_EMAILS (comma-separated); unset
 * means nobody can publish, so local dev needs no setup.
 */
export function isSiteAdminEmail(
  email: string,
  raw: string | undefined = process.env.SITE_ADMIN_EMAILS,
): boolean {
  if (!email || !raw) return false;
  const target = email.trim().toLowerCase();
  return raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .some((e) => e !== '' && e === target);
}
