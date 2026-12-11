const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  mdash: '-',
  ndash: '-',
  rarr: '->',
  larr: '<-',
  bull: '-',
  middot: '·',
  deg: '°',
  times: '×',
};

export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body.startsWith('#x') || body.startsWith('#X')
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const SCRIPT_OR_STYLE_OPEN = /<(?:script|style)\b/i;

function stripScriptsAndStyles(html: string): string {
  if (!SCRIPT_OR_STYLE_OPEN.test(html)) return html;
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
}

function stripTags(html: string): string {
  if (!html.includes('<')) return html;
  return stripScriptsAndStyles(html)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|ul|ol|h[1-6]|tr|table)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
}

/**
 * Boards publish descriptions as HTML, and pay, location and AI-agent
 * detection all expect prose. List items become dashes so the bullets survive
 * as readable lines.
 */
export function htmlToText(html: string): string {
  return decodeEntities(stripTags(html))
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
