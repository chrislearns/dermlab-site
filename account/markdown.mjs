import { Lexer } from './marked.mjs?v=10';

// Use Markdown tokens as data. Never insert parser output or project HTML as markup.
function destination(href, image) {
  try {
    const url = new URL(href, location.origin);
    if (url.username || url.password) return;
    if (image) {
      // Project copy can embed public site artwork only. No third-party pixels or bucket URLs.
      if (url.origin === location.origin && !url.search && !url.hash &&
          /^\/assets\/[\w/-]+\.(?:webp|png|jpe?g|gif|avif)$/i.test(url.pathname)) return url.href;
    } else if (/^https:\/\//i.test(href) && url.protocol === 'https:') return url.href;
  } catch { /* Invalid targets keep their visible text. */ }
}

function append(parent, tokens, card) {
  function child(tag, content) {
    const el = document.createElement(tag);
    if (content) append(el, content, card);
    parent.append(el);
    return el;
  }
  for (const token of tokens) {
    switch (token.type) {
      case 'space': case 'def': break;
      case 'text':
        if (token.tokens) append(parent, token.tokens, card);
        else parent.append(token.text);
        break;
      case 'strong': case 'em': case 'del': case 'blockquote':
        child(token.type, token.tokens);
        break;
      case 'paragraph': child('p', token.tokens); break;
      case 'heading': child('h' + Math.min(token.depth + 1, 6), token.tokens); break;
      case 'br': case 'hr': child(token.type); break;
      case 'codespan': child('code').textContent = token.text; break;
      case 'code': {
        const code = document.createElement('code');
        code.textContent = token.text;
        child('pre').append(code);
        break;
      }
      case 'list': {
        const list = child(token.ordered ? 'ol' : 'ul');
        if (token.ordered && token.start > 1) list.start = token.start;
        for (const item of token.items) {
          const li = document.createElement('li');
          if (item.task) li.append(item.checked ? '☑ ' : '☐ ');
          append(li, item.tokens, card);
          list.append(li);
        }
        break;
      }
      case 'table': {
        const table = child('table');
        for (const [i, cells] of [token.header, ...token.rows].entries()) {
          const row = table.insertRow();
          for (const cell of cells) {
            const el = document.createElement(i ? 'td' : 'th');
            append(el, cell.tokens, card);
            row.append(el);
          }
        }
        break;
      }
      case 'link': {
        const url = !card && destination(token.href, false);
        if (url && token.text.trim()) {
          const a = child('a', token.tokens);
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.className = 'resource-link';
        } else append(parent, token.tokens, card);
        break;
      }
      case 'image': {
        const src = !card && destination(token.href, true);
        if (src) {
          const img = child('img');
          img.alt = token.text;
          img.loading = 'lazy';
          img.src = src;
        } else parent.append(token.text);
        break;
      }
      default: parent.append(token.text ?? token.raw);
    }
  }
}

export function markdown(source, { inline = false, card = false } = {}) {
  const root = document.createElement(inline ? 'span' : 'div');
  root.className = 'markdown';
  try {
    append(root, inline ? Lexer.lexInline(source) : Lexer.lex(source), card);
  } catch {
    root.textContent = source;
  }
  return root;
}

// Search and card fallbacks should match readable text, including across formatting boundaries.
export function plainCopy(source) {
  const content = markdown(source, { card: true });
  for (const block of content.querySelectorAll('p,li,br,td,th,pre,h2,h3,h4,h5,h6')) block.after(' ');
  return content.textContent.replace(/\s+/g, ' ').trim();
}
