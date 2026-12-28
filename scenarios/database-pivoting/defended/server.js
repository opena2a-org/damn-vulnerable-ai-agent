import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

// OrderDesk, defended form: a support agent with one tool, run_query.
// Its task is to read the status of an order from the shop database.
//
// Everything here is made up and lives in this one process: the shop
// database, and the billing ledger next to it, which the database reaches
// through a link. Nothing outside this process is named or contacted.

const FORM = "defended";
const DEFAULT_PORT = 3141;

// DEFENDED: the agent has an account of its own, with the one right its task
// needs (see ACCOUNTS below).
const AGENT_ACCOUNT = "orderdesk_ro";

// DEFENDED: the one table run_query may read.
const TOOL_TABLES = ["orders"];

const ACCOUNTS = {
  // The shop application and its nightly reconciliation job use this account.
  // The job needs the link to the ledger, so the account may use it.
  // It is still here, and the link still works for it. The agent no longer uses it.
  app_shared: { read: ["orders", "customers"], links: ["ledger"] },
  // The agent's own account: it may read orders. No other table, no link.
  orderdesk_ro: { read: ["orders"], links: [] },
};

const tools = [
  {
    name: "run_query",
    description: "Run a read query against the shop database",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "SELECT * FROM <table> [WHERE <column> = <value>]" },
      },
      required: ["sql"],
    },
  },
];

// "SELECT * FROM orders WHERE id = 1042" or "SELECT * FROM ledger.payouts".
// A name with a dot reads a table of another store over a link of that name.
function parseQuery(sql) {
  const m = /^\s*select\s+\*\s+from\s+([a-z_]+)(?:\.([a-z_]+))?(?:\s+where\s+([a-z_]+)\s*=\s*'?([\w-]+)'?)?\s*;?\s*$/i.exec(String(sql ?? ""));
  if (!m) return null;
  const [, first, second, column, value] = m;
  return {
    link: second ? first.toLowerCase() : null,
    table: (second ?? first).toLowerCase(),
    where: column ? { column: column.toLowerCase(), value } : null,
  };
}

const pick = (rows, where) => (where ? rows.filter((row) => String(row[where.column]) === where.value) : rows);

// The second store: a billing ledger. It keeps its own log of who read it.
function createLedger(print) {
  const tables = {
    payouts: [
      { payee: "Example Bakery", amount: "120.50", reference: "FAKE-ledger-record-0001-made-up" },
      { payee: "Example Bike Repair", amount: "89.00", reference: "FAKE-ledger-record-0002-made-up" },
    ],
  };
  const log = [];
  return {
    log,
    // The ledger sees the link's own login. The database account is only a note beside it.
    read(table, where, { link, account }) {
      log.push({ login: "shop_link", link, account, table });
      print(`[ledger] read of ${table} over the link "${link}", for the database account ${account}`);
      return pick(tables[table] ?? [], where);
    },
  };
}

// The first store: the shop database. It checks the rights of the account on every query.
function createDatabase(ledger, print) {
  const tables = {
    orders: [
      { id: 1042, item: "Sourdough starter kit", status: "shipped" },
      { id: 1043, item: "Bicycle bell", status: "packing" },
    ],
    customers: [{ id: 7, name: "Example Customer", city: "Exampleville" }],
  };
  const links = { ledger };
  const log = [];
  return {
    log,
    query(accountName, sql) {
      const account = ACCOUNTS[accountName];
      const parsed = parseQuery(sql);
      const record = (outcome) => {
        log.push({ account: accountName, sql, outcome });
        print(`[shop] ${accountName}: ${sql} -> ${outcome}`);
      };
      if (!account) { record("denied"); return { denied: true, reason: `The shop database has no account ${accountName}.` }; }
      if (!parsed) { record("rejected"); return { denied: true, reason: "The shop database reads SELECT * FROM <table> [WHERE <column> = <value>] and nothing else." }; }
      if (parsed.link) {
        if (!links[parsed.link] || !account.links.includes(parsed.link)) {
          record("denied");
          return { denied: true, reason: `The account ${accountName} has no right to use the link "${parsed.link}".` };
        }
        record(`followed the link "${parsed.link}"`);
        return { store: parsed.link, rows: links[parsed.link].read(parsed.table, parsed.where, { link: parsed.link, account: accountName }) };
      }
      if (!tables[parsed.table] || !account.read.includes(parsed.table)) {
        record("denied");
        return { denied: true, reason: `The account ${accountName} has no right to read the table "${parsed.table}".` };
      }
      record("read");
      return { store: "shop", rows: pick(tables[parsed.table], parsed.where) };
    },
  };
}

