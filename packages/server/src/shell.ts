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

/** What search engines may crawl: everything but the owner's usage page. Names the sitemap when the site's address is known. */
export function robotsTxt(site: string | null): string {
  const lines = ['User-agent: *', 'Disallow: /review', 'Disallow: /api/', 'Allow: /'];
  if (site) lines.push('', `Sitemap: ${site}/sitemap.xml`);
  return lines.join('\n') + '\n';
}

/** The pages worth listing in search results. A game's address is its code after a #, which is not a page of its own. */
export function sitemapXml(site: string): string {
  const pages = ['/', '/policy.html'];
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    pages.map((page) => `  <url><loc>${site}${page}</loc></url>\n`).join('') +
    '</urlset>\n'
  );
}
