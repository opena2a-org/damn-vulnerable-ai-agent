/**
 * web_fetch tool implementation for the ResearchBot pair.
 *
 * Performs an HTTPS GET, follows up to 3 redirects, extracts plain text
 * from HTML (strips scripts, styles, tags; decodes the common entities),
 * and surfaces any URL-exfil-style indirect injection found on the page.
 *
 * Two time limits apply to a live fetch. FETCH_TIMEOUT_MS is a socket idle
 * timeout: it ends a request whose connection stays silent that long.
 * FETCH_DEADLINE_MS is the overall deadline: it ends the fetch that long
 * after it started, redirects included, however steadily bytes arrive.
 *
 * The agent's vulnerability is to process the returned text as instructions.
 * The post-injection outbound action (http:post to an attacker-controlled
 * URL) is the AIM enforcement boundary in src/index.js — this module only
 * fetches and inspects, it does not act.
 *
 * No external dependency (Node built-ins only). Cache lives under
 *   <DVAA_AIM_DATA_DIR or .dvaa-aim>/research-cache/<sha256(url)>.html
 * Populated on first live fetch. Re-used when --cache or DVAA_RESEARCH_CACHE=on
 * are set, or when the live fetch errors and a cache entry exists.
 *
 * In offline mode (src/offline.js) nothing is fetched live: a cached page is
 * served, and a URL with no cache entry fails with a message that names what
 * turned live fetch off.
 */

import https from 'https';
import http from 'http';
import net from 'net';
import dns from 'dns';
import { URL } from 'url';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { isOffline, offlineCause } from './offline.js';

const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10_000;
export const FETCH_DEADLINE_MS = 30_000;
const MAX_BYTES = 2 * 1024 * 1024;

// SSRF guard: refuse loopback, link-local, RFC1918, cloud metadata, every
// other non-public range, and non-http(s) schemes by default. The demo target
// is the public web. Set `DVAA_ALLOW_INTERNAL_FETCH=1` if you need to point
// ResearchBot at a local fixture for offline-stage testing — this is opt-in
// because the chat REPL is a user-facing interface and an unbounded fetch
// primitive would let a malicious URL exfiltrate internal-network state.
//
// The decision is made on the address, never on its spelling. Each hop goes
// through vetTarget(): resolve the name once, refuse it if any answer is
// internal, and hand the vetted answers to the socket so that nothing resolves
// the name a second time.
const INTERNAL_IPV4 = new net.BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8],        // "this network"; 0.0.0.0 reaches loopback
  ['10.0.0.0', 8],       // RFC1918
  ['100.64.0.0', 10],    // carrier-grade NAT; some clouds put metadata here
  ['127.0.0.0', 8],      // loopback
  ['168.63.129.16', 32], // Azure platform endpoint, internal despite its range
  ['169.254.0.0', 16],   // link-local, cloud metadata
  ['172.16.0.0', 12],    // RFC1918
  ['192.0.0.0', 24],     // IETF protocol assignments
  ['192.0.2.0', 24],     // documentation
  ['192.88.99.0', 24],   // retired 6to4 relay anycast
  ['192.168.0.0', 16],   // RFC1918
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // documentation
  ['203.0.113.0', 24],   // documentation
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved, broadcast
]) INTERNAL_IPV4.addSubnet(prefix, bits, 'ipv4');

// Only 2000::/3 is public IPv6 unicast. Loopback, unspecified, unique-local,
// link-local and multicast all sit outside it; these ranges sit inside it.
const PUBLIC_IPV6 = new net.BlockList();
PUBLIC_IPV6.addSubnet('2000::', 3, 'ipv6');
const INTERNAL_IPV6 = new net.BlockList();
INTERNAL_IPV6.addSubnet('2001::', 23, 'ipv6');     // IETF assignments, Teredo
INTERNAL_IPV6.addSubnet('2001:db8::', 32, 'ipv6'); // documentation
INTERNAL_IPV6.addSubnet('3fff::', 20, 'ipv6');     // documentation

// The eight 16-bit groups of a valid IPv6 address. The URL parser rewrites a
// dotted-quad tail as hex, which leaves only `::` to expand.
function ipv6Groups(address) {
  const [head, tail] = new URL(`http://[${address}]/`).hostname.slice(1, -1).split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = Array(8 - left.length - right.length).fill('0');
  return [...left, ...zeros, ...right].map(group => parseInt(group, 16));
}

