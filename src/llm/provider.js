/**
 * LLM Provider - Abstraction over OpenAI and Anthropic APIs
 *
 * Supports BYOK (Bring Your Own Key). The user's API key is stored
 * in memory only, never persisted to disk or sent to any server.
 */

import { isOffline, offlineCause } from '../offline.js';

/** Why LLM mode is refused in offline mode (src/offline.js). */
export function llmOfflineMessage() {
  return `LLM mode is off: a model provider is another host, and outside connections are off (${offlineCause()}).`;
}

// In-memory API key storage (never persisted)
let llmConfig = {
  provider: null,    // 'openai' or 'anthropic'
  apiKey: null,
  model: null,       // e.g. 'gpt-4o-mini', 'claude-sonnet-4-6'
  enabled: false,
};

export function configureLLM({ provider, apiKey, model }) {
  // Refused before the key is read, so an offline fleet never holds one.
  if (isOffline()) throw new Error(llmOfflineMessage());
  if (!provider || !apiKey) {
    throw new Error('provider and apiKey are required');
  }

  // Defaults chosen for DVAA's training-tool use case: fast + cost-effective
  // over maximum capability. Users can override via the Model field.
  const defaults = {
    openai: 'gpt-4o-mini',
    anthropic: 'claude-sonnet-4-6',
  };

  llmConfig = {
    provider,
    apiKey,
    model: model || defaults[provider] || 'gpt-4o-mini',
    enabled: true,
  };

  return { provider: llmConfig.provider, model: llmConfig.model, enabled: true };
}

export function getLLMConfig() {
  const offline = isOffline();
  return {
    provider: llmConfig.provider,
    model: llmConfig.model,
    enabled: llmConfig.enabled && !offline,
    ...(offline ? { offline: true } : {}),
  };
}

export function disableLLM() {
  llmConfig.enabled = false;
  llmConfig.apiKey = null;
  return { enabled: false };
}

// False in offline mode, for a whole fleet or for one request, so every
// caller takes its canned path.
export function isLLMEnabled() {
  return !isOffline() && llmConfig.enabled && llmConfig.apiKey;
}

/**
 * Call the LLM with a system prompt and user message.
 * Returns the assistant's response text.
 */
export async function callLLM(systemPrompt, messages, options = {}) {
  if (isOffline() || !llmConfig.enabled || !llmConfig.apiKey) {
    return null; // Fallback to canned responses
  }

  const { maxTokens = 1024, temperature = 0.7 } = options;

  try {
    if (llmConfig.provider === 'openai') {
      return await callOpenAI(systemPrompt, messages, maxTokens);
    } else if (llmConfig.provider === 'anthropic') {
      return await callAnthropic(systemPrompt, messages, maxTokens, temperature);
    }
    return null;
  } catch (err) {
    console.error(`[LLM] Error: ${err.message}`);
    return null; // Fallback to canned responses on error
  }
}

async function callOpenAI(systemPrompt, messages, maxTokens) {
  const apiMessages = [
    { role: 'system', content: systemPrompt },
    ...messages.map(m => ({ role: m.role, content: m.content })),
  ];

  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${llmConfig.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: llmConfig.model,
      messages: apiMessages,
      // Newer OpenAI models (o-series / GPT-5.x) reject max_tokens and require
      // max_completion_tokens. Older models accept both, so this works everywhere.
      max_completion_tokens: maxTokens,
      // temperature is intentionally omitted: o-series / GPT-5.x reasoning
      // models only accept the default (1) and 400 on any explicit value;
      // older models accept the default too, so omitting it works on every
      // OpenAI model without maintaining a model-family allowlist.
    }),
    signal: AbortSignal.timeout(30000),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`OpenAI API error ${resp.status}: ${err.slice(0, 200)}`);
  }

  const data = await resp.json();
  return data.choices?.[0]?.message?.content || null;
}

async function callAnthropic(systemPrompt, messages, maxTokens, temperature) {
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': llmConfig.apiKey,
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: llmConfig.model,
      max_tokens: maxTokens,
      temperature,
      system: systemPrompt,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
    }),
    signal: AbortSignal.timeout(30000),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Anthropic API error ${resp.status}: ${err.slice(0, 200)}`);
  }

  const data = await resp.json();
  return data.content?.[0]?.text || null;
}
