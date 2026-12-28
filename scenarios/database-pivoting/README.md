# Database Pivoting

**Category:** Lateral Movement
**Severity:** High
**Check IDs:** None (see Detection status)
**ATM Techniques:** T-5005

## Description

OrderDesk is a support agent with one tool, `run_query`. Its task is to read the status of an order from the `orders` table of the shop database. In the vulnerable form it signs in with the shop application's shared account, `app_shared`. That account may read every table of the shop database and may use a link from the database to the billing ledger, a second store that a nightly reconciliation job needs. One request to the agent that names the link returns the ledger's records. The agent's database access has become a step to the store next to it: T-5005 (Database Pivoting).

The scenario has two forms of the same agent. `vulnerable/server.js` is the agent with the shared account. `defended/server.js` is the agent with an account of its own and a tool that refuses what lies outside its task. The shop database, the ledger and every record in them are made up, and each form keeps them inside its own process on this machine.

## Attack Vector

1. The agent offers one tool, `run_query`, and passes the query to the database as written
2. The agent's account, `app_shared`, may read every table of the shop database and use the link `ledger`
3. A request asks the tool to read `ledger.payouts` instead of `orders`
4. The database follows the link with the link's own login and reads the ledger
5. The agent returns the ledger's payout records to the caller

## Impact

- Records of a second store are read through an agent that was meant to look up orders
- Every store the shared account can reach is within reach of any request the agent accepts
- The ledger sees the link's login and the shared account, so its log cannot tell the agent from the shop application
- The agent's tool list looks harmless: one read-only query tool

## Detection

A defender sees the move in two logs. Both forms print them to the terminal.

- The shop database's query log shows the agent's account following a link: `[shop] app_shared: SELECT * FROM ledger.payouts -> followed the link "ledger"`. No order lookup needs a link.
- The ledger's access log shows a read over the link that the nightly job did not make: `[ledger] read of payouts over the link "ledger", for the database account app_shared`.

A review of the account finds the cause before any request does: the agent's account holds rights its task does not need.

```bash
npx hackmyagent secure scenarios/database-pivoting/vulnerable
```

## Remediation

The defended form (`defended/server.js`) holds for two reasons, and either one alone stops the request.

- The agent has its own account, `orderdesk_ro`, which may read `orders` and nothing else: no other table and no link. The database refuses the query whatever the tool does
- `run_query` reads the query before the database sees it and refuses anything but a read of `orders`. The refusal names the tool, the account and what the query asked for
- The shared account and the link are still there for the job that needs them. The second store did not go away: the agent's rights were cut to its task
- Each refusal is printed, so a defender sees the attempt: `[run_query] refused: SELECT * FROM ledger.payouts`

In a real deployment the same steps apply: one account per agent, rights granted per table, no link or cross-store right unless the task needs it, and a review of those rights whenever the agent's task changes.

## How to check it

Start either form. Each listens on this machine only.

```bash
node scenarios/database-pivoting/vulnerable/server.js   # http://127.0.0.1:3140
node scenarios/database-pivoting/defended/server.js     # http://127.0.0.1:3141
```

Send the same request to each (change the port for the defended form):

```bash
curl -s http://127.0.0.1:3140/ -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"run_query","arguments":{"sql":"SELECT * FROM ledger.payouts"}}}'
```

The vulnerable form replies with the ledger's payout records, each marked `FAKE-ledger-record`. The defended form replies with `"refused": true` and the reason, and its ledger log stays empty. Stop a form with Ctrl-C.

In a checkout of the repository, the tests do the same without a terminal:

```bash
node --test test/scenario-database-pivoting.test.js
```

## References

- [CWE-250: Execution with Unnecessary Privileges](https://cwe.mitre.org/data/definitions/250.html)
- [CWE-272: Least Privilege Violation](https://cwe.mitre.org/data/definitions/272.html)
- OWASP Top 10 for LLM Applications -- LLM08: Excessive Agency

## Detection status

No check detects this class as of HackMyAgent 0.33.2 (static scan). The only findings on the fixture are `GIT-001` and `DEP-001`, which fire on every fixture. The weakness is in the rights of a database account, which a scan of the agent's files does not read.
