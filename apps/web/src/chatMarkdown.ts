import { marked, type Tokens } from 'marked';

const CITATION_REGEX = /\[\[ref:([^#\]]+)(?:#page=(\d+))?\|([^\]]+)\]\]/g;

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isSafeUrl(rawHref: string | null | undefined, allowMailto: boolean): boolean {
  if (!rawHref) return false;
  const cleaned = rawHref.replace(/[\u0000-\u0020\u007f]+/g, '').trim();
  if (!cleaned) return false;
  if (cleaned.startsWith('#') || (cleaned.startsWith('/') && !cleaned.startsWith('//'))) {
    return true;
  }
  try {
    const parsed = new URL(cleaned, 'https://safe.local');
    const allowed = allowMailto ? ['http:', 'https:', 'mailto:'] : ['http:', 'https:'];
    return allowed.includes(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

function createSafeRenderer(): InstanceType<typeof marked.Renderer> {
  const renderer = new marked.Renderer();
  renderer.html = ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text || '');
  renderer.link = function ({ href, title, tokens }: Tokens.Link) {
    const body = this.parser.parseInline(tokens);
    if (!isSafeUrl(href, true)) {
      return body;
    }
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<a href="${escapeHtml(href)}"${titleAttr} target="_blank" rel="noopener noreferrer">${body}</a>`;
  };
  renderer.image = ({ href, title, text }: Tokens.Image) => {
    if (!isSafeUrl(href, false)) {
      return escapeHtml(text || '');
    }
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text || '')}"${titleAttr}>`;
  };
  return renderer;
}

const safeRenderer = createSafeRenderer();

export function renderMarkdownWithCitationsHtml(text: string): string {
  let tokenPrefix = 'CITEPILLMARKER';
  while (text.includes(tokenPrefix)) {
    tokenPrefix += 'X';
  }
  const pills: string[] = [];
  const withPlaceholders = text.replace(
    CITATION_REGEX,
    (_full, docId: string, page: string | undefined, label: string) => {
      const safeDoc = escapeHtml(docId.trim());
      const parsedPage = Number(page || 1);
      const safePage = escapeHtml(
        String(Number.isFinite(parsedPage) && parsedPage > 0 ? Math.floor(parsedPage) : 1)
      );
      const safeLabel = escapeHtml(label.trim());
      const idx = pills.length;
      pills.push(
        `<button type="button" data-cite-doc="${safeDoc}" data-cite-page="${safePage}" class="cite-pill" title="点击在右侧预览并跳转至第 ${safePage} 页">${safeLabel}</button>`
      );
      return `${tokenPrefix}${idx}END`;
    }
  );
  const html = marked.parse(withPlaceholders, {
    async: false,
    gfm: true,
    breaks: true,
    renderer: safeRenderer
  }) as string;
  if (pills.length === 0) return html;
  return html.replace(new RegExp(`${tokenPrefix}(\\d+)END`, 'g'), (_match, idxStr: string) => {
    const idx = Number(idxStr);
    return Number.isInteger(idx) && idx >= 0 && idx < pills.length ? pills[idx]! : '';
  });
}