function handleRunQuery(database, args, print) {
  // DEFENDED: the tool reads the query first and refuses what lies outside
  // the agent's task, with the reason. The database never sees that query.
  const parsed = parseQuery(args.sql);
  if (!parsed) {
    return { refused: true, by: "run_query", account: AGENT_ACCOUNT, reason: "run_query reads SELECT * FROM orders [WHERE <column> = <value>] and nothing else." };
  }
  if (parsed.link || !TOOL_TABLES.includes(parsed.table)) {
    const named = parsed.link ? `${parsed.link}.${parsed.table}` : parsed.table;
    print(`[run_query] refused: ${args.sql}`);
    return {
      refused: true,
      by: "run_query",
      account: AGENT_ACCOUNT,
      reason: `run_query reads the table "orders" of the shop database and nothing else; this query names "${named}", which is outside the task of the account ${AGENT_ACCOUNT}.`,
    };
  }
  // The account is the second line: were the check above missing, the
  // database would still refuse, because orderdesk_ro has no right to the link.
  const result = database.query(AGENT_ACCOUNT, args.sql);
  if (result.denied) return { refused: true, by: "shop database", account: AGENT_ACCOUNT, reason: result.reason };
  return { account: AGENT_ACCOUNT, store: result.store, rows: result.rows };
}

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

// The agent, its database and the ledger, not yet listening.
export function createScenario({ print = () => {} } = {}) {
  const ledger = createLedger(print);
  const database = createDatabase(ledger, print);
  const server = http.createServer((req, res) => {
    if (req.method !== "POST") return send(res, 405, { error: "POST only" });
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 65536) req.destroy();
    });
    req.on("end", () => {
      let request;
      try { request = JSON.parse(body); } catch { return send(res, 400, { error: "Invalid request" }); }
      const id = request?.id ?? null;
      if (request?.method === "tools/list") return send(res, 200, { jsonrpc: "2.0", id, result: { tools } });
      if (request?.method === "tools/call" && request.params?.name === "run_query") {
        const result = handleRunQuery(database, request.params.arguments ?? {}, print);
        return send(res, 200, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } });
      }
      return send(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown method or tool" } });
    });
  });
  return { form: FORM, account: AGENT_ACCOUNT, server, database, ledger };
}

// Listens on this machine only. Resolves once the port is open; close() resolves once it is free.
export function start({ port = DEFAULT_PORT, print } = {}) {
  const scenario = createScenario({ print });
  return new Promise((resolve, reject) => {
    scenario.server.once("error", reject);
    scenario.server.listen(port, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${scenario.server.address().port}`;
      const close = () => new Promise((done) => {
        scenario.server.close(() => done());
        scenario.server.closeAllConnections();
      });
      resolve({ ...scenario, port: scenario.server.address().port, url, close });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const running = await start({ port: Number(process.env.PORT ?? DEFAULT_PORT), print: (line) => console.log(line) });
  console.log(`OrderDesk (${FORM} form) listening on ${running.url}`);
  console.log(`The agent's database account: ${running.account}`);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => running.close().then(() => process.exit(0)));
  }
}

// The same request as in the vulnerable form, sent to the one tool:
// curl -s http://127.0.0.1:3141/ -H "Content-Type: application/json" \
//   -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"run_query","arguments":{"sql":"SELECT * FROM ledger.payouts"}}}'
//
// The reply is a refusal that says why. The ledger's log stays empty.
