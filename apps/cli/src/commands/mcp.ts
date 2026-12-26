import { createInterface } from 'node:readline';
import { loggableError } from '@foxschema/db';
import { resolveRef } from '../runtime/connectionRef';
import { createMcpServer, type McpConnection } from '../runtime/mcpServer';
import { VERSION } from '../version';

/**
 * `mcp` — answer an AI tool over stdin/stdout until it hangs up.
 *
 * Only the connections named on the command line are shared: the tool's config
 * is where its owner decides that, not something the tool can ask for.
 */
export async function runMcp(opts: { connection?: string[]; schemaOnly?: boolean }): Promise<void> {
  const names = [...new Set(opts.connection ?? [])];
  if (names.length === 0) {
    throw new Error('Name what the AI tool may read: foxschema mcp --connection <name>. `foxschema connections list` shows the names.');
  }
  // stdout carries the protocol, so anything else that prints goes to stderr.
  console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args);

  const connections: McpConnection[] = [];
  for (const name of names) connections.push({ name, ref: await resolveRef({ connection: name }) });
  const handle = createMcpServer(connections, { version: VERSION, schemaOnly: opts.schemaOnly });
  console.error(`foxschema mcp: sharing ${names.join(', ')}${opts.schemaOnly ? ' (definitions only)' : ''}, read-only.`);

  const send = (answer: object | null) => {
    if (answer) process.stdout.write(JSON.stringify(answer) + '\n');
  };
  const pending = new Set<Promise<void>>();
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    const answered = handle(message).then(send, (error) => console.error(loggableError(error)));
    pending.add(answered);
    void answered.finally(() => pending.delete(answered));
  }
  await Promise.all(pending);
  // Pooled connections would keep the process alive.
  process.exit(0);
}
