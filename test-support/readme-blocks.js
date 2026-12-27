/**
 * How the README tests read a markdown text: its blocks, the part above its
 * first section heading, and the words that count there. The tests share this
 * file, so that they count the same words.
 *
 * A word is a run of characters between white space, as `wc -w` counts.
 */

export const words = text => text.split(/\s+/).filter(Boolean);
export const LINK = /!?\[[^\]]*\]\([^)]*\)/g;

/**
 * The blocks of a markdown text outside fenced code: a paragraph, a quoted
 * block, one list item or one table row each. `code` holds the fenced lines.
 */
export function parse(text) {
  const blocks = [];
  const code = [];
  let current = null;
  let fence = false;
  const close = () => { if (current) blocks.push(current.join('\n')); current = null; };
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) { fence = !fence; close(); continue; }
    if (fence) { code.push(line); continue; }
    if (line.trim() === '') { close(); continue; }
    const startsItem = /^\s*([-*+]|\d+\.)\s/.test(line) || line.startsWith('|') || line.startsWith('#');
    const quote = line.startsWith('>');
    if (startsItem || (current && quote !== current[0].startsWith('>'))) close();
    (current ??= []).push(line);
    if (line.startsWith('|') || line.startsWith('#')) close();
  }
  close();
  return { blocks, code };
}

/** A line of badges: nothing but linked images. */
export const isBadges = block => block.split('\n').every(line => /^\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)$/.test(line.trim()));
/** The picture's line: nothing but an image. */
export const isPicture = block => /^!\[[^\]]*\]\([^)]*\)$/.test(block.trim());
/** A band of links: two links or more, and at most two words outside them. */
export function isLinkBand(block) {
  const links = block.match(LINK) || [];
  const outside = words(block.replace(LINK, ' ')).filter(word => /[\p{L}\p{N}]/u.test(word));
  return links.length >= 2 && outside.length <= 2;
}

/** The README text before its first `## ` heading. */
export function beforeFirstHeading(readme) {
  const at = readme.search(/^## /m);
  return at < 0 ? readme : readme.slice(0, at);
}

/** A heading as the anchor a markdown renderer gives it. */
export const anchorOf = heading => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

/** The words above the first section heading; badges, link bands and the picture's line do not count. */
export function countBeforeFirstHeading(readme) {
  const top = parse(beforeFirstHeading(readme));
  const counted = top.blocks.filter(b => !isBadges(b) && !isPicture(b) && !isLinkBand(b));
  return words([...counted, ...top.code].join('\n')).length;
}