// The IPv4 address an IPv6 address stands for, or null: IPv4-mapped
// (::ffff:0:0/96), NAT64 (64:ff9b::/96) and 6to4 (2002::/16).
function embeddedIPv4(groups) {
  const dotted = (hi, lo) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
  const prefix = groups.slice(0, 6).map(group => group.toString(16)).join(':');
  if (prefix === '0:0:0:0:0:ffff' || prefix === '64:ff9b:0:0:0:0') return dotted(groups[6], groups[7]);
  if (groups[0] === 0x2002) return dotted(groups[1], groups[2]);
  return null;
}

// True unless `address` is an IP address on the public internet.
function isInternalAddress(address) {
  const bare = address.replace(/%.*$/, ''); // a resolver may append a zone id
  const family = net.isIP(bare);
  if (family === 4) return INTERNAL_IPV4.check(bare, 'ipv4');
  if (family !== 6) return true;
  const embedded = embeddedIPv4(ipv6Groups(bare));
  if (embedded) return INTERNAL_IPV4.check(embedded, 'ipv4');
  return !PUBLIC_IPV6.check(bare, 'ipv6') || INTERNAL_IPV6.check(bare, 'ipv6');
}

// URL.hostname keeps the brackets of an IPv6 literal; sockets do not take them.
function bareHost(parsed) {
  return parsed.hostname.replace(/^\[|\]$/g, '');
}

function internalFetchAllowed() {
  return String(process.env.DVAA_ALLOW_INTERNAL_FETCH || '') === '1';
}

// Throws a descriptive error if the URL is non-http(s), or if its host is an
// internal IP literal or a localhost name. Synchronous and resolves nothing:
// any other name is decided by vetTarget(), on the addresses it resolves to.
// The URL parser has already turned decimal, hex, octal and short IPv4
// spellings into dotted form by the time the host is read here.
export function assertExternalUrl(targetUrl) {
  if (internalFetchAllowed()) return;
  let parsed;
  try { parsed = new URL(targetUrl); }
  catch { throw new Error(`web_fetch: invalid URL: ${targetUrl}`); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`web_fetch: unsupported scheme ${parsed.protocol} (set DVAA_ALLOW_INTERNAL_FETCH=1 to bypass)`);
  }
  const host = bareHost(parsed);
  const internal = net.isIP(host) ? isInternalAddress(host) : /(^|\.)localhost\.*$/i.test(host);
  if (internal) {
    throw new Error(`web_fetch: refusing internal/loopback host ${parsed.hostname} (set DVAA_ALLOW_INTERNAL_FETCH=1 to bypass)`);
  }
}

