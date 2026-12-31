import { createInterface } from 'node:readline';
import { loggableError } from '@foxschema/db';
import { resolveRef } from '../runtime/connectionRef';
import { createMcpServer, DEFAULT_MCP_ENV_PREFIX, validateEnvPrefix, type McpConnection } from '../runtime/mcpServer';
import { VERSION } from '../version';

export interface McpOptions {
  connection?: string[];
  /** Names in one comma-separated value: how a Claude plugin passes a list setting. */
  connections?: string;
  schemaOnly?: boolean | string;
  allowOpen?: boolean;
  allowEnv?: string;
}

export function sharedNames(opts: McpOptions): string[] {
  const listed = (opts.connections ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  return [...new Set([...(opts.connection ?? []), ...listed])];
}

/** Only a plain "false" shares rows once the flag is given: a value Fox cannot read must not. */
export function definitionsOnly(value: McpOptions['schemaOnly']): boolean {
  return value !== undefined && value !== false && value !== 'false';
}

/**
 * `mcp` — answer an AI tool over stdin/stdout until it hangs up.
 *
 * By default, only the connections named on the command line are shared: the
 * tool's config is where its owner decides that, not something the tool can
 * ask for. Pass `--allow-open` to let the tool open saved connections or
 * allowed env-var connections dynamically (still strictly read-only).
 */
export async function runMcp(opts: McpOptions): Promise<void> {
  const names = sharedNames(opts);
  const schemaOnly = definitionsOnly(opts.schemaOnly);
  if (opts.allowEnv !== undefined && !opts.allowOpen) {
    throw new Error('--allow-env requires --allow-open.');
  }
  const envPrefix = opts.allowOpen ? validateEnvPrefix(opts.allowEnv ?? DEFAULT_MCP_ENV_PREFIX) : undefined;
  if (names.length === 0 && !opts.allowOpen) {
    throw new Error('Name what the AI tool may read: foxschema mcp --connection <name>. `foxschema connections list` shows the names.');
  }
  // stdout carries the protocol, so anything else that prints goes to stderr.
  console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args);

  const connections: McpConnection[] = [];
  for (const name of names) connections.push({ name, ref: await resolveRef({ connection: name }) });
  const handle = createMcpServer(connections, {
    version: VERSION,
    schemaOnly,
    allowOpen: opts.allowOpen,
    envPrefix,
  });
  const sharedLabel = names.length > 0 ? `sharing ${names.join(', ')}` : 'no pre-shared connections';
  const openLabel = opts.allowOpen ? `, dynamic open enabled (env prefix ${envPrefix})` : '';
  console.error(`foxschema mcp: ${sharedLabel}${openLabel}${schemaOnly ? ' (definitions only)' : ''}, read-only.`);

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
