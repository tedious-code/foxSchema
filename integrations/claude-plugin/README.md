# Fox Schema for Claude

Let Claude read the databases you choose, compare their schemas, and check a
migration before you run it. It is read-only: Claude cannot change a database
through this plugin.

Works with PostgreSQL, MySQL, MariaDB, TiDB, SQL Server, Azure SQL, Oracle, Db2,
SQLite, DuckDB, ClickHouse, Redshift, CockroachDB and YugabyteDB. MongoDB and Redis share
their structure, not queries.

## Set up

You need Node.js 22.5 or newer.

1. Install Fox Schema. The plugin starts the `foxschema` command on your computer
   and does not download it for you.

   ```bash
   npm install -g foxschema@latest
   ```

2. Start Fox Schema, follow the first-run steps, and save a connection there:

   ```bash
   foxschema
   ```

   After that first start, `foxschema connections add` also works. Check the name
   with `foxschema connections list`.

3. Install this plugin in Claude Code and enter the names of the connections to
   share:

   ```text
   /plugin install foxschema --marketplace tedious-code/foxschema
   ```

## Try it

- "Which tables in dev have an email column, and what references them?"
- "Compare dev with staging and show me the SQL that would bring staging up to date."
- "Write a PostgreSQL migration that makes users.plan required, then check it for
  data loss and long locks."

## Tools

| Tool | What Claude can do |
|------|--------------------|
| `list_connections` | See the connections you shared |
| `search_schema`, `describe_object` | Find tables and read their columns, keys, indexes and definitions |
| `run_query` | Run one statement that only reads, 500 rows at most |
| `compare_schemas` | See what differs between two connections, and the SQL to match them. Fox does not run it |
| `check_migration` | Find data loss, long locks and statements that fail on a table with rows. It runs nothing |

## What it runs and where data goes

- The plugin runs one local program: `foxschema mcp`. It connects only to the
  databases you name in the settings.
- Claude gets connection names, never passwords. Fox keeps those encrypted on
  your computer.
- What Claude reads, rows included, becomes part of your conversation and is
  sent to Anthropic. Turn on **Share definitions only** to never share rows.
- The plugin sends nothing to the makers of Fox Schema, and keeps no copy of the
  rows it reads.
- Fox refuses any statement it does not recognise as a read. On PostgreSQL,
  CockroachDB, YugabyteDB, MySQL, MariaDB and Oracle the database session is
  read-only too. On other engines Fox's check is the only one, so use a database
  account that can only read.

[Privacy policy](https://foxschema.com/privacy-policy/)

## If it does not connect

- **Command not found:** run `foxschema --version`. If that fails, repeat step 1.
  If it works, restart Claude from a terminal so that it sees the same `PATH`.
- **Unknown option `--connections`:** Fox is too old for this plugin. Run
  `npm install -g foxschema@latest`.
- **No such connection:** the name in the plugin settings must match one shown by
  `foxschema connections list`.

Questions and problems: [GitHub issues](https://github.com/tedious-code/foxschema/issues).
More detail: [AI tools and migration checks](https://github.com/tedious-code/foxschema/blob/main/docs/guides/ai-and-ci.md).