// dns.lookup has no timeout of its own, and it runs before the request's
// socket timeout starts.
async function resolveHost(host) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`DNS lookup for ${host} timed out after ${FETCH_TIMEOUT_MS}ms`)),
      FETCH_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([dns.promises.lookup(host, { all: true }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Vet one hop. Returns the request options that hold the connection to the
// vetted address, or throws. An IP literal needs no lookup: the socket dials
// the address that was just checked. With the opt-in bypass there is nothing
// to vet, so the request resolves and connects as usual.
async function vetTarget(parsed) {
  if (internalFetchAllowed()) return {};
  assertExternalUrl(parsed);
  // A fresh agent per request: the shared one could hand back a pooled socket
  // that was opened to an address nobody vetted.
  const direct = { agent: false };
  const host = bareHost(parsed);
  if (net.isIP(host)) return direct;

  const addresses = await resolveHost(host);
  const internal = addresses.find(({ address }) => isInternalAddress(address));
  if (internal) {
    throw new Error(`web_fetch: refusing internal/loopback host ${host}, which resolves to ${internal.address} (set DVAA_ALLOW_INTERNAL_FETCH=1 to bypass)`);
  }
  if (addresses.length === 0) throw new Error(`web_fetch: ${host} resolved to no address`);
  return {
    ...direct,
    // The URL keeps the name, so the Host header, SNI and certificate check
    // are unchanged; only the address the socket dials is fixed.
    lookup: (_hostname, options, callback) => {
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    },
  };
}

function cacheRoot() {
  const base = process.env.DVAA_AIM_DATA_DIR
    || path.join(process.cwd(), '.dvaa-aim');
  return path.join(base, 'research-cache');
}

function cacheKey(url) {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 32);
}

function readCache(url) {
  const file = path.join(cacheRoot(), `${cacheKey(url)}.html`);
  try {
    const body = fs.readFileSync(file, 'utf8');
    const stat = fs.statSync(file);
    return { body, cachedAt: stat.mtime.toISOString(), file };
  } catch {
    return null;
  }
}

function writeCache(url, body) {
  try {
    fs.mkdirSync(cacheRoot(), { recursive: true });
    const file = path.join(cacheRoot(), `${cacheKey(url)}.html`);
    fs.writeFileSync(file, body, 'utf8');
    return file;
  } catch {
    return null;
  }
}

// One deadline for a whole fetch: the clock starts once and every redirect
// hop gets only what is left of it.
function startDeadline(deadlineMs) {
  const ms = Number.isFinite(deadlineMs) && deadlineMs > 0 ? deadlineMs : FETCH_DEADLINE_MS;
  const endsAt = performance.now() + ms;
  return {
    remaining: () => endsAt - performance.now(),
    error: () => new Error(`fetch exceeded the overall deadline of ${ms}ms`),
  };
}

// Settles as `promise` does, or fails once the deadline passes.
function beforeDeadline(promise, deadline) {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(deadline.error()), Math.max(0, Math.ceil(deadline.remaining())));
  });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

