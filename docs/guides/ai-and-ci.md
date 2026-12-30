# AI tools and migration checks

Two terminal commands that need no browser: `foxschema mcp` lets an AI coding
tool read your databases, and `foxschema lint` reads migration files for trouble.

## Let an AI tool read a database

`foxschema mcp` is an [MCP](https://modelcontextprotocol.io) server. Save the
connection in Fox first (in the app, or with `foxschema connections add`); the AI
tool gets its name, never its password.

**Claude Code:**

```bash
claude mcp add foxschema -- foxschema mcp --connection dev
```

Or install the plugin, which asks for the connection names (source:
[`integrations/claude-plugin`](../../integrations/claude-plugin/README.md)):

```bash
claude plugin marketplace add tedious-code/foxschema
claude plugin install foxschema@foxschema
```

**Cursor, VS Code and other tools** take a config file such as:

```json
{
  "mcpServers": {
    "foxschema": { "command": "foxschema", "args": ["mcp", "--connection", "dev"] }
  }
}
```

VS Code calls the outer key `servers`. Repeat a name to share more than one:
`--connection dev staging`. For a tool that can only pass one value, use
`--connections=dev,staging`.

**Running Fox from source?** There is no `foxschema` command then, so give the
full paths. From the root of the checkout, after `npm install`:

```bash
npx tsx apps/cli/src/index.ts connections list
claude mcp add --scope user foxschema -- "$PWD/node_modules/.bin/tsx" "$PWD/apps/cli/src/index.ts" mcp --connection dev
claude mcp get foxschema
```

- The last line should say **Connected**. Start a new Claude Code session to use it.
- `--scope user` shares it with every folder. Without it, only this one.
- The terminal commands do not see connections saved under `npm run dev`, which
  has its own database. If the list lacks the one you want, add it with
  `npx tsx apps/cli/src/index.ts connections add`.
- It runs the code in that checkout: moving the folder or switching to a branch
  without `mcp` breaks it.

| Tool | What the AI can do |
|------|--------------------|
| `list_connections` | See the connections you named |
| `search_schema`, `describe_object` | Find tables and read their columns, keys, indexes and definitions |
| `run_query` | Run one statement that only reads: 500 rows at most |
| `compare_schemas` | See what differs between two connections, and the migration SQL |
| `check_migration` | Run the lint rules below on SQL it wrote |

### What it cannot do

- **Reach a connection you did not name.** Only the command line decides that.
- **Write.** Fox refuses any statement it does not recognise as a read. On
  PostgreSQL, CockroachDB, YugabyteDB, MySQL, MariaDB and Oracle the database
  session is read-only too, so a write hidden inside a function also fails. On
  the other engines Fox's check is the only one; `list_connections` says which.
- **Run a query for long** on PostgreSQL, MySQL and SQL Server and their
  relatives: it is stopped after 30 seconds. Other engines have no limit.

### Before you share real data

Rows the AI tool reads are sent to the company that runs the AI.

- Add `--schema-only` to share table definitions and never rows.
- Use a database account that can read only what the tool should see. That is the
  strongest limit, and it works on every engine.
- Text in a row can try to give the AI orders. Fox tells the tool to ignore it,
  but that is advice, not a lock.

MongoDB and Redis share their structure, not queries.

## Check migrations before they run

```bash
foxschema lint migrations --dialect postgres
```

It reads the `.sql` files, connects to nothing, and reports statements that would
delete data, fail on a table with rows, lock it for a long time, or break code
that is still running. `foxschema lint --rules` lists every rule. It covers every
SQL engine Fox supports; the lock rules know PostgreSQL best, then SQL Server and
Oracle.

A folder's rollback scripts (`*.down.sql`, `*.rollback.sql`, `*.undo.sql`) are
skipped, since dropping things is their job. Name one directly to check it.

**Exit code:** `0` passed, `1` found errors, `2` could not check. Add
`--fail-on warning` to fail on warnings too.

### On every pull request

```yaml
name: Migrations
on: pull_request
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npx --yes foxschema@latest lint migrations --dialect postgres --format github
```

`--format github` puts each finding on its line in the pull request. `--format
json` is for scripts.

### When you mean it

Put a comment above the statement, with the reason after a second `--`:

```sql
-- fox-lint-ignore drop-table -- empty since May
DROP TABLE old_sessions;
```

`-- fox-lint-ignore-file change-type` turns a rule off for the whole file.

### What it cannot see

It reads text, so it does not know how big a table is or its current column types.
It does not read SQL inside functions, `DO` blocks, or text built while running.
