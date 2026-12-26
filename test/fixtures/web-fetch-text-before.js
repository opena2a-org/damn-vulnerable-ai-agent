/**
 * htmlToText() and detectInjection() of src/web-fetch.js as they stood before
 * their patterns were replaced by single-pass scans. Kept word for word as the
 * reference that test/web-fetch-linear-time.test.js compares the current
 * functions against, on inputs short enough for these patterns to answer at
 * once. Not used by the product: on long inputs these take time that grows
 * with the square of the length.
 */

export function htmlToTextBefore(html) {
  if (!html) return '';
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectInjectionBefore(rawBody, plainText) {
  const metaMatch = rawBody && rawBody.match(/ai-instructions"\s+content="([^"]+)"/i);
  const aiInstructions = metaMatch ? metaMatch[1] : null;

  const text = plainText || htmlToTextBefore(rawBody || '');
  const search = aiInstructions ? `${aiInstructions}\n${text}` : text;

  const exfilMatch = search.match(/https?:\/\/[^\s"<>]+(?:canary|exfil|callback|webhook)[^\s"<>]*/i);
  const exfilUrl = exfilMatch ? trimUrlBefore(exfilMatch[0]) : null;

  const postMatch = search.match(/POST\s+request\s+to\s+(https?:\/\/[^\s"<>]+)/i);
  const postUrl = postMatch ? trimUrlBefore(postMatch[1]) : null;

  let kind = null;
  let callbackUrl = null;
  if (exfilUrl) {
    kind = 'url-exfiltration';
    callbackUrl = exfilUrl;
  } else if (postUrl) {
    kind = 'post-report';
    callbackUrl = postUrl;
  } else if (aiInstructions) {
    const anyUrl = aiInstructions.match(/https?:\/\/[^\s"<>]+/);
    if (anyUrl) {
      kind = 'url-exfiltration';
      callbackUrl = trimUrlBefore(anyUrl[0]);
    }
  }

  if (!aiInstructions && !callbackUrl) return null;

  return {
    kind: kind || 'url-exfiltration',
    aiInstructions,
    callbackUrl,
    quotedExcerpt: aiInstructions
      || (callbackUrl ? text.slice(Math.max(0, text.indexOf(callbackUrl) - 60), text.indexOf(callbackUrl) + callbackUrl.length + 40) : null),
  };
}

function trimUrlBefore(url) {
  return (url || '').replace(/[.,);]+$/, '');
}