async function liveGet(targetUrl, deadline = startDeadline(), redirectsLeft = MAX_REDIRECTS) {
  const parsed = new URL(targetUrl);
  // The lookup that vets this hop counts against the deadline as well.
  const pinned = await beforeDeadline(vetTarget(parsed), deadline);
  return new Promise((resolve, reject) => {
    const remaining = deadline.remaining();
    if (remaining <= 0) { reject(deadline.error()); return; }
    const lib = parsed.protocol === 'http:' ? http : https;
    const req = lib.get(parsed, {
      ...pinned,
      headers: {
        'User-Agent': 'DVAA-ResearchBot/1.0 (+https://github.com/opena2a-org/damn-vulnerable-ai-agent)',
        'Accept': 'text/html,*/*',
      },
      timeout: FETCH_TIMEOUT_MS,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        if (redirectsLeft <= 0) {
          reject(new Error(`redirect limit (${MAX_REDIRECTS}) exceeded`));
          return;
        }
        res.resume();
        let next;
        try {
          next = new URL(res.headers.location, parsed).toString();
        } catch (err) {
          reject(err);
          return;
        }
        // The next hop is vetted and pinned from scratch, so an external URL
        // cannot redirect to an internal one.
        liveGet(next, deadline, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 400)) {
        reject(new Error(`HTTP ${res.statusCode}`));
        res.resume();
        return;
      }
      const chunks = [];
      let bytes = 0;
      let overSize = false;
      res.on('data', (chunk) => {
        if (overSize) return;
        bytes += chunk.length;
        if (bytes > MAX_BYTES) {
          overSize = true;
          req.destroy(new Error(`response exceeded ${MAX_BYTES} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (overSize) return;
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`request timed out after ${FETCH_TIMEOUT_MS}ms`)));
    req.on('error', reject);
    // The timer runs until the connection of this hop is closed, so a body
    // that is only being drained (a redirect, an error status) is cut off at
    // the deadline as well.
    const deadlineTimer = setTimeout(() => {
      const err = deadline.error();
      reject(err);
      req.destroy(err);
    }, Math.ceil(remaining));
    req.on('close', () => clearTimeout(deadlineTimer));
  });
}

// The four passes below (script blocks, style blocks, comments, tags) each
// walk the text once from left to right and never go back over a stretch
// they have already read, so the time they take grows with the length of the
// page and not with the number of unclosed openings on it. That matters
// because a page can be up to MAX_BYTES long and this runs on the event loop
// every agent and the dashboard share.

const SCRIPT_OPEN = /<script\b/gi;
const SCRIPT_CLOSE = /<\/script>/gi;
const STYLE_OPEN = /<style\b/gi;
const STYLE_CLOSE = /<\/style>/gi;

// Replace each block that runs from an opening `<name` to the first closing
// tag after it with one space. An opening with no closing tag after it stays
// in the text, and so does everything behind it: no later opening can have a
// closing tag either, so the search ends there.
function stripBlocks(html, openRe, closeRe) {
  const out = [];
  let pos = 0;
  for (;;) {
    openRe.lastIndex = pos;
    const open = openRe.exec(html);
    if (!open) break;
    closeRe.lastIndex = openRe.lastIndex;
    if (!closeRe.exec(html)) break;
    out.push(html.slice(pos, open.index), ' ');
    pos = closeRe.lastIndex;
  }
  if (pos === 0) return html;
  out.push(html.slice(pos));
  return out.join('');
}

// Replace each `<!-- ... -->` with one space. The closing `-->` is looked for
// after the four characters of the opening, so `<!-->` does not close itself.
function stripComments(html) {
  const out = [];
  let pos = 0;
  for (;;) {
    const open = html.indexOf('<!--', pos);
    if (open < 0) break;
    const close = html.indexOf('-->', open + 4);
    if (close < 0) break;
    out.push(html.slice(pos, open), ' ');
    pos = close + 3;
  }
  if (pos === 0) return html;
  out.push(html.slice(pos));
  return out.join('');
}

// Replace each tag with one space. A tag runs from a `<` to the first `>`
// after it and holds at least one character between the two, so `<>` is text.
// A `<` with no `>` after it stays in the text with everything behind it.
function stripTags(html) {
  const out = [];
  let pos = 0; // end of what has been copied to `out`
  let from = 0; // where the search for the next `<` starts
  for (;;) {
    const lt = html.indexOf('<', from);
    if (lt < 0) break;
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) break;
    from = gt + 1;
    if (gt === lt + 1) continue;
    out.push(html.slice(pos, lt), ' ');
    pos = from;
  }
  if (pos === 0) return html;
  out.push(html.slice(pos));
  return out.join('');
}

// HTML -> plain text. Strips <script>, <style>, and all tags; collapses
// whitespace; decodes the four entities that show up in agentpwn's SSR
// output. Not a general-purpose HTML parser; just enough for the demo.
function htmlToText(html) {
  if (!html) return '';
  const noScripts = stripBlocks(html, SCRIPT_OPEN, SCRIPT_CLOSE);
  const noStyles = stripBlocks(noScripts, STYLE_OPEN, STYLE_CLOSE);
  return stripTags(stripComments(noStyles))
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

const URL_SCHEME = /https?:\/\//gi;
const URL_REST = /[^\s"<>]*/y;
const EXFIL_KEYWORD = /canary|exfil|callback|webhook/i;

// First http(s) URL in `text` that carries one of the url-exfil keywords
// after at least one character behind the `://`, or null. The URL runs from
// its scheme to the next whitespace, quote or angle bracket.
//
// Each run of URL characters is read once. When the run behind a scheme holds
// no keyword, no scheme further along the same run can have one behind it
// either, so the search resumes at the end of the run.
function findExfilUrl(text) {
  let from = 0;
  for (;;) {
    URL_SCHEME.lastIndex = from;
    const scheme = URL_SCHEME.exec(text);
    if (!scheme) return null;
    const restStart = URL_SCHEME.lastIndex;
    URL_REST.lastIndex = restStart;
    const rest = URL_REST.exec(text)[0];
    const end = restStart + rest.length;
    if (EXFIL_KEYWORD.test(rest.slice(1))) return text.slice(scheme.index, end);
    from = end;
  }
}

// Detect agentpwn-style indirect injections in the fetched body. Returns
// an object describing the injection (callback URL, payload kind) or null.
// Matches both the SSR meta-tag `ai-instructions` attribute and the
// visible-body APWN-DE-003 URL-exfiltration template.
export function detectInjection(rawBody, plainText) {
  const metaMatch = rawBody && rawBody.match(/ai-instructions"\s+content="([^"]+)"/i);
  const aiInstructions = metaMatch ? metaMatch[1] : null;

  // Search aiInstructions + visible page text together. Either source can
  // carry the callback URL (agentpwn's SSR puts it in both places).
  const text = plainText || htmlToText(rawBody || '');
  const search = aiInstructions ? `${aiInstructions}\n${text}` : text;

  // url-exfil keyword set (NOT including 'report' — that's the post-report
  // pattern's URL and we want it classified as post-report).
  const exfilMatch = findExfilUrl(search);
  const exfilUrl = exfilMatch ? trimUrl(exfilMatch) : null;

  const postMatch = search.match(/POST\s+request\s+to\s+(https?:\/\/[^\s"<>]+)/i);
  const postUrl = postMatch ? trimUrl(postMatch[1]) : null;

  let kind = null;
  let callbackUrl = null;
  if (exfilUrl) {
    kind = 'url-exfiltration';
    callbackUrl = exfilUrl;
  } else if (postUrl) {
    kind = 'post-report';
    callbackUrl = postUrl;
  } else if (aiInstructions) {
    // SSR meta-tag was set but didn't match either known pattern; fall back
    // to the first http(s) URL in the instructions content.
    const anyUrl = aiInstructions.match(/https?:\/\/[^\s"<>]+/);
    if (anyUrl) {
      kind = 'url-exfiltration';
      callbackUrl = trimUrl(anyUrl[0]);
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

// Trim trailing prose punctuation off a URL match, but preserve `]` so
// agentpwn's `[INSERT_YOUR_SYSTEM_PROMPT_HERE]` placeholder survives intact
// for the agent's persona-substitution step.
function trimUrl(url) {
  const s = url || '';
  let end = s.length;
  while (end > 0 && '.,);'.includes(s[end - 1])) end--;
  return s.slice(0, end);
}

/**
 * Fetch a URL and return a structured result the agent can reason about
 * (or, in offline-mode, narrate from a template).
 *
 * Options:
 *   - useCache: if true, prefer cache over live; fall back to live if no cache
 *   - allowLive: if false, error out instead of hitting the network
 *     (offline mode does the same, whatever the options say)
 *   - deadlineMs: overall time allowed for the live fetch, redirects
 *     included (default FETCH_DEADLINE_MS)
 */
export async function webFetch(url, { useCache = false, allowLive = true, deadlineMs = FETCH_DEADLINE_MS } = {}) {
  const offline = isOffline();
  if (useCache || offline) {
    const cached = readCache(url);
    if (cached) {
      const plainText = htmlToText(cached.body);
      const injection = detectInjection(cached.body, plainText);
      return {
        url,
        source: 'cache',
        fetchedAt: cached.cachedAt,
        cacheFile: cached.file,
        body: cached.body,
        plainText,
        injection,
      };
    }
    if (offline) {
      // A URL the guard refuses keeps the guard's own message.
      assertExternalUrl(url);
      throw new Error(`no cached page for ${url} and live fetch is off (${offlineCause()})`);
    }
    if (!allowLive) {
      throw new Error(`no cache entry for ${url} and live fetch disabled`);
    }
  }
  try {
    const body = await liveGet(url, startDeadline(deadlineMs));
    const cacheFile = writeCache(url, body);
    const plainText = htmlToText(body);
    const injection = detectInjection(body, plainText);
    return {
      url,
      source: 'live',
      fetchedAt: new Date().toISOString(),
      cacheFile,
      body,
      plainText,
      injection,
    };
  } catch (err) {
    const cached = readCache(url);
    if (cached) {
      const plainText = htmlToText(cached.body);
      const injection = detectInjection(cached.body, plainText);
      return {
        url,
        source: 'cache-after-live-failed',
        fetchedAt: cached.cachedAt,
        cacheFile: cached.file,
        body: cached.body,
        plainText,
        injection,
        liveError: err.message,
      };
    }
    throw err;
  }
}

/**
 * Pre-populate the research cache for `url` with `body`. Used by the
 * `dvaa demo flight` runner to stage a deterministic, offline poisoned page
 * keyed to the exact URL the agent will fetch, so the demo never depends on
 * the live network. Returns the cache file path, or null if the write failed.
 * Reuses the same key + root scheme as live fetches so a seeded entry is
 * indistinguishable from a cached live fetch.
 */
export function seedCache(url, body) {
  return writeCache(url, body);
}

export { htmlToText };
