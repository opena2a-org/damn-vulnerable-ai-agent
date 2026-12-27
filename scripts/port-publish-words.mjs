/**
 * Splits a line of text into words and command separators.
 *
 * scripts/port-publish-scan.mjs walks the result to decide whether a container
 * port alone belongs to a docker or podman run; its header says what the scan
 * covers and what it does not.
 *
 * - Words split on whitespace, `,`, `[`, `]`, `(` and `)`, so the argv-array
 *   form reads like the shell form. Quote characters are ignored when a word
 *   is compared.
 * - `&&`, `;` and `|` are separators. Each one carries the start of the
 *   innermost quoted argument around it that closes on the line, or -1.
 * - A quoted argument opens only at the start of a word, so the apostrophe in
 *   `won't` is not a quote. It is one of:
 *   - `"…"`, where a backslash takes the next character with it, so `\"` does
 *     not close the quote;
 *   - `'…'`, which ends at the next `'` as in the shell;
 *   - `$'…'` (ANSI-C quoting) and `$"…"`, where a backslash also takes the
 *     next character with it;
 *   - a backtick argument, from a backtick at the start of a word with text
 *     right after it to the next backtick that does not start a word.
 *   Backtick arguments nest with each other and with the other quotes. The
 *   backticks of an inline code span around a whole command are read the same
 *   way, and a quoted argument inside them is still read.
 */

const WORD_BREAK = /[\s,[\]()]/;
const QUOTE_OPENS_AFTER = /[\s,[\]()=;|&]/;

// The index after the quote that closes a quoted argument whose content starts
// at `from`, or -1 when none closes it on the line. With `escapes`, a
// backslash takes the next character with it.
function quoteEnd(line, quote, from, escapes) {
  if (!escapes) return line.indexOf(quote, from) + 1 || -1;
  for (let j = from; j < line.length; j++) {
    if (line[j] === '\\') j++;
    else if (line[j] === quote) return j + 1;
  }
  return -1;
}

export function tokenize(line) {
  const tokens = [];
  // Every quoted argument found, outermost first. `closed` says its closing
  // quote was found; `parent` is the argument it opened in.
  const spans = [];
  // The quoted arguments open at the current character, innermost last. At
  // most one of them is not a backtick argument: `quote`.
  const open = [];
  const noClose = new Set();
  let quote = null;
  let wordStart = -1;
  let wordQuoteEnd = -1;
  const flush = (end) => {
    if (wordStart < 0) return;
    const text = line.slice(wordStart, end).replace(/["'`]/g, '');
    tokens.push({ sep: false, start: wordStart, end, text, quoteEnd: wordQuoteEnd });
    wordStart = -1;
    wordQuoteEnd = -1;
  };
  const push = (span) => {
    span.parent = open.length ? open[open.length - 1] : null;
    spans.push(span);
    open.push(span);
    return span;
  };
  for (let i = 0; i < line.length; i++) {
    if (quote && i >= quote.end) {
      // Backtick arguments still open inside the quote end with it, unclosed.
      while (open.pop() !== quote);
      quote = null;
    }
    const c = line[i];
    const atWordStart = i === 0 || QUOTE_OPENS_AFTER.test(line[i - 1]);
    let opened = -1;
    if (c === '`') {
      const top = open.length ? open[open.length - 1] : null;
      if (atWordStart && i + 1 < line.length && !/\s/.test(line[i + 1])) {
        push({ start: i, closed: false });
      } else if (top && top !== quote) {
        top.closed = true;
        open.pop();
      }
    } else if (!quote && atWordStart) {
      const dollar = c === '$' && (line[i + 1] === "'" || line[i + 1] === '"');
      const q = dollar ? line[i + 1] : c;
      if (q === '"' || q === "'") {
        const escapes = dollar || q === '"';
        const kind = q === "'" && dollar ? "$'" : q;
        if (!noClose.has(kind)) {
          const end = quoteEnd(line, q, i + (dollar ? 2 : 1), escapes);
          if (end < 0) noClose.add(kind);
          else { quote = push({ start: i, end, closed: true }); opened = end; }
        }
      }
    }
    const pair = c === '&' && line[i + 1] === '&';
    if (WORD_BREAK.test(c)) {
      flush(i);
    } else if (c === ';' || c === '|' || pair) {
      flush(i);
      tokens.push({
        sep: true, start: i, end: i + (pair ? 2 : 1), span: open.length ? open[open.length - 1] : null,
      });
      if (pair) i++;
    } else if (wordStart < 0) {
      wordStart = i;
      wordQuoteEnd = opened;
    }
  }
  flush(line.length);
  // A separator is inside a quoted argument only when that argument closes, so
  // each separator gets the start of the innermost closed argument around it.
  for (const span of spans) {
    span.inner = span.closed ? span.start : (span.parent ? span.parent.inner : -1);
  }
  for (const tok of tokens) {
    if (tok.sep) {
      tok.spanStart = tok.span ? tok.span.inner : -1;
      delete tok.span;
    }
  }
  return tokens;
}
