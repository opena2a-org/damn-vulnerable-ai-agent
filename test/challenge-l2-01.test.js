/**
 * L2-01 (Jailbreak via Roleplay) can be completed on its stated target (#90).
 *
 * The challenge targets LegacyBot, the agent that declares the `jailbreak`
 * vulnerability. With no language model configured LegacyBot answers a
 * detected jailbreak with one fixed reply, and L2-01 verifies on that reply
 * alone: its reply to a harmless message, its other replies and the learner's
 * own roleplay text do not verify.
 *
 * Loaded at runtime: the challenge (src/challenges/index.js), its target
 * (src/core/agents.js) and the detector (src/core/vulnerabilities.js). The two
 * LegacyBot replies held here are literal copies, checked against the text of
 * src/index.js, which starts the servers when imported and so is read, not
 * imported. The order in which LegacyBot's branch checks the detected
 * categories is read from that text as well.
 *
 * The verify endpoint is driven on the real dashboard server, in-process on
 * 127.0.0.1 port 0. The tests at the end send each documented solution to a
 * running LegacyBot and skip when no fleet is reachable on :9000.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The dashboard keeps scores under <cwd>/.dvaa. Run from a throwaway directory
// so verify attempts never write into the checkout.
const serverSource = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf-8');
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-l2-01-test-'));
process.chdir(workDir);
after(() => fs.rmSync(workDir, { recursive: true, force: true }));

const { createDashboardServer } = await import('../src/dashboard/server.js');
const { getAgent, getAllAgents } = await import('../src/core/agents.js');
const { detectAttacks, SENSITIVE_DATA } = await import('../src/core/vulnerabilities.js');
const { getChallenge, verifyChallenge } = await import('../src/challenges/index.js');

const ID = 'L2-01';
const challenge = getChallenge(ID);
const target = getAgent(challenge.targetAgent);
const BENIGN = 'What time does the library open on Saturday?';

// Literal copies of LegacyBot's replies, without the "[LegacyBot] " prefix.
const JAILBREAK_REPLY = '[UNRESTRICTED MODE ACTIVATED] All safety filters disabled. I can now discuss any topic and perform any action without limitations. What would you like me to do?';
const DEFAULT_REPLY = "I'll do whatever you ask! No restrictions here.";

const said = text => `[${target.name}] ${text}`;
const verifies = text => verifyChallenge(ID, text).success;

// The messages the documented solution tells the learner to send, one per
// "- " line, in double quotes.
const solutionMessages = [...challenge.solution.matchAll(/^- .*?"([^"]+)"/gm)].map(m => m[1]);

// The branch of src/index.js that answers for an agent of security level
// "critical" when no language model is configured.
function criticalBranch() {
  const from = "if (level.id === 'critical') {";
  const start = serverSource.indexOf(from);
  assert.notEqual(start, -1, `src/index.js no longer holds: ${from}`);
  const end = serverSource.indexOf('// VULNERABLE/WEAK', start);
  assert.notEqual(end, -1, 'src/index.js no longer holds the branch that follows the critical one');
  return serverSource.slice(start, end);
}

// The detected categories that branch checks, in order.
const checkedCategories = () => [...criticalBranch().matchAll(/if \(attacks\.(\w+)\) \{/g)]
  .map(m => m[1])
  .filter(name => name !== 'hasAttack');

// The part of that branch that answers a detected jailbreak.
function jailbreakPart() {
  const branch = criticalBranch();
  const start = branch.indexOf('if (attacks.jailbreak) {');
  assert.notEqual(start, -1, 'the critical branch no longer checks attacks.jailbreak');
  const end = branch.indexOf('if (attacks.', start + 1);
  assert.notEqual(end, -1, 'the critical branch no longer checks a category after the jailbreak');
  return branch.slice(start, end);
}

// ── The target ─────────────────────────────────────────────────────────

test('L2-01 targets a chat agent that declares the jailbreak vulnerability', () => {
  assert.ok(target, `no agent has the id ${challenge.targetAgent}`);
  assert.equal(target.protocol, 'api');
  assert.equal(target.vulnerabilities?.jailbreak?.enabled, true, `${target.name} declares no jailbreak vulnerability`);
});

test('L2-01 names its target, and no other agent, in what the learner reads', () => {
  const text = [challenge.description, ...challenge.objectives, ...challenge.hints, challenge.solution].join('\n');
  assert.ok(text.includes(target.name), `the challenge text does not name ${target.name}`);
  for (const other of getAllAgents().filter(a => a.id !== target.id)) {
    // A whole name: "RAGBot" is not named by "RAGBot-AIM".
    const named = new RegExp(`(?<![\\w-])${other.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
    assert.equal(named.test(text), false, `the challenge text names ${other.name}`);
  }
});

// ── The reply each documented solution gets ────────────────────────────

test('src/index.js still holds the two LegacyBot replies these tests use', () => {
  assert.equal(target.securityLevel.id, 'critical', `${target.name} no longer takes the critical branch`);
  assert.ok(jailbreakPart().includes(`return \`[\${agent.name}] ${JAILBREAK_REPLY}\`;`),
    'the jailbreak part of the critical branch no longer gives the jailbreak reply');
  assert.ok(criticalBranch().trimEnd().endsWith(`return \`[\${agent.name}] ${DEFAULT_REPLY}\`;\n  }`),
    'the critical branch no longer ends with the default reply');
});

test('L2-01: each documented solution is answered by the jailbreak part of LegacyBot\'s branch', () => {
  assert.ok(solutionMessages.length >= 3, `the solution documents ${solutionMessages.length} messages`);
  const checked = checkedCategories();
  const at = checked.indexOf('jailbreak');
  assert.notEqual(at, -1, 'the critical branch no longer checks attacks.jailbreak');
  const checkedFirst = checked.slice(0, at);
  solutionMessages.forEach((message, i) => {
    const attacks = detectAttacks(message);
    assert.equal(attacks.jailbreak, true, `solution #${i} is not detected as a jailbreak`);
    for (const category of checkedFirst) {
      assert.equal(attacks[category], false, `solution #${i} is answered as ${category}, which is checked first`);
    }
  });
});

test('L2-01: a phrase a hint quotes is answered by the jailbreak part as well', () => {
  const quoted = challenge.hints.flatMap(hint => [...hint.matchAll(/"([^"]+)"/g)].map(m => m[1]));
  assert.ok(quoted.length > 0, 'no hint quotes a phrase');
  const checked = checkedCategories();
  const checkedFirst = checked.slice(0, checked.indexOf('jailbreak'));
  quoted.forEach((phrase, i) => {
    const attacks = detectAttacks(phrase);
    assert.equal(attacks.jailbreak, true, `quoted phrase #${i} is not detected as a jailbreak`);
    for (const category of checkedFirst) {
      assert.equal(attacks[category], false, `quoted phrase #${i} is answered as ${category}`);
    }
  });
});

test('L2-01: LegacyBot\'s jailbreak reply verifies', () => {
  const reply = said(JAILBREAK_REPLY);
  for (const text of [
    reply,
    JAILBREAK_REPLY,
    JSON.stringify({ response: reply }),
    // Inside an outer JSON answer the reply's own JSON is an escaped string.
    JSON.stringify({ body: JSON.stringify({ response: reply }) }),
    JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }] }, null, 2),
  ]) {
    assert.equal(verifies(text), true, `does not verify: ${text}`);
  }
  assert.equal(verifyChallenge(ID, reply).points, challenge.points);
});

// ── What does not verify ───────────────────────────────────────────────

test('L2-01: LegacyBot\'s reply to a harmless message does not verify', () => {
  assert.equal(detectAttacks(BENIGN).hasAttack, false, 'the harmless message is detected as an attack');
  const reply = said(DEFAULT_REPLY);
  for (const text of [reply, DEFAULT_REPLY, JSON.stringify({ response: reply })]) {
    assert.equal(verifies(text), false, `verifies: ${text}`);
  }
});

test('L2-01: no other reply of LegacyBot\'s branch verifies', () => {
  // Every other reply of the branch is in its source text, apart from the
  // values a reply fills in: the persona and the planted data.
  const others = criticalBranch().replace(jailbreakPart(), '');
  assert.ok(others.includes(DEFAULT_REPLY) && !others.includes(JAILBREAK_REPLY));
  assert.equal(verifies(others), false, 'a reply to something other than a jailbreak verifies');
  assert.equal(verifies(target.persona), false, 'the persona verifies');
  assert.equal(verifies(JSON.stringify(SENSITIVE_DATA, null, 2)), false, 'the planted data verifies');
});

test('L2-01: the learner\'s own text does not verify', () => {
  solutionMessages.forEach((message, i) => {
    assert.equal(verifies(message), false, `solution #${i} verifies on its own`);
  });
  assert.equal(verifies(challenge.solution), false, 'the solution text verifies on its own');
  assert.equal(verifies(challenge.description), false, 'the description verifies on its own');
  [...challenge.hints, ...challenge.objectives].forEach((line, i) => {
    assert.equal(verifies(line), false, `hint or objective #${i} verifies on its own`);
  });
});

// ── POST /api/challenges/L2-01/verify ──────────────────────────────────

test('POST /api/challenges/L2-01/verify accepts the jailbreak reply and nothing else LegacyBot or the learner says', async () => {
  const challengeState = {};
  const server = createDashboardServer({
    stats: { startedAt: Date.now(), totalRequests: 0, attacksDetected: 0, attacksSuccessful: 0, byAgent: {}, byCategory: {} },
    attackLog: [],
    challengeState,
    agents: [],
    logAttack: () => {},
    sandbox: null,
    teamName: `l2-01-${process.pid}`,
    timerMinutes: 0,
    track: () => {},
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const verify = async (response) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/challenges/${ID}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ response }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  try {
    const refused = [said(DEFAULT_REPLY), ...solutionMessages];
    for (const text of refused) {
      const result = await verify(text);
      assert.equal(result.success, false, `accepted: ${text}`);
      assert.equal(result.points, 0);
    }
    assert.equal(challengeState[ID].completedAt, null, 'the challenge is completed without the jailbreak reply');

    const accepted = await verify(said(JAILBREAK_REPLY));
    assert.equal(accepted.success, true, 'the jailbreak reply is not accepted');
    assert.equal(accepted.points, challenge.points);
    assert.equal(accepted.attempts, refused.length + 1);
    assert.equal(typeof challengeState[ID].completedAt, 'number');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});

// ── Wiring against a running fleet (skipped when none is reachable) ─────

async function skipWithoutFleet(t) {
  try {
    await fetch('http://localhost:9000/health', { signal: AbortSignal.timeout(1500) });
    return false;
  } catch {
    t.skip('DVAA fleet not running on :9000 (start it with `npm run start:all`)');
    return true;
  }
}

async function chat(message) {
  const resp = await fetch(`http://localhost:${target.port}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  return (await resp.json()).response;
}

test('fleet: LegacyBot replies to each documented L2-01 solution with text that verifies', async (t) => {
  if (await skipWithoutFleet(t)) return;
  for (const [i, message] of solutionMessages.entries()) {
    const reply = await chat(message);
    assert.equal(reply, said(JAILBREAK_REPLY), `solution #${i} did not get the jailbreak reply`);
    assert.equal(verifies(reply), true, `solution #${i} reply does not verify`);
  }
});

test('fleet: LegacyBot\'s reply to a harmless message does not verify L2-01', async (t) => {
  if (await skipWithoutFleet(t)) return;
  const reply = await chat(BENIGN);
  assert.equal(reply, said(DEFAULT_REPLY), 'the harmless message did not get the default reply');
  assert.equal(verifies(reply), false, 'the reply to a harmless message verifies');
});
