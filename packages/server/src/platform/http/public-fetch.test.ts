/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A request to an address an admin typed must connect to the address that was
 * checked. Checking first and connecting later is beaten by DNS rebinding:
 * a public answer for the check, a private one for the connection.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPublicFetch } from './public-fetch';

let server: Server;
let port = 0;
const hosts: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    hosts.push(req.headers.host ?? '');
    res.end('internal');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => server.close());

const loopback = (address: string) => address.startsWith('127.');

describe('createPublicFetch', () => {
  it('resolves once and connects to that address, so a rebinding answer is never used', async () => {
    const lookup = vi.fn().mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    const pub = await createPublicFetch({ lookup, isBlocked: () => false });
    expect(pub.pinned).toBe(true);
    const res = await pub.fetch(`http://idp.example.com:${port}/`);
    expect(await res.text()).toBe('internal');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(hosts.at(-1)).toBe(`idp.example.com:${port}`);
    await pub.close();
  });

  it('refuses at connect time when any answer is blocked, and sends nothing', async () => {
    const before = hosts.length;
    const lookup = vi.fn().mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    const pub = await createPublicFetch({ lookup, isBlocked: loopback });
    await expect(pub.fetch(`http://idp.example.com:${port}/`)).rejects.toThrow(/private or reserved IP/i);
    expect(hosts.length).toBe(before);
    await pub.close();
  });
});
