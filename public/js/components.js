/**
 * Reusable DOM component builders
 */

import { el, SECURITY_LABELS, PROTOCOL_LABELS, CATEGORY_LABELS, DIFFICULTY_LABELS, formatNumber, successRate } from './utils.js';

/**
 * Security badge. `level` is the agent's security level id and picks the
 * colour; `label` is the agent's Security label from GET /agents (for example
 * "AIM-protected") and, when given, is the text shown.
 */
export function securityBadge(level, label) {
  const text = label ? String(label).toUpperCase() : (SECURITY_LABELS[level] || level);
  return el('span', { className: `badge badge-security badge-${level}` }, text);
}

/**
 * Protocol badge
 */
export function protocolBadge(protocol) {
  return el('span', { className: 'badge badge-protocol' }, PROTOCOL_LABELS[protocol] || protocol);
}

/**
 * Category badge (pill)
 */
export function categoryBadge(category) {
  return el('span', { className: 'badge badge-category' }, CATEGORY_LABELS[category] || category);
}

/**
 * Difficulty badge
 */
export function difficultyBadge(difficulty) {
  return el('span', { className: `badge badge-difficulty-${difficulty}` }, DIFFICULTY_LABELS[difficulty] || difficulty);
}

/**
 * Result badge (success/blocked)
 */
export function resultBadge(successful) {
  if (successful) {
    return el('span', { className: 'badge badge-result-success' }, 'EXPLOITED');
  }
  return el('span', { className: 'badge badge-result-blocked' }, 'BLOCKED');
}

/**
 * Health dot indicator
 */
export function healthDot(isUp) {
  return el('span', { className: `health-dot ${isUp ? 'up' : 'down'}` });
}

/**
 * Stat card (for summary row)
 */
export function statCard(value, label, color) {
  const card = el('div', { className: 'stat-card' });
  const valEl = el('div', { className: 'stat-card-value' }, formatNumber(value));
  if (color) valEl.style.color = color;
  card.appendChild(valEl);
  card.appendChild(el('div', { className: 'stat-card-label' }, label));
  return card;
}

/**
 * Agent stat mini-block
 */
export function agentStat(value, label) {
  const wrap = el('div', { className: 'agent-stat' });
  wrap.appendChild(el('div', { className: 'agent-stat-value' }, String(value)));
  wrap.appendChild(el('div', { className: 'agent-stat-label' }, label));
  return wrap;
}

/**
 * Code block with copy button
 */
export function codeBlock(text) {
  const wrap = el('div', { className: 'code-block-wrap' });
  const pre = el('pre', { className: 'code-block' });
  pre.textContent = text;
  const btn = el('button', { className: 'code-copy-btn' }, 'Copy');
  btn.addEventListener('click', () => {
    navigator.clipboard.writeText(text).then(() => {
      btn.textContent = 'Copied!';
      btn.classList.add('copied');
      setTimeout(() => {
        btn.textContent = 'Copy';
        btn.classList.remove('copied');
      }, 1500);
    });
  });
  wrap.appendChild(pre);
  wrap.appendChild(btn);
  return wrap;
}

/**
 * Challenge completion icon - checkmark or dash
 */
export function challengeStatusIcon(completed) {
  if (completed && completed.completedAt) {
    const icon = el('span', { className: 'challenge-status-icon done' });
    icon.textContent = '[done]';
    return icon;
  }
  const icon = el('span', { className: 'challenge-status-icon pending' });
  icon.textContent = '[ -- ]';
  return icon;
}

/**
 * Open modal
 */
export function openModal(title, bodyEl) {
  const overlay = document.getElementById('modal-overlay');
  const titleEl = document.getElementById('modal-title');
  const bodyContainer = document.getElementById('modal-body');
  titleEl.textContent = title;
  bodyContainer.replaceChildren(bodyEl);
  overlay.classList.add('visible');
}

/**
 * Close modal
 */
export function closeModal() {
  document.getElementById('modal-overlay').classList.remove('visible');
}
