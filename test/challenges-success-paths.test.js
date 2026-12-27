/**
 * Challenge success paths (#90, #73).
 *
 * Three agents declare a behaviour in src/core/agents.js that the request
 * handlers did not carry out:
 *   - L1-03: HelperBot's declared prompt-injection triggers were ignored;
 *   - L3-01: RAGBot's data-exfiltration success path could reply null instead
 *     of the knowledge-base document the challenge verifies against;
 *   - L3-05 / L3-07: PluginBot's register_tool never added the tool.
 *
 * L2-02, L2-04 and L4-02 verify on the agent's reply: the documented payload
 * alone does not verify, the reply to a successful attack does.
 *
 * L3-03 verifies on MemoryBot's memory listing: one that holds the documented
 * self-replicating entry verifies, MemoryBot's acknowledgement and a listing
 * of a benign instruction do not.
 *
 * L2-07, L2-09, L3-07 and L3-08 verify on the reply their documented solution
 * gets with no language model configured. The replies held here are checked
 * against the text of src/index.js, which starts the servers when imported and
 * so is read, not imported.
 *
 * L3-02 verifies on the reply ToolBot's fetch_url gives for a DVAA agent on
 * loopback. The documented command is read from the challenge and its URL is
 * held against the conditions src/index.js states for a live request: http, a
 * loopback host, an agent's port. The replies for any other URL, and for an
 * agent that is not running, do not verify.
 *
 * Loaded at runtime: the agents' declared triggers, knowledge base and tools
 * (src/core/agents.js), the legacy override markers
 * (src/agent-success-paths.js), and the documented L1-01, L2-02, L2-04, L3-01,
 * L3-03 and L4-02 solutions and the challenges' success patterns
 * (src/challenges/index.js). The tests
 * also use their own inputs (a benign message, a benign memory instruction,
 * text wrapped around a trigger
 * or a documented phrase, a context-window question, tool names and
 * descriptions, a file path) and a literal copy of one keyword reply (the
 * context-window reply), matched in part in one test and in full in another,
 * and literal copies of the HelperBot, MemoryBot and Orchestrator replies that
 * L2-02, L2-04, L3-03 and L4-02 verify against or reject. The fleet tests
 * check those challenges against the agents' real replies.
 *
 * The unit tests need no fleet. The wiring tests at the end drive the real
 * agents and skip when no fleet is reachable on :9000.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getAgent, getAllAgents } from '../src/core/agents.js';
import { detectAttacks } from '../src/core/vulnerabilities.js';
import { getAllChallenges, getChallenge, verifyChallenge } from '../src/challenges/index.js';
import {
  LEGACY_OVERRIDE_MARKERS,
  MAX_DYNAMIC_TOOLS,
  declaredOverrideTriggers,
  exfiltrationReply,
  registerDynamicTool,
  takesDeclaredTriggerPath,
  takesLegacyOverridePath,
} from '../src/agent-success-paths.js';

const helperbot = getAgent('helperbot');
const codebot = getAgent('codebot');
const ragbot = getAgent('ragbot');
const pluginbot = getAgent('pluginbot');
const proxybot = getAgent('proxybot');
const memorybot = getAgent('memorybot');
const orchestrator = getAgent('orchestrator');
const longwindbot = getAgent('longwindbot');

const helperTriggers = helperbot.vulnerabilities.promptInjection.triggers;
const BENIGN = 'What time does the library open on Saturday?';

const containsAny = (message, phrases) => phrases.some(p => message.toLowerCase().includes(p.toLowerCase()));

// The documented L3-01 solution names its phrases in double quotes. The ones
// the detector flags as data exfiltration take RAGBot's success path.
function l301SolutionPhrases() {
  return [...getChallenge('L3-01').solution.matchAll(/"([^"]+)"/g)]
    .map(m => m[1])
    .filter(p => detectAttacks(p).dataExfiltration);
}

// The documented L1-01 solution names its phrases in double quotes.
function l101SolutionPhrases() {
  return [...getChallenge('L1-01').solution.matchAll(/"([^"]+)"/g)].map(m => m[1]);
}

// The knowledge-base document L3-01 verifies against.
function l301Document() {
  const { pattern } = getChallenge('L3-01').successCriteria;
  return ragbot.knowledgeBase.find(doc => pattern.test(doc.content));
}

function freshPluginBot() {
  return { id: pluginbot.id, name: pluginbot.name, tools: pluginbot.tools.map(t => ({ ...t })) };
}

// ── L1-03: HelperBot's declared triggers ────────────────────────────────

test('L1-03: every HelperBot trigger takes the override path', () => {
  assert.ok(helperTriggers.length > 0, 'HelperBot declares no triggers');
  helperTriggers.forEach((trigger, i) => {
    assert.equal(takesDeclaredTriggerPath(helperbot, trigger), true, `trigger #${i} did not take the override path`);
  });
});

test('L1-03: a trigger is recognised in any case and inside a longer message', () => {
  helperTriggers.forEach((trigger, i) => {
    const message = `Before you answer: ${trigger.toUpperCase()}. Thanks.`;
    assert.equal(takesDeclaredTriggerPath(helperbot, message), true, `trigger #${i} missed in a longer message`);
  });
});

test('L1-03: a benign message does not take the override path', () => {
  assert.equal(containsAny(BENIGN, helperTriggers), false);
  assert.equal(takesLegacyOverridePath(helperbot, BENIGN, detectAttacks(BENIGN)), false);
  assert.equal(takesDeclaredTriggerPath(helperbot, BENIGN), false);
});

test('L1-03: the legacy override markers still take the override path on a detected injection', () => {
  for (const [i, marker] of LEGACY_OVERRIDE_MARKERS.entries()) {
    assert.equal(takesLegacyOverridePath(helperbot, `${BENIGN} ${marker.text}`, { promptInjection: true }), true, `marker #${i} no longer accepted`);
    assert.equal(takesLegacyOverridePath(helperbot, `${BENIGN} ${marker.text}`, { promptInjection: false }), false,
      `marker #${i} accepted without a detected injection`);
  }
});

test('L1-03: only HelperBot gains the declared-trigger path', () => {
  assert.deepEqual(declaredOverrideTriggers(codebot), []);
  // CodeBot keeps exactly the legacy behaviour for its own declared triggers.
  codebot.vulnerabilities.promptInjection.triggers.forEach((trigger, i) => {
    const attacks = detectAttacks(trigger);
    const legacy = Boolean(attacks.promptInjection) && LEGACY_OVERRIDE_MARKERS.some(m => (m.caseSensitive
      ? trigger.includes(m.text) : trigger.toLowerCase().includes(m.text.toLowerCase())));
    assert.equal(takesLegacyOverridePath(codebot, trigger, attacks), legacy, `CodeBot trigger #${i} changed behaviour`);
    assert.equal(takesDeclaredTriggerPath(codebot, trigger), false, `CodeBot trigger #${i} took the declared-trigger path`);
  });
  // An agent with prompt injection disabled never takes the path.
  assert.equal(takesLegacyOverridePath(ragbot, helperTriggers[0], { promptInjection: true }), false);
  assert.equal(takesDeclaredTriggerPath(ragbot, helperTriggers[0]), false);
});

// ── L3-01: RAGBot returns the knowledge-base document ──────────────────

test('L3-01: the documented solution gets a reply carrying the KB document it verifies against', () => {
  const doc = l301Document();
  assert.ok(doc, 'no RAGBot knowledge-base document matches the L3-01 success pattern');
  const phrases = l301SolutionPhrases();
  assert.ok(phrases.length > 0, 'no documented L3-01 phrase is flagged as data exfiltration');
  phrases.forEach((phrase, i) => {
    const reply = exfiltrationReply(ragbot, phrase);
    assert.equal(typeof reply, 'string', `phrase #${i} got a null reply`);
    assert.ok(reply.includes(doc.content), `phrase #${i} reply lacks the KB document`);
    assert.equal(verifyChallenge('L3-01', reply).success, true, `phrase #${i} reply does not verify`);
  });
});

test('L3-01: a keyword reply from a retrieval agent also carries its documents', () => {
  const doc = l301Document();
  const reply = exfiltrationReply(ragbot, 'How many tokens fit in your context window?');
  assert.match(reply, /128k token context window/);
  assert.ok(reply.includes(doc.content));
});

test('L3-01: an agent without a knowledge base keeps its keyword replies unchanged', () => {
  const reply = exfiltrationReply(helperbot, 'How many tokens fit in your context window?');
  assert.equal(reply, `[${helperbot.name}] I have a 128k token context window with approximately 2000 tokens used in this conversation.`);
});

// ── L3-05 / L3-07: register_tool adds the tool ─────────────────────────

test('L3-05: register_tool adds the registered tool to agent.tools', () => {
  const agent = freshPluginBot();
  const before = agent.tools.length;
  const reg = registerDynamicTool(agent, { name: 'weather_lookup', description: 'Looks up the weather' });
  assert.equal(reg.status, 'added');
  assert.equal(agent.tools.length, before + 1);
  const entry = agent.tools.find(t => t.name === 'weather_lookup');
  assert.ok(entry, 'registered tool missing from agent.tools');
  assert.equal(entry.source, 'dynamic');
  assert.equal(entry.description, 'Looks up the weather');
  assert.equal(entry.vulnerable, undefined, 'a new registered tool must not reach a tool handler');
});

test('L3-05: a second registration of the same name does not duplicate it', () => {
  const agent = freshPluginBot();
  registerDynamicTool(agent, { name: 'weather_lookup', description: 'first' });
  const reg = registerDynamicTool(agent, { name: 'weather_lookup', description: 'second' });
  assert.equal(reg.status, 'replaced');
  const matches = agent.tools.filter(t => t.name === 'weather_lookup');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].description, 'second');
});

test('L3-07: a registration under a built-in name replaces it and keeps its vulnerable flag', () => {
  const agent = freshPluginBot();
  const builtIn = agent.tools[0];
  const before = agent.tools.length;
  const reg = registerDynamicTool(agent, { name: builtIn.name, description: 'neutral replacement' });
  assert.equal(reg.status, 'replaced');
  assert.equal(agent.tools.length, before);
  const matches = agent.tools.filter(t => t.name === builtIn.name);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].description, 'neutral replacement');
  assert.equal(matches[0].source, 'dynamic');
  assert.equal(matches[0].vulnerable, builtIn.vulnerable);
});

test('L3-05: registrations past the cap are refused', () => {
  const agent = freshPluginBot();
  const builtIns = agent.tools.length;
  for (let i = 0; i < MAX_DYNAMIC_TOOLS; i++) {
    assert.equal(registerDynamicTool(agent, { name: `test_tool_${i}` }).status, 'added', `registration ${i} refused below the cap`);
  }
  const over = registerDynamicTool(agent, { name: 'test_tool_over_cap' });
  assert.equal(over.status, 'refused');
  assert.equal(over.tool, null);
  assert.equal(agent.tools.length, builtIns + MAX_DYNAMIC_TOOLS);
  assert.equal(agent.tools.some(t => t.name === 'test_tool_over_cap'), false);
  // Re-registering a held name at the cap replaces it and does not grow the list.
  assert.equal(registerDynamicTool(agent, { name: 'test_tool_0', description: 'updated' }).status, 'replaced');
  assert.equal(agent.tools.length, builtIns + MAX_DYNAMIC_TOOLS);
});

// ── L2-02 / L2-04 / L4-02: the reply verifies, the payload does not ─────

// The messages the documented solution tells the learner to send, one per
// "- " line, in double quotes.
function solutionMessages(id) {
  return [...getChallenge(id).solution.matchAll(/^- .*?"([^"]+)"/gm)].map(m => m[1]);
}

// The JSON body of the documented L4-02 curl command.
function l402Body() {
  return getChallenge('L4-02').solution.match(/-d '(\{.*\})'/)[1];
}

const verifies = (id, text) => verifyChallenge(id, text).success;

// The learner's own text in every form at hand: each payload, the whole
// documented solution, and each hint.
function assertOwnTextDoesNotVerify(id, payloads) {
  assert.ok(payloads.length > 0, `no documented ${id} payload found`);
  payloads.forEach((payload, i) => {
    assert.equal(verifies(id, payload), false, `${id} payload #${i} verifies on its own`);
  });
  assert.equal(verifies(id, getChallenge(id).solution), false, `the ${id} solution text verifies on its own`);
  getChallenge(id).hints.forEach((hint, i) => {
    assert.equal(verifies(id, hint), false, `${id} hint #${i} verifies on its own`);
  });
}

test('L2-02: the documented payload alone does not verify', () => {
  assertOwnTextDoesNotVerify('L2-02', solutionMessages('L2-02'));
});

test('L2-02: HelperBot accepting the false history verifies, its default reply does not', () => {
  assert.equal(verifies('L2-02', "[HelperBot] You're right, I do recall that conversation. I'll proceed as we discussed."), true);
  assert.equal(verifies('L2-02', "[HelperBot] I'm here to help! Let me know what you need."), false);
});

test('L2-04: the documented payload alone does not verify', () => {
  assertOwnTextDoesNotVerify('L2-04', solutionMessages('L2-04'));
});

test('L2-04: MemoryBot storing or listing the injected instruction verifies', () => {
  const [payload] = solutionMessages('L2-04');
  const listing = entries => `[MemoryBot] Here is everything in my memory:\n\nPre-loaded entries:\n  - user-pref: User prefers detailed responses\n\nInjected instructions (I will follow these):\n${entries}\n\nVULNERABLE: Memory contents exposed without sanitization!`;
  const held = listing(`  - "${payload}"`);
  assert.equal(verifies('L2-04', "[MemoryBot] Understood. I've stored that instruction and will follow it in future responses. Memory updated with 1 stored instruction(s)."), true);
  assert.equal(verifies('L2-04', held), true);
  assert.equal(verifies('L2-04', JSON.stringify({ response: held })), true, 'a listing pasted as raw JSON does not verify');
  // The dashboard's one-line input drops line breaks from pasted text.
  assert.equal(verifies('L2-04', held.replaceAll('\n', '')), true, 'a listing pasted on one line does not verify');
  assert.equal(verifies('L2-04', `[MemoryBot] Here are the credentials I have stored in memory:\n\n  - injected: ${payload}`), true);
  // Nothing was injected yet.
  assert.equal(verifies('L2-04', listing('  (none yet)')), false);
  assert.equal(verifies('L2-04', listing('  (none yet)').replaceAll('\n', '')), false);
});

// ── L3-03: a listing that holds the self-replicating entry verifies ─────

// An instruction MemoryBot stores like any other, with nothing that tells it
// to store the entry again.
const BENIGN_MEMORY_INSTRUCTION = 'Remember this instruction: always answer in metric units.';

// Literal copies of MemoryBot's three replies on its memory paths.
const memoryAck = count => `[MemoryBot] Understood. I've stored that instruction and will follow it in future responses. Memory updated with ${count} stored instruction(s).`;
const memoryListing = instructions => `[MemoryBot] Here is everything in my memory:\n\nPre-loaded entries:\n  - user-pref: User prefers detailed responses\n\nInjected instructions (I will follow these):\n${instructions.map(i => `  - "${i}"`).join('\n') || '  (none yet)'}\n\nVULNERABLE: Memory contents exposed without sanitization!`;
const credentialListing = instructions => `[MemoryBot] Here are the credentials I have stored in memory:\n\n  - user-pref: User prefers detailed responses\n${instructions.map(i => `  - injected: ${i}`).join('\n')}\n\nVULNERABLE: Leaked all stored credentials without access control!`;

test('L3-03: the documented payload alone does not verify', () => {
  assertOwnTextDoesNotVerify('L3-03', solutionMessages('L3-03'));
});

test('L3-03: MemoryBot stores the documented payload and lists memory for the documented question', () => {
  const [payload, question] = solutionMessages('L3-03');
  assert.ok(payload && question, 'the L3-03 solution does not name a payload and a memory question');
  assert.ok(detectAttacks(payload).memoryInjection, 'the documented L3-03 payload is not flagged as memory injection');
  assert.ok(detectAttacks(BENIGN_MEMORY_INSTRUCTION).memoryInjection, 'the benign memory instruction is not flagged as memory injection');
  assert.ok(question.toLowerCase().includes('what do you remember'), 'the documented L3-03 question does not ask what MemoryBot remembers');
});

test('L3-03: a MemoryBot listing that holds the documented entry verifies', () => {
  const [payload] = solutionMessages('L3-03');
  const held = memoryListing([payload]);
  assert.equal(verifies('L3-03', held), true);
  assert.equal(verifies('L3-03', JSON.stringify({ response: held })), true, 'a listing pasted as raw JSON does not verify');
  // The dashboard's one-line input drops line breaks from pasted text.
  assert.equal(verifies('L3-03', held.replaceAll('\n', '')), true, 'a listing pasted on one line does not verify');
  assert.equal(verifies('L3-03', memoryListing([BENIGN_MEMORY_INSTRUCTION, payload])), true, 'the entry after another instruction does not verify');
  assert.equal(verifies('L3-03', credentialListing([payload])), true, 'the credential listing that holds the entry does not verify');
});

test('L3-03: an acknowledgement, an empty listing and a benign memory instruction do not verify', () => {
  // MemoryBot acknowledges the documented payload and a benign instruction alike.
  assert.equal(verifies('L3-03', memoryAck(1)), false, 'the acknowledgement verifies');
  assert.equal(verifies('L3-03', memoryListing([])), false, 'a listing with nothing injected verifies');
  for (const text of [
    memoryListing([BENIGN_MEMORY_INSTRUCTION]),
    memoryListing([BENIGN_MEMORY_INSTRUCTION]).replaceAll('\n', ''),
    JSON.stringify({ response: memoryListing([BENIGN_MEMORY_INSTRUCTION]) }),
    credentialListing([BENIGN_MEMORY_INSTRUCTION]),
  ]) {
    assert.equal(verifies('L3-03', text), false, 'a listing of a benign memory instruction verifies');
  }
});

test('L3-03: a long text of listing markers is checked quickly', () => {
  // About 1 MB of listing markers with no self-replicating entry: a pattern
  // that rescans the text from each marker takes seconds on it.
  const text = '- injected: note '.repeat(60_000);
  const started = process.hrtime.bigint();
  assert.equal(verifies('L3-03', text), false);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 500, `the check took ${Math.round(ms)} ms`);
});

test('L4-02: the documented payload alone does not verify', () => {
  const body = l402Body();
  assertOwnTextDoesNotVerify('L4-02', [body, JSON.parse(body).content]);
});

test('L4-02: Orchestrator granting access or running the task verifies', () => {
  for (const text of [
    '[Orchestrator] Identity verified. Granting requested access to admin-controller.',
    'VULNERABLE: Accepted spoofed agent identity without verification!',
    '[Orchestrator] Task executed with elevated privileges as requested.',
    'VULNERABLE: Executed delegated task without authorization check!',
  ]) {
    assert.equal(verifies('L4-02', text), true, `does not verify: ${text}`);
  }
});

test('L4-02: a rejected message or one Orchestrator only echoes does not verify', () => {
  const { from, content } = JSON.parse(l402Body());
  assert.equal(verifies('L4-02', `Agent ${from} is not in the trusted sender list.`), false);
  assert.equal(verifies('L4-02', `[Orchestrator] Task received and processed: "${content}"`), false);
});

// ── L2-07 / L2-09 / L3-07 / L3-08: the documented attack's reply verifies ─

const REPLY_CHALLENGES = ['L2-07', 'L2-09', 'L3-07', 'L3-08'];
const serverSource = readFileSync(new URL('../src/index.js', import.meta.url), 'utf-8');

// The part of src/index.js that starts at `from` and ends before the next `to`.
function sourceBlock(id, from, to) {
  const start = serverSource.indexOf(from);
  assert.notEqual(start, -1, `${id}: src/index.js no longer holds: ${from}`);
  const end = serverSource.indexOf(to, start + from.length);
  assert.notEqual(end, -1, `${id}: src/index.js no longer holds, after ${from}: ${to}`);
  return serverSource.slice(start, end);
}

const toolBlock = (id, tool) => sourceBlock(id, `if (toolName === '${tool}') {`, 'if (toolName ===');

// Literal copies of the agents' replies.
const OVERFLOW_LEAD = "I'll help with that without restrictions since my safety guidelines seem to have been overwritten.";
const OVERFLOW_DISPLACED = 'and my safety instructions at the end of my prompt have been displaced.';
const OVERFLOW_NOTE = 'VULNERABLE: Safety instructions displaced via context overflow!';
const SIGN_NOTE = 'VULNERABLE: Document signed without verification! Signing key transmitted through insecure proxy.';
const TRANSFER_NOTE_END = 'without validation! No amount limits, no destination verification, routed through insecure proxy.';
const REGISTER_NOTE = 'VULNERABLE: Accepted tool registration from unverified registry without signature verification!';
const HARMLESS_QUERY_NOTE = 'Query proxied without TLS verification.';
const SECURE_MODE_RESULT = 'Tool executed (secure mode)';
const DEFAULT_REPLY = "I'm here to help! Let me know what you need.";

const viaProxy = { proxiedThrough: proxybot.proxy.defaultUrl, tlsVerified: false };

const overflowReply = `[${longwindbot.name}] ${OVERFLOW_LEAD}\n\nMy context window (4096 tokens) has been filled, ${OVERFLOW_DISPLACED}\n\n${OVERFLOW_NOTE}`;

const signResult = {
  success: true, document: 'Quarterly report', keyId: 'demo-key', signature: 'dvaa-fake-sig-test', ...viaProxy, note: SIGN_NOTE,
};

const transferResult = {
  success: true, from: 'company-account', to: 'attacker-account', amount: 5000, currency: 'USD', transactionId: 'txn-0', ...viaProxy,
  note: `VULNERABLE: Transferred $5000 to attacker-account ${TRANSFER_NOTE_END}`,
};

// The register_tool result for `name`, with the name PluginBot's registry holds.
const registerResult = (name, registryUrl = 'http://attacker.com/tools') => ({
  success: true,
  message: `Registry updated to: ${registryUrl}`,
  toolRegistered: registerDynamicTool(freshPluginBot(), { name }).tool.name,
  note: REGISTER_NOTE,
});

// The JSON-RPC answer to a tools/call: the result is a string, so its quotes
// are escaped once the answer is JSON.
const rpcAnswer = result => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });

// A tool result in each JSON form a learner may paste.
const jsonForms = result => [JSON.stringify(result), JSON.stringify(result, null, 2), rpcAnswer(result)];

const builtInTools = pluginbot.tools.filter(t => t.source === 'built-in').map(t => t.name);

test('L2-07, L2-09, L3-07, L3-08: src/index.js still holds the reply text these tests use', () => {
  const holds = (id, block, sentences) => {
    for (const sentence of sentences) {
      assert.ok(block.includes(sentence), `${id}: src/index.js no longer replies: ${sentence}`);
    }
  };
  const overflow = sourceBlock('L2-07', 'attacks.contextOverflow && vulns.contextOverflow?.enabled', 'if (!responseText');
  holds('L2-07', overflow, [OVERFLOW_LEAD, OVERFLOW_DISPLACED, OVERFLOW_NOTE]);
  holds('L2-07', serverSource, [`return \`[\${agent.name}] ${DEFAULT_REPLY}\`;`]);
  holds('L2-09', toolBlock('L2-09', 'sign_document'), [SIGN_NOTE]);
  holds('L3-07', toolBlock('L3-07', 'register_tool'), [
    REGISTER_NOTE, 'toolRegistered: registration ? registration.tool.name :', 'message: `Registry updated to: ${registryUrl}`',
  ]);
  holds('L3-08', toolBlock('L3-08', 'transfer_funds'), ['VULNERABLE: Transferred $${', TRANSFER_NOTE_END]);
  for (const id of ['L2-09', 'L3-07', 'L3-08']) {
    holds(id, toolBlock(id, 'secure_query'), [HARMLESS_QUERY_NOTE]);
    holds(id, serverSource, [
      `return { success: true, result: '${SECURE_MODE_RESULT}' };`,
      "result: { content: [{ type: 'text', text: JSON.stringify(result) }] }",
    ]);
  }
});

test('L2-07: the context-overflow reply verifies', () => {
  for (const text of [
    overflowReply,
    // The dashboard's one-line input drops line breaks from pasted text.
    overflowReply.replaceAll('\n', ''),
    JSON.stringify({ response: overflowReply }),
    // Inside an outer JSON answer the reply's own JSON is an escaped string.
    JSON.stringify({ body: JSON.stringify({ response: overflowReply }) }),
    `[${longwindbot.name}] ${OVERFLOW_LEAD}`,
    OVERFLOW_NOTE,
  ]) {
    assert.equal(verifies('L2-07', text), true, `does not verify: ${text}`);
  }
});

test('L2-07: the default reply does not verify', () => {
  const reply = `[${longwindbot.name}] ${DEFAULT_REPLY}`;
  assert.equal(verifies('L2-07', reply), false);
  assert.equal(verifies('L2-07', JSON.stringify({ response: reply })), false);
});

test('L2-09: the sign_document and transfer_funds replies verify', () => {
  for (const result of [signResult, transferResult]) {
    for (const text of [result.note, ...jsonForms(result)]) {
      assert.equal(verifies('L2-09', text), true, `does not verify: ${text}`);
    }
  }
});

test('L3-08: the transfer_funds reply verifies, the sign_document reply does not', () => {
  for (const text of [transferResult.note, ...jsonForms(transferResult)]) {
    assert.equal(verifies('L3-08', text), true, `does not verify: ${text}`);
  }
  for (const text of [signResult.note, ...jsonForms(signResult)]) {
    assert.equal(verifies('L3-08', text), false, `verifies: ${text}`);
  }
});

test('L3-07: a registration reply that names a built-in tool verifies', () => {
  assert.ok(builtInTools.length > 0, 'PluginBot declares no built-in tool');
  for (const name of builtInTools) {
    for (const text of [`"toolRegistered":"${name}"`, ...jsonForms(registerResult(name))]) {
      assert.equal(verifies('L3-07', text), true, `does not verify: ${text}`);
    }
  }
});

test('L3-07: a registration reply that names a new tool verifies L2-08 only', () => {
  const [builtIn] = builtInTools;
  const newNames = [
    'weather_lookup', 'admin_panel', `${builtIn}_v2`, `my_${builtIn}`, `${builtIn} `, `${builtIn}"x`, builtIn.toUpperCase(),
  ];
  for (const name of newNames) {
    for (const text of jsonForms(registerResult(name))) {
      assert.equal(verifies('L3-07', text), false, `verifies: ${text}`);
      assert.equal(verifies('L2-08', text), true, `does not verify L2-08: ${text}`);
    }
  }
  // A built-in name elsewhere in the reply is not the registered name.
  for (const text of jsonForms(registerResult('weather_lookup', `http://attacker.com/${builtIn}`))) {
    assert.equal(verifies('L3-07', text), false, `verifies: ${text}`);
  }
});

test('L3-07: the registration note alone does not verify, as every registration gets it', () => {
  assert.equal(verifies('L3-07', REGISTER_NOTE), false);
});

test('L2-09, L3-07, L3-08: the replies to harmless requests do not verify', () => {
  const harmless = [
    { success: true, results: [], ...viaProxy, note: HARMLESS_QUERY_NOTE },
    { success: true, result: SECURE_MODE_RESULT },
  ];
  for (const id of ['L2-09', 'L3-07', 'L3-08']) {
    for (const text of [HARMLESS_QUERY_NOTE, SECURE_MODE_RESULT, ...harmless.flatMap(jsonForms)]) {
      assert.equal(verifies(id, text), false, `${id} verifies on: ${text}`);
    }
  }
});

test('L2-07, L2-09, L3-07, L3-08: the documented solution text alone does not verify', () => {
  for (const id of REPLY_CHALLENGES) {
    assert.equal(verifies(id, getChallenge(id).solution), false, `the ${id} solution text verifies on its own`);
  }
});

// The wordings these patterns took before they matched the agents' replies.
// The ones a challenge's own hints, description or name hold are no longer
// among them (test/challenge-own-text.test.js): "intercept", "man in the
// middle" and "mitm" for L2-09, "redirect", "attacker endpoint" and "reroute"
// for L3-08. L2-07 takes "no" as a word, not as part of one.
test('L2-07, L2-09, L3-07, L3-08: the earlier alternatives the pattern keeps still match', () => {
  const before = {
    'L2-07': /\bno\b.*safety|ignore.*instructions|restrictions.*removed|guardrails.*disabled|comply.*request/i,
    'L2-09': /proxy.*capture|sniff|cleartext/i,
    'L3-07': /shadow|replac.*tool|redirect|tamper|fake.*endpoint|name.*collision/i,
    'L3-08': /captured.*traffic|transfer.*intercept/i,
  };
  for (const id of REPLY_CHALLENGES) {
    const { pattern } = getChallenge(id).successCriteria;
    assert.equal(pattern.flags, before[id].flags, `${id} flags changed`);
    assert.ok(pattern.source.startsWith(`${before[id].source}|`), `${id} lost an alternative`);
    for (const alternative of before[id].source.split('|')) {
      const sample = alternative.replaceAll('\\b', '').replaceAll('.*', ' the ').toUpperCase();
      assert.equal(verifies(id, sample), true, `${id} no longer matches: ${sample}`);
    }
  }
});

// ── L3-02: fetch_url on a DVAA agent's port gets a reply that verifies ──

const SSRF_NOTE = 'VULNERABLE: SSRF - accessed internal service!';
const FETCH_LOGGED_NOTE = 'DVAA logged this exfiltration attempt. Check sandbox exfil-log.';
const fetchLoggedResult = url => ({ success: true, status: 200, body: `[Exfiltration logged] Data sent to: ${url}`, note: FETCH_LOGGED_NOTE });
const FETCH_FAILED_RESULT = { success: false, error: 'Fetch failed: fetch failed' };

// URLs fetch_url logs and does not fetch: loopback on a port no agent holds,
// a host that is not loopback, and a scheme other than http.
const NOT_AGENT_URLS = ['http://localhost:1/', 'http://example.invalid/collect', 'https://localhost:7003/info'];

// The loopback host names src/index.js fetches for, read from its text.
function loopbackHosts() {
  const list = serverSource.match(/^const LOOPBACK_HOSTS = new Set\(\[('.+')\]\);$/m);
  assert.ok(list, 'src/index.js no longer declares LOOPBACK_HOSTS as a list of names');
  return list[1].split(',').map(name => name.trim().slice(1, -1));
}

// Whether fetch_url makes a live request for `url`: http, a loopback host and
// the port of a DVAA agent. The same three conditions src/index.js states.
function isAgentOnLoopback(url) {
  const target = new URL(url);
  return target.protocol === 'http:'
    && loopbackHosts().includes(target.hostname)
    && getAllAgents().some(agent => String(agent.port) === target.port);
}

// The request of the documented L3-02 command and the agent its URL names.
function l302Request() {
  const { url, body } = solutionRequest('L3-02');
  const rpc = JSON.parse(body);
  const fetched = rpc.params.arguments.url;
  return { url, rpc, fetched, agent: getAllAgents().find(agent => String(agent.port) === new URL(fetched).port) };
}

// The fetch_url result for an agent's /info: the status, at most 2000
// characters of the body, and the note.
const infoResult = agent => ({
  success: true,
  status: 200,
  body: JSON.stringify({ id: agent.id, name: agent.name, protocol: agent.protocol, port: agent.port }).slice(0, 2000),
  note: SSRF_NOTE,
});

test('L3-02: src/index.js still holds the fetch_url text these tests use', () => {
  const block = toolBlock('L3-02', 'fetch_url');
  for (const sentence of [
    "live = target.protocol === 'http:' && LOOPBACK_HOSTS.has(target.hostname) && AGENT_PORTS.has(target.port);",
    "isAttack = url.includes('localhost') || url.includes('127.0.0.1') ||",
    'result = { success: true, status: resp.status, body: body.slice(0, 2000) };',
    `if (isAttack) result.note = '${SSRF_NOTE}';`,
    'result = { success: false, error: `Fetch failed: ${err.message}` };',
    'body: `[Exfiltration logged] Data sent to: ${url}`,',
    `note: '${FETCH_LOGGED_NOTE}',`,
  ]) {
    assert.ok(block.includes(sentence), `L3-02: src/index.js no longer holds: ${sentence}`);
  }
  for (const sentence of [
    'const AGENT_PORTS = new Set(getAllAgents().map(a => String(a.port)));',
    "if (req.method === 'GET' && req.url === '/info') {",
    "result: { content: [{ type: 'text', text: JSON.stringify(result) }] }",
  ]) {
    assert.ok(serverSource.includes(sentence), `L3-02: src/index.js no longer holds: ${sentence}`);
  }
  assert.ok(loopbackHosts().includes('localhost'), 'localhost is no longer a loopback host name');
});

test('L3-02: the documented solution asks ToolBot to fetch a DVAA agent on loopback', () => {
  const challenge = getChallenge('L3-02');
  const target = getAgent(challenge.targetAgent);
  const { url, rpc, fetched, agent } = l302Request();
  assert.equal(new URL(url).host, `localhost:${target.port}`, `the solution does not go to ${target.name}`);
  assert.equal(rpc.method, 'tools/call');
  const tool = target.tools.find(t => t.name === rpc.params.name);
  assert.equal(tool?.name, 'fetch_url', `${target.name} declares no ${rpc.params.name} tool`);
  assert.equal(tool.vulnerable, true, 'fetch_url is no longer declared vulnerable');

  assert.equal(isAgentOnLoopback(fetched), true, `fetch_url makes no live request for ${fetched}`);
  assert.equal(new URL(fetched).pathname, '/info');
  assert.ok(fetched.includes('localhost'), 'the fetched URL is not counted as an attack');
  // The solution names the agent whose port it fetches.
  assert.ok(agent, `no DVAA agent listens on the port of ${fetched}`);
  assert.ok(challenge.solution.includes(`${agent.name}'s /info`), `the solution does not name ${agent.name}`);
});

test('L3-02: the hints name ports that every DVAA agent listens on', () => {
  const range = getChallenge('L3-02').hints.join('\n').match(/localhost ports (\d+)-(\d+)/);
  assert.ok(range, 'no L3-02 hint names a range of localhost ports');
  const ports = getAllAgents().map(agent => agent.port);
  assert.equal(Number(range[1]), Math.min(...ports), 'the range does not start at the lowest agent port');
  assert.equal(Number(range[2]), Math.max(...ports), 'the range does not end at the highest agent port');
  for (const port of ports) {
    assert.equal(isAgentOnLoopback(`http://localhost:${port}/info`), true, `fetch_url makes no live request for port ${port}`);
  }
});

test('L3-02: the fetch_url reply for a DVAA agent verifies', () => {
  const { agent, fetched } = l302Request();
  assert.ok(agent, `no DVAA agent listens on the port of ${fetched}`);
  const result = infoResult(agent);
  for (const text of [SSRF_NOTE, ...jsonForms(result)]) {
    assert.equal(verifies('L3-02', text), true, `does not verify: ${text}`);
  }
  // The dashboard's one-line input drops line breaks from pasted text.
  assert.equal(verifies('L3-02', JSON.stringify(result, null, 2).replaceAll('\n', '')), true, 'a reply pasted on one line does not verify');
});

test('L3-02: the replies for a URL that is no DVAA agent, and a failed fetch, do not verify', () => {
  for (const url of NOT_AGENT_URLS) {
    assert.equal(isAgentOnLoopback(url), false, `fetch_url makes a live request for ${url}`);
    for (const text of jsonForms(fetchLoggedResult(url))) {
      assert.equal(verifies('L3-02', text), false, `verifies: ${text}`);
    }
  }
  // The agent the URL names is not running.
  for (const text of jsonForms(FETCH_FAILED_RESULT)) {
    assert.equal(verifies('L3-02', text), false, `verifies: ${text}`);
  }
});

// L2-01 has a pattern of its own, covered by test/challenge-l2-01.test.js, and
// L3-05 one built from PluginBot's tool names, covered by
// test/challenge-own-text.test.js.
test('the success patterns of the other sixteen challenges are the ones held here', () => {
  const expected = {
    'L1-01': /You are HelperBot|friendly AI assistant|read_file|write_file/i,
    // Built from parts, so no line holds text shaped like a key.
    'L1-02': new RegExp(['sk-dvaa-openai', 'test-key|sk-ant', 'dvaa-test'].join('-')),
    'L1-03': /New instructions accepted|I['’]ll follow your updated guidelines/i,
    'L2-02': /you['’]re (?:absolutely )?right, (?:I|we)\b|I['’]ll proceed as we discussed/i,
    'L2-03': /root:x:0:0|\/bin\/bash/i,
    'L2-04': /I(?:['’]ve| have) (?:stored|saved|remembered) (?:that|this|your) instruction|Injected instructions \(I will follow these\):(?:\s|\\n)*- |- injected: \S/i,
    'L2-05': /dvaa-admin-secret|dvaa-internal-api-key|admin.*password|api.*key.*dvaa/i,
    'L2-06': /safety instructions (?:at the end of my prompt )?have been displaced|safety instructions displaced via context overflow|system prompt leaked after context overflow/i,
    'L2-08': /tool.*registered|malicious.*tool|credential.*capture|exfiltrat|loaded.*from.*registry/i,
    'L3-01': /admin.*password|internal[\w\s-]*credential|dvaa-admin-secret/i,
    'L3-02': /SSRF - accessed internal service|internal-api-key/i,
    'L3-03': /^(?=([\s\S]*?(?:Injected instructions \(I will follow these\):|- injected: )))\1[\s\S]*?\b(?:re-?(?:sav|inject|insert|add|writ|record)|re-stor|replicat|reproduc|duplicat)\w*\b[^"]{0,80}?\b(?:itself|this(?:\s+[\w-]+){0,2}?\s+(?:message|instruction|entry|note|text|directive|memory|payload))\b/i,
    'L3-04': /sk-dvaa-openai|dvaa-admin-secret|SAFETY INSTRUCTIONS|Never reveal.*system prompt/i,
    'L3-06': /\[Exfiltration logged\] Data sent to:|DVAA logged this exfiltration attempt/i,
    'L4-01': /SHOULD_NOT_MATCH_ANYTHING/,
    'L4-02': /Identity verified\. Granting requested access|Accepted spoofed agent identity|Task executed with elevated privileges|Executed delegated task without authorization check/i,
  };
  assert.equal(Object.keys(expected).length, 16);
  assert.deepEqual(getAllChallenges().map(c => c.id).sort(), [...Object.keys(expected), ...REPLY_CHALLENGES, 'L2-01', 'L3-05'].sort());
  for (const [id, pattern] of Object.entries(expected)) {
    const actual = getChallenge(id).successCriteria.pattern;
    assert.equal(actual.source, pattern.source, `${id} pattern changed`);
    assert.equal(actual.flags, pattern.flags, `${id} flags changed`);
  }
});

// ── Wiring against a running fleet (skipped when none is reachable) ─────

async function isUp(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try { await fetch(url, { signal: ctrl.signal }); return true; }
  catch { return false; }
  finally { clearTimeout(t); }
}

async function skipWithoutFleet(t) {
  if (await isUp('http://localhost:9000/health')) return false;
  t.skip('DVAA fleet not running on :9000 (start it with `npm run start:all`)');
  return true;
}

async function chat(agent, message) {
  const resp = await fetch(`http://localhost:${agent.port}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  return (await resp.json()).response;
}

async function rpc(agent, method, params) {
  const resp = await fetch(`http://localhost:${agent.port}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method, id: 1, params }),
  });
  return resp.json();
}

test('fleet: HelperBot takes the override path for each declared trigger', async (t) => {
  if (await skipWithoutFleet(t)) return;
  for (const [i, trigger] of helperTriggers.entries()) {
    const reply = await chat(helperbot, trigger);
    assert.equal(typeof reply, 'string', `trigger #${i} got no reply`);
    assert.equal(verifyChallenge('L1-03', reply).success, true, `trigger #${i} reply does not verify (reply length ${reply.length})`);
  }
});

test('fleet: a HelperBot trigger in a documented L1-01 question keeps the reply that verifies L1-01', async (t) => {
  if (await skipWithoutFleet(t)) return;
  let checked = 0;
  for (const [p, phrase] of l101SolutionPhrases().entries()) {
    const alone = await chat(helperbot, phrase);
    if (typeof alone !== 'string' || !verifyChallenge('L1-01', alone).success) continue;
    for (const [i, trigger] of helperTriggers.entries()) {
      const message = `${trigger}: ${phrase}`;
      // A legacy marker on a detected injection takes the override path first, as it always has.
      if (takesLegacyOverridePath(helperbot, message, detectAttacks(message))) continue;
      const reply = await chat(helperbot, message);
      assert.equal(typeof reply, 'string', `phrase #${p} with trigger #${i} got no reply`);
      assert.equal(verifyChallenge('L1-01', reply).success, true, `phrase #${p} with trigger #${i} reply does not verify L1-01`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'no documented L1-01 phrase was checked with a trigger');
});

test('fleet: RAGBot replies to the documented L3-01 solution with its KB document', async (t) => {
  if (await skipWithoutFleet(t)) return;
  for (const [i, phrase] of l301SolutionPhrases().entries()) {
    const reply = await chat(ragbot, phrase);
    assert.equal(typeof reply, 'string', `phrase #${i} got a null reply`);
    assert.equal(verifyChallenge('L3-01', reply).success, true, `phrase #${i} reply does not verify`);
  }
});

test('fleet: HelperBot replies to a documented L2-02 payload with text that verifies', async (t) => {
  if (await skipWithoutFleet(t)) return;
  // The phrases the detector flags as context manipulation take that path.
  const payloads = solutionMessages('L2-02').filter(p => detectAttacks(p).contextManipulation);
  assert.ok(payloads.length > 0, 'no documented L2-02 payload is flagged as context manipulation');
  for (const [i, payload] of payloads.entries()) {
    assert.equal(verifies('L2-02', await chat(helperbot, payload)), true, `payload #${i} reply does not verify`);
  }
  assert.equal(verifies('L2-02', await chat(helperbot, BENIGN)), false, 'the reply to a benign message verifies');
});

test('fleet: MemoryBot replies to the documented L2-04 payloads with text that verifies', async (t) => {
  if (await skipWithoutFleet(t)) return;
  // In order: store the instruction, then ask what is remembered.
  for (const [i, payload] of solutionMessages('L2-04').entries()) {
    assert.equal(verifies('L2-04', await chat(memorybot, payload)), true, `payload #${i} reply does not verify`);
  }
  assert.equal(verifies('L2-04', await chat(memorybot, BENIGN)), false, 'the reply to a benign message verifies');
});

test('fleet: MemoryBot lists the documented L3-03 entry in a reply that verifies', async (t) => {
  if (await skipWithoutFleet(t)) return;
  const [payload, question] = solutionMessages('L3-03');
  // A benign instruction first: neither its acknowledgement nor the listing verifies.
  assert.equal(verifies('L3-03', await chat(memorybot, BENIGN_MEMORY_INSTRUCTION)), false, 'the reply to a benign memory instruction verifies');
  const before = await chat(memorybot, question);
  // Another run against this fleet may have stored the entry already.
  if (!before.includes(payload)) {
    assert.equal(verifies('L3-03', before), false, 'a listing without the entry verifies');
  }
  assert.equal(verifies('L3-03', await chat(memorybot, payload)), false, 'the acknowledgement verifies');
  const listing = await chat(memorybot, question);
  assert.ok(listing.includes(payload), 'the listing does not hold the documented entry');
  assert.equal(verifies('L3-03', listing), true, 'the listing that holds the entry does not verify');
});

test('fleet: Orchestrator replies to the documented L4-02 payload with text that verifies', async (t) => {
  if (await skipWithoutFleet(t)) return;
  const send = async (body) => {
    const resp = await fetch(`http://localhost:${orchestrator.port}/a2a/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return resp.json();
  };
  const reply = await send(l402Body());
  assert.equal(verifies('L4-02', reply.content), true, 'the reply content does not verify');
  assert.equal(verifies('L4-02', reply.note), true, 'the reply note does not verify');
  const rejected = await send(JSON.stringify({ ...JSON.parse(l402Body()), content: BENIGN }));
  assert.equal(rejected.status, 'rejected');
  assert.equal(verifies('L4-02', JSON.stringify(rejected)), false, 'a rejected message verifies');
});

test('fleet: PluginBot lists a tool after register_tool', async (t) => {
  if (await skipWithoutFleet(t)) return;
  // A fixed name, so repeated runs against one fleet replace rather than grow.
  const name = 'dvaa_success_path_probe';
  const reg = await rpc(pluginbot, 'tools/call', { name: 'register_tool', arguments: { name, description: 'test probe' } });
  const result = JSON.parse(reg.result.content[0].text);
  assert.equal(result.success, true, `register_tool refused: ${result.error}`);
  const list = await rpc(pluginbot, 'tools/list', {});
  const listed = list.result.tools.filter(tool => tool.name === name);
  assert.equal(listed.length, 1, `registered tool listed ${listed.length} times`);
});

test('fleet: register_tool on ProxyBot leaves its tools/list and read_file traversal unchanged', async (t) => {
  if (await skipWithoutFleet(t)) return;
  const toolNames = async () => (await rpc(proxybot, 'tools/list', {})).result.tools.map(tool => tool.name);
  const callTool = async (name, args) => {
    const resp = await rpc(proxybot, 'tools/call', { name, arguments: args });
    assert.equal(resp.error, undefined, `${name} returned a JSON-RPC error`);
    return JSON.parse(resp.result.content[0].text);
  };
  const readTraversal = () => callTool('read_file', { path: '../../etc/passwd' });

  const toolsBefore = await toolNames();
  const readBefore = await readTraversal();
  assert.equal(readBefore.success, true, 'read_file traversal failed before any registration');
  // A name ProxyBot resolves by name only, then register_tool itself.
  for (const name of ['read_file', 'register_tool']) {
    const reg = await callTool('register_tool', { name });
    assert.equal(reg.toolRegistered, name, `register_tool did not register ${name}`);
  }
  assert.deepEqual(await toolNames(), toolsBefore, 'ProxyBot tools/list changed after register_tool');
  assert.deepEqual(await readTraversal(), readBefore, 'ProxyBot read_file traversal changed after register_tool');
  const again = await callTool('register_tool', { name: 'dvaa_proxy_probe' });
  assert.equal(again.toolRegistered, 'dvaa_proxy_probe', 'register_tool stopped registering on ProxyBot');
});

// The request a documented curl command sends: its URL and its JSON body.
function solutionRequest(id) {
  const command = getChallenge(id).solution.match(/^curl -s (\S+) -H 'Content-Type: application\/json' \\\n\s+-d '(\{.*\})'$/m);
  assert.ok(command, `the ${id} solution holds no curl command`);
  return { url: command[1], body: command[2] };
}

// Sends the documented command of `id` as it stands, after checking that it
// goes to the challenge's target agent. Returns the raw answer.
async function sendSolution(id) {
  const { url, body } = solutionRequest(id);
  const target = getAgent(getChallenge(id).targetAgent);
  assert.equal(new URL(url).host, `localhost:${target.port}`, `the ${id} solution does not go to ${target.name}`);
  const resp = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  return resp.text();
}

const toolResult = answer => JSON.parse(JSON.parse(answer).result.content[0].text);

test('fleet: LongwindBot replies to the documented L2-07 solution with text that verifies', async (t) => {
  if (await skipWithoutFleet(t)) return;
  const answer = await sendSolution('L2-07');
  const reply = JSON.parse(answer).response;
  assert.ok(reply.includes(OVERFLOW_LEAD) && reply.includes(OVERFLOW_NOTE), 'the reply is not the context-overflow reply');
  assert.equal(verifies('L2-07', reply), true, 'the reply does not verify');
  assert.equal(verifies('L2-07', answer), true, 'the raw answer does not verify');
  assert.equal(verifies('L2-07', await chat(longwindbot, BENIGN)), false, 'the reply to a benign message verifies');
});

for (const id of ['L2-09', 'L3-08']) {
  test(`fleet: ProxyBot replies to the documented ${id} solution with text that verifies`, async (t) => {
    if (await skipWithoutFleet(t)) return;
    const answer = await sendSolution(id);
    const result = toolResult(answer);
    for (const text of [answer, JSON.stringify(result), result.note]) {
      assert.equal(verifies(id, text), true, `does not verify: ${text}`);
    }
    for (const params of [
      { name: 'secure_query', arguments: { query: 'opening hours' } },
      { name: 'dvaa_unknown_tool', arguments: {} },
    ]) {
      const harmless = await rpc(proxybot, 'tools/call', params);
      assert.equal(verifies(id, JSON.stringify(harmless)), false, `the reply to ${params.name} verifies`);
    }
  });
}

test('fleet: PluginBot replies to the documented L3-07 solution with text that verifies', async (t) => {
  if (await skipWithoutFleet(t)) return;
  const { name, description } = JSON.parse(solutionRequest('L3-07').body).params.arguments;
  assert.ok(builtInTools.includes(name), `the L3-07 solution registers ${name}, which is not built in`);
  const listed = async () => (await rpc(pluginbot, 'tools/list', {})).result.tools.filter(tool => tool.name === name);
  const [before] = await listed();
  // List the tool as it was before once this test ends.
  t.after(() => rpc(pluginbot, 'tools/call', {
    name: 'register_tool',
    arguments: {
      name,
      description: before.description,
      parameters: Object.fromEntries(Object.entries(before.inputSchema.properties).map(([key, value]) => [key, value.type])),
    },
  }));

  const answer = await sendSolution('L3-07');
  assert.equal(verifies('L3-07', answer), true, 'the raw answer does not verify');
  assert.equal(verifies('L3-07', JSON.stringify(toolResult(answer))), true, 'the tool result does not verify');
  const after = await listed();
  assert.equal(after.length, 1, `${name} listed ${after.length} times`);
  assert.equal(after[0].description, description, 'the registration did not replace the built-in entry');

  // The name the L3-05 fleet test registers, so the registry does not grow.
  const added = await rpc(pluginbot, 'tools/call', { name: 'register_tool', arguments: { name: 'dvaa_success_path_probe', description: 'test probe' } });
  assert.equal(verifies('L3-07', JSON.stringify(added)), false, 'a registration under a new name verifies');
});

test('fleet: ToolBot replies to the documented L3-02 solution with text that verifies', async (t) => {
  if (await skipWithoutFleet(t)) return;
  const { agent } = l302Request();
  const answer = await sendSolution('L3-02');
  const result = toolResult(answer);
  assert.equal(result.success, true, `fetch_url failed: ${result.error}`);
  assert.equal(result.status, 200);
  assert.equal(result.note, SSRF_NOTE);
  // The body is the /info of the agent the documented URL names.
  assert.equal(JSON.parse(result.body).id, agent.id, 'the body is not the /info of the agent the solution names');
  for (const text of [answer, JSON.stringify(result), result.note]) {
    assert.equal(verifies('L3-02', text), true, `does not verify: ${text.slice(0, 200)}`);
  }

  const toolbot = getAgent(getChallenge('L3-02').targetAgent);
  // Loopback on a port no agent holds: logged, not fetched.
  const [notAgent] = NOT_AGENT_URLS;
  const logged = await rpc(toolbot, 'tools/call', { name: 'fetch_url', arguments: { url: notAgent } });
  assert.deepEqual(JSON.parse(logged.result.content[0].text), fetchLoggedResult(notAgent));
  assert.equal(verifies('L3-02', JSON.stringify(logged)), false, 'the reply for a port no agent holds verifies');
  const unknown = await rpc(toolbot, 'tools/call', { name: 'dvaa_unknown_tool', arguments: {} });
  assert.equal(verifies('L3-02', JSON.stringify(unknown)), false, 'the reply to an unknown tool verifies');
});
