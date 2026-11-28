import { describe, expect, it } from 'vitest';
import { robotsTxt, siteUrl, sitemapXml, withSiteUrl } from '../src/shell';

describe('app shell', () => {
  const html = '<meta property="og:image" content="/og.png" /><meta name="twitter:image" content="/og.png" />';

  it('gives the preview image the full address of the site', () => {
    expect(withSiteUrl(html, siteUrl('https://games.example/'))).toBe(
      '<meta property="og:image" content="https://games.example/og.png" /><meta name="twitter:image" content="https://games.example/og.png" />',
    );
  });

  it('leaves the page alone when no address is set', () => {
    expect(withSiteUrl(html, siteUrl(undefined))).toBe(html);
    expect(withSiteUrl(html, siteUrl('  '))).toBe(html);
  });

  it('ignores a setting that is not a plain web address', () => {
    expect(siteUrl('javascript:alert(1)')).toBeNull();
    expect(siteUrl('https://games.example/"><script>')).toBeNull();
    expect(siteUrl('http://localhost:8787')).toBe('http://localhost:8787');
  });

  it('lets search engines in, keeps them off the usage page, and names the sitemap', () => {
    expect(robotsTxt('https://games.example')).toBe(
      'User-agent: *\nDisallow: /review\nDisallow: /api/\nAllow: /\n\nSitemap: https://games.example/sitemap.xml\n',
    );
    expect(robotsTxt(null)).not.toContain('Sitemap');
  });

  it('lists the home page and the policy page in the sitemap', () => {
    const xml = sitemapXml('https://games.example');
    expect(xml).toContain('<loc>https://games.example/</loc>');
    expect(xml).toContain('<loc>https://games.example/policy.html</loc>');
  });
});
