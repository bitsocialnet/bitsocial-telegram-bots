import { marked, type Token, type Tokens } from 'marked';
import { clipText, escapeHtml } from './utils.js';

// Telegram captions allow 1024 characters after parsing. Count visible text before escaping it
// and close each tag as we return, even if a nested text node exhausted the budget.
function markdownToTelegram(content: string, limit: number): string {
  let remaining = limit;
  let tags = 90;
  let unmatchedSpoiler = false;
  const text = (value: string) => {
    const clipped = clipText(value, remaining);
    remaining = Math.max(0, remaining - value.length);
    return escapeHtml(clipped);
  };

  function render(tokens: Token[], depth = 0, insideLinkOrQuote = false, blocks = false): string {
    let html = '';
    for (let i = 0; i < tokens.length && remaining > 0; i++) {
      const t = tokens[i];
      if (blocks && i && t.type !== 'space' && tokens[i - 1].type !== 'space') html += text('\n');
      const nested = (children: Token[] = [], restricted = insideLinkOrQuote) => render(children, depth + 1, restricted);
      const wrap = (tag: string, value: string) => {
        if (!value) return '';
        if (tags-- <= 0) return tag === 'tg-spoiler' ? '' : value;
        return `<${tag}>${value}</${tag}>`;
      };
      switch (t.type) {
        case 'heading':
        case 'strong':
        case 'em':
        case 'del':
          html += wrap(t.type === 'em' ? 'i' : t.type === 'del' ? 's' : 'b', nested(t.tokens));
          break;
        case 'code':
        case 'codespan':
          // Telegram forbids code inside other formatting.
          html += depth ? text(t.text) : wrap(t.type === 'code' ? 'pre' : 'code', text(t.text));
          break;
        case 'blockquote':
          html += insideLinkOrQuote ? nested(t.tokens) : wrap('blockquote', render(t.tokens ?? [], depth + 1, true, true));
          break;
        case 'link':
        case 'image': {
          const label = t.text ? nested(t.tokens, true) : text(t.href);
          const url = URL.parse(t.href);
          const safeLink = url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
          html += safeLink && !insideLinkOrQuote && label && tags-- > 0 ? `<a href="${escapeHtml(url.href).replace(/"/g, '&quot;')}">${label}</a>` : label;
          break;
        }
        case 'list':
          for (const [index, item] of (t.items as Tokens.ListItem[]).entries()) {
            if (index) html += text('\n');
            html += text(t.ordered ? `${Number(t.start) + index}. ` : '• ') + render(item.tokens, depth, insideLinkOrQuote, true);
          }
          break;
        case 'html': {
          // Raw HTML is untrusted. Only the client's own paired spoiler syntax becomes a tag.
          if (t.text === '<spoiler>') {
            const end = tokens.findIndex((other, j) => j > i && other.type === 'html' && other.text === '</spoiler>');
            if (end !== -1) {
              html += wrap('tg-spoiler', nested(tokens.slice(i + 1, end)));
              i = end;
              break;
            }
          }
          const spoiler = t.text.match(/^<spoiler>([\s\S]*)<\/spoiler>\s*$/);
          if (!spoiler && t.text.includes('<spoiler>')) unmatchedSpoiler = true;
          html += spoiler ? wrap('tg-spoiler', text(spoiler[1])) : text(t.text);
          break;
        }
        case 'br':
          html += text('\n');
          break;
        case 'space':
          html += text('\n\n');
          break;
        case 'def':
          break;
        case 'paragraph':
        case 'text':
          html += t.tokens ? render(t.tokens, depth, insideLinkOrQuote) : text(t.text);
          break;
        default:
          html += text(t.type === 'escape' ? t.text : t.raw);
      }
    }
    return html;
  }

  // Bound parser work even if a post is mostly invisible Markdown syntax.
  const source = clipText(content, 4096);
  const plain = () => {
    const body = escapeHtml(clipText(source, limit));
    return body && source.includes('<spoiler>') ? `<tg-spoiler>${body}</tg-spoiler>` : body;
  };
  try {
    const rendered = render(marked.lexer(source), 0, false, true);
    // A spoiler split across blocks or clipped before its closing tag must stay hidden.
    return unmatchedSpoiler ? plain() : rendered;
  } catch {
    return plain();
  }
}

export function formatCaption(post: { title?: string; content?: string; spoiler?: boolean; nsfw?: boolean }, community: string, author: string): string {
  const board = clipText(community, 64);
  const name = clipText(author, 96);
  const tag = post.spoiler ? '[SPOILER]' : post.nsfw ? '[NSFW]' : '';
  const budget = Math.min(900, 1024 - board.length - name.length - tag.length - '\n\n\nPosted on  by  '.length);
  const title = clipText(post.title || '', budget);
  const header = [escapeHtml(title), tag].filter(Boolean).join(' ');
  const content = markdownToTelegram(post.content || '', budget - title.length);
  return [header && `<b>${header}</b>`, content].filter(Boolean).join('\n') + `\n\nPosted on <b>${escapeHtml(board)}</b> by ${escapeHtml(name)}`;
}
