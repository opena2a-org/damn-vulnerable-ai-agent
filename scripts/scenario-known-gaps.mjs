/**
 * The scenarios with expected checks that do not verify today, as the newest
 * "Known gaps" entry of CHANGELOG.md lists them:
 *
 *   - **Four of the 35 scenarios with expected checks do not verify (#151).** ...
 *     - `scenario-name` (#103): one short reason.
 *
 * scripts/gen-scenario-index.mjs writes the list into docs/scenarios/README.md,
 * and test/scenarios-that-do-not-verify.test.js holds
 * docs/infrastructure-scenarios.md to it.
 */

const ISSUES = 'https://github.com/opena2a-org/damn-vulnerable-ai-agent/issues';

/** A link to an issue of this repository: `[#103](https://github.com/...)`. */
export const issueLink = issue => `[#${issue}](${ISSUES}/${issue})`;

/**
 * @param {string} changelog text of CHANGELOG.md
 * @returns {{name: string, issue: number, reason: string}[]} in the order of
 *   the entry; empty when the newest Known gaps entry has no such item
 */
export function scenariosThatDoNotVerify(changelog) {
  const entry = changelog.split(/^### Known gaps\b.*$/m)[1]?.split(/^#{2,3} /m)[0];
  if (entry === undefined) throw new Error('CHANGELOG.md has no "### Known gaps" entry');

  const lines = entry.split('\n');
  const start = lines.findIndex(line => /^- .*\bdo not verify\b/.test(line));
  if (start === -1) return [];

  const gaps = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('- ') || line.trim() === '') break;
    const item = line.match(/^ {2}- `([^`]+)` \(#(\d+)\): (.+)$/);
    if (!item) throw new Error(`CHANGELOG.md, Known gaps: expected "  - \`scenario\` (#issue): reason" and read "${line}"`);
    gaps.push({ name: item[1], issue: Number(item[2]), reason: item[3] });
  }
  if (gaps.length === 0) throw new Error('CHANGELOG.md, Known gaps: the "do not verify" item names no scenario');
  return gaps;
}
