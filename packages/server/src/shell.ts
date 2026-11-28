/** The site's public address from the SITE_URL setting, without a trailing slash. Null when unset or not a web address. */
export function siteUrl(value: string | undefined): string | null {
  const trimmed = (value ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~\/-]*)?$/.test(trimmed) ? trimmed : null;
}

/**
 * The app shell with its link-preview image given a full address. Sites that show a preview of
 * a shared link mostly ignore an image address that does not start with the site's own.
 */
export function withSiteUrl(html: string, site: string | null): string {
  return site ? html.replaceAll('content="/og.png"', `content="${site}/og.png"`) : html;
}
