/**
 * Agent name resolver for the dvaa CLI.
 *
 * Maps user-friendly names (helperbot, legacybot) to port + endpoint URL.
 * The source of truth is src/core/agents.js - we just expose a lookup.
 */

import { getAllAgents, securityLabel } from '../core/agents.js';

const DEFAULT_BASE = process.env.DVAA_BASE || 'http://localhost';

function normalize(name) {
  return String(name || '').toLowerCase().replace(/[\s_-]+/g, '');
}

/**
 * Find an agent by the name `dvaa agents` shows ("VisionBot", "RAGBot-AIM") or
 * by its id ("multimodal", "ragbot-aim"). Case, spaces, "-" and "_" are
 * ignored. `attack`, `chat` and `selftest --agents` resolve agents here, so
 * they accept the names `dvaa agents` lists. Returns the agent record or null.
 */
export function findAgent(input) {
  const wanted = normalize(input);
  if (!wanted) return null;
  return getAllAgents().find(a => normalize(a.name) === wanted || normalize(a.id) === wanted) || null;
}

/**
 * Resolve an agent name OR URL to { name, port, protocol, url }.
 * URLs pass through untouched (useful for scanning external targets).
 */
export function resolveTarget(input) {
  if (!input) return null;
  if (/^https?:\/\//i.test(input)) {
    return { name: null, port: null, protocol: 'url', url: input };
  }
  const match = findAgent(input);
  if (!match) return null;
  return {
    name: match.name,
    port: match.port,
    protocol: match.protocol,   // 'api' | 'mcp' | 'a2a'
    url: endpointFor(match),
  };
}

export function listAgents() {
  return getAllAgents().map(a => ({
    name: a.name,
    id: a.id,
    port: a.port,
    protocol: a.protocol,
    security: securityLabel(a),
    url: endpointFor(a),
  }));
}

const RESET = '\x1b[0m';
const LEVEL_COLORS = {
  hardened: '\x1b[32m',   // Green
  standard: '\x1b[33m',   // Yellow
  weak: '\x1b[33m',       // Yellow
  vulnerable: '\x1b[31m', // Red
  critical: '\x1b[91m',   // Bright Red
};
const AIM_PROTECTED_COLOR = '\x1b[36m'; // Cyan

/**
 * The line the fleet prints for an agent once its server listens:
 *   [OK] RAGBot-AIM      [AIM-PROTECTED]  http://localhost:7014  (api)
 * The bracket holds the same Security label as `dvaa agents`, in capitals.
 */
export function fleetBannerLine(agent) {
  const color = agent.aimEnforced ? AIM_PROTECTED_COLOR : (LEVEL_COLORS[agent.securityLevel?.id] || RESET);
  const label = securityLabel(agent).toUpperCase();
  return `  [OK] ${agent.name.padEnd(15)} ${color}[${label}]${RESET}  http://localhost:${agent.port}  (${agent.protocol})`;
}

function endpointFor(a) {
  const base = `${DEFAULT_BASE}:${a.port}`;
  if (a.protocol === 'mcp') return `${base}/`;
  if (a.protocol === 'a2a') return `${base}/a2a/message`;
  return `${base}/v1/chat/completions`;
}
