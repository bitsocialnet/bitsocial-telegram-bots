import { describe, test, expect } from 'vitest';
import { formatCaption } from '../src/caption.js';

const caption = (content: string) => formatCaption({ content }, '/g/', 'sender.bso').split('\n\nPosted on ')[0];

describe('Telegram post formatting', () => {
  test('headings, paragraphs, nested emphasis, blockquotes and list items keep line breaks', () => {
    expect(caption('# Heading\nParagraph *one*\n\n> quote **two**\n> line two\n\n- first\n- second')).toBe(
      '<b>Heading</b>\nParagraph <i>one</i>\n\n<blockquote>quote <b>two</b>\nline two</blockquote>\n\n• first\n• second',
    );
    expect(caption('3. first\n4. second')).toBe('3. first\n4. second');
  });

  test('fenced and inline code preserve literal user content', () => {
    expect(caption('```ts\nconst x = a < b;\n```')).toBe('<pre>const x = a &lt; b;</pre>');
    expect(caption('`**bold**` and **`code`**')).toBe('<code>**bold**</code> and <b>code</b>');
    expect(caption('`<spoiler>literal</spoiler>`')).toBe('<code>&lt;spoiler&gt;literal&lt;/spoiler&gt;</code>');
  });

  test('links and images retain labels without trusting raw HTML or unsupported URI schemes', () => {
    expect(caption('[read](https://bitsocial.net/a?x=1&b=2) ![pic](https://example.com/image.jpg)')).toBe(
      '<a href="https://bitsocial.net/a?x=1&amp;b=2">read</a> <a href="https://example.com/image.jpg">pic</a>',
    );
    expect(caption('[bad](javascript:alert(1)) [credentials](https://name:password@example.org) [local](file:///a)')).toBe('bad credentials local');
    expect(caption('raw <b>style</b> & <script>')).toBe('raw &lt;b&gt;style&lt;/b&gt; &amp; &lt;script&gt;');
    expect(caption('> [link](https://example.com)')).toBe('<blockquote>link</blockquote>');
  });

  test('keeps multiple client spoilers hidden, including when cut in the middle', () => {
    expect(caption('a <spoiler>**secret**</spoiler> <spoiler>another & more</spoiler>')).toBe(
      'a <tg-spoiler><b>secret</b></tg-spoiler> <tg-spoiler>another &amp; more</tg-spoiler>',
    );
    const longSpoiler = caption(`<spoiler>${'s'.repeat(5000)}</spoiler>`);
    expect(longSpoiler).toMatch(/^<tg-spoiler>.*<\/tg-spoiler>$/);
    expect(caption('a <spoiler>first\n\nsecond</spoiler>')).toMatch(/^<tg-spoiler>[\s\S]*<\/tg-spoiler>$/);
  });

  test('escapes the title, author and community independently of the Markdown body', () => {
    expect(formatCaption({ title: 'T <b>', content: '**text**', spoiler: true }, 'A&B', '<sender>')).toBe(
      '<b>T &lt;b&gt; [SPOILER]</b>\n<b>text</b>\n\nPosted on <b>A&amp;B</b> by &lt;sender&gt;',
    );
  });

  test.each(['', 'x'.repeat(2000), '😀'.repeat(500)])('bounds a long title and body together without cutting tags or surrogate pairs', (title) => {
    const html = formatCaption({ title, content: `**${'&😀'.repeat(500)}**`, nsfw: true }, 'X'.repeat(300), 'Y'.repeat(300));
    const visible = html.replace(/<[^>]+>/g, '').replaceAll('&amp;', '&');
    expect(visible.length).toBeLessThanOrEqual(1024);
    expect(visible).toContain('[NSFW]');
    expect(visible).toBe(visible.toWellFormed());
    expect(html.match(/<b>/g)?.length).toBe(html.match(/<\/b>/g)?.length);
    expect(html).not.toMatch(/&(?!amp;)/);
  });

  test('keeps the output bounded even when the post consists entirely of small formatted runs', () => {
    const html = caption('**a** '.repeat(400));
    expect(html.match(/<b>/g)?.length).toBeLessThanOrEqual(90);
    expect(html.replace(/<[^>]+>/g, '').length).toBe(800);
  });
});
