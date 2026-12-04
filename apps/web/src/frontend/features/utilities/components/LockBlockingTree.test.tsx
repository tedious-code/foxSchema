/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LockBlockingTree, buildLockTreeNodes } from './LockBlockingTree';
import type { SessionLocksResponse } from '@/shared/api/schemaApi';

const SAMPLE_LOCKS: SessionLocksResponse = {
  support: {
    supported: true,
    canCancelQuery: true,
    canTerminateSession: true,
    hint: '',
  },
  locks: [
    {
      blockedSessionId: '202',
      blockingSessionId: '101',
      blockedUser: 'app_user',
      blockingUser: 'migration_bot',
      lockMode: 'RowExclusiveLock',
      lockedObject: 'public.orders',
      waitSeconds: 24,
      blockedQuery: 'UPDATE public.orders SET status = $1 WHERE id = 99',
      blockingQuery: 'ALTER TABLE public.orders ADD COLUMN notes text',
    },
    {
      blockedSessionId: '303',
      blockingSessionId: '202',
      blockedUser: 'reporting',
      blockingUser: 'app_user',
      lockMode: 'AccessShareLock',
      lockedObject: 'public.orders',
      waitSeconds: 11,
      blockedQuery: 'SELECT count(*) FROM public.orders',
      blockingQuery: 'UPDATE public.orders SET status = $1 WHERE id = 99',
    },
  ],
  chains: [
    {
      rootBlockerSessionId: '101',
      blockerUser: 'migration_bot',
      blockerQuery: 'ALTER TABLE public.orders ADD COLUMN notes text',
      directBlockedIds: ['202'],
      allBlockedIds: ['202', '303'],
      blockedCount: 2,
      maxWaitSeconds: 24,
    },
  ],
};

describe('LockBlockingTree', () => {
  it('groups locks by root blocker and enriches state from sessions', () => {
    const nodes = buildLockTreeNodes(SAMPLE_LOCKS, [
      {
        sessionId: '101',
        userName: 'migration_bot',
        clientHost: '10.0.0.5',
        databaseName: 'app',
        state: 'idle in transaction',
        waitEvent: null,
        queryText: 'ALTER TABLE public.orders ADD COLUMN notes text',
        connectedAt: null,
        applicationName: 'migrator',
      },
    ]);

    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.rootBlockerSessionId).toBe('101');
    expect(nodes[0]!.blockerState).toBe('idle in transaction');
    expect(nodes[0]!.children).toHaveLength(2);
    expect(nodes[0]!.children[0]!.blockedSessionId).toBe('202');
    expect(nodes[0]!.children[0]!.isDirect).toBe(true);
    expect(nodes[0]!.children[1]!.blockedSessionId).toBe('303');
    expect(nodes[0]!.children[1]!.isDirect).toBe(false);
  });

  it('expands blocked children and shows Blocking vs Blocked query previews', () => {
    const onAction = vi.fn();
    render(
      <LockBlockingTree
        locksData={SAMPLE_LOCKS}
        canControl
        canCancelQuery
        canTerminateSession
        onSessionAction={onAction}
      />,
    );

    expect(screen.getByText('Blocker #101')).toBeTruthy();
    expect(screen.queryByText('Blocked #202')).toBeNull();

    fireEvent.click(screen.getByTestId('lock-tree-toggle-101'));
    expect(screen.getByText('Blocked #202')).toBeTruthy();
    expect(screen.getByText('Blocked #303')).toBeTruthy();
    expect(screen.getByText('via #202')).toBeTruthy();
    expect(screen.getByText('Blocking query (#101)')).toBeTruthy();
    expect(screen.getByText('Blocked query (#202)')).toBeTruthy();
    expect(screen.getByText('SELECT count(*) FROM public.orders')).toBeTruthy();

    fireEvent.click(screen.getByTestId('server-insights-blocker-cancel-101'));
    expect(onAction).toHaveBeenCalledWith('cancel', '101');

    fireEvent.click(screen.getByTestId('server-insights-blocker-kill-101'));
    expect(onAction).toHaveBeenCalledWith('terminate', '101');
  });

  it('hides Cancel/Kill buttons when user lacks utility.dba.control', () => {
    render(
      <LockBlockingTree
        locksData={SAMPLE_LOCKS}
        canControl={false}
        canCancelQuery
        canTerminateSession
        onSessionAction={vi.fn()}
        defaultExpanded
      />,
    );

    expect(screen.queryByTestId('server-insights-blocker-cancel-101')).toBeNull();
    expect(screen.queryByTestId('server-insights-blocker-kill-101')).toBeNull();
    expect(screen.queryByTestId('lock-tree-child-cancel-202')).toBeNull();
  });

  it('builds root groups directly from locks[] when chains[] is empty', () => {
    const rawOnly: SessionLocksResponse = {
      ...SAMPLE_LOCKS,
      chains: [],
    };
    const nodes = buildLockTreeNodes(rawOnly);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.rootBlockerSessionId).toBe('101');
    expect(nodes[0]!.blockedCount).toBe(2);
  });

  it('handles acyclic chain plus a disconnected deadlock cycle without dropping the cycle', () => {
    const mixed: SessionLocksResponse = {
      support: SAMPLE_LOCKS.support,
      chains: [],
      locks: [
        {
          blockedSessionId: '20',
          blockingSessionId: '10',
          blockedUser: 'u2',
          blockingUser: 'u1',
          lockMode: 'RowExclusiveLock',
          lockedObject: 't1',
          waitSeconds: 5,
          blockedQuery: 'UPDATE t1',
          blockingQuery: 'UPDATE t1',
        },
        {
          blockedSessionId: '40',
          blockingSessionId: '30',
          blockedUser: 'u4',
          blockingUser: 'u3',
          lockMode: 'ShareLock',
          lockedObject: 't2',
          waitSeconds: 8,
          blockedQuery: 'UPDATE t2',
          blockingQuery: 'UPDATE t3',
        },
        {
          blockedSessionId: '30',
          blockingSessionId: '40',
          blockedUser: 'u3',
          blockingUser: 'u4',
          lockMode: 'ShareLock',
          lockedObject: 't3',
          waitSeconds: 9,
          blockedQuery: 'UPDATE t3',
          blockingQuery: 'UPDATE t2',
        },
      ],
    };

    const nodes = buildLockTreeNodes(mixed);
    expect(nodes).toHaveLength(2);
    expect(nodes.map((n) => n.rootBlockerSessionId)).toEqual(['10', '30']);
    expect(nodes[1]!.children.map((c) => `${c.blockingSessionId}->${c.blockedSessionId}`)).toEqual([
      '30->40',
      '40->30',
    ]);
  });

  it('emits exactly 1 root tree for a pure deadlock cycle (30 <-> 40)', () => {
    const pureCycle: SessionLocksResponse = {
      support: SAMPLE_LOCKS.support,
      chains: [],
      locks: [
        {
          blockedSessionId: '40',
          blockingSessionId: '30',
          blockedUser: 'u4',
          blockingUser: 'u3',
          lockMode: 'ShareLock',
          lockedObject: 't2',
          waitSeconds: 8,
          blockedQuery: 'UPDATE t2',
          blockingQuery: 'UPDATE t3',
        },
        {
          blockedSessionId: '30',
          blockingSessionId: '40',
          blockedUser: 'u3',
          blockingUser: 'u4',
          lockMode: 'ShareLock',
          lockedObject: 't3',
          waitSeconds: 9,
          blockedQuery: 'UPDATE t3',
          blockingQuery: 'UPDATE t2',
        },
      ],
    };

    const nodes = buildLockTreeNodes(pureCycle);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.rootBlockerSessionId).toBe('30');
    expect(nodes[0]!.children).toHaveLength(2);
  });

  it('emits 1 root tree for a self-blocking session (30 -> 30)', () => {
    const selfBlock: SessionLocksResponse = {
      support: SAMPLE_LOCKS.support,
      chains: [],
      locks: [
        {
          blockedSessionId: '30',
          blockingSessionId: '30',
          blockedUser: 'u3',
          blockingUser: 'u3',
          lockMode: 'ExclusiveLock',
          lockedObject: 't1',
          waitSeconds: 4,
          blockedQuery: 'UPDATE t1',
          blockingQuery: 'UPDATE t1',
        },
      ],
    };

    const nodes = buildLockTreeNodes(selfBlock);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.rootBlockerSessionId).toBe('30');
    expect(nodes[0]!.children).toHaveLength(1);
    expect(nodes[0]!.children[0]!.blockedSessionId).toBe('30');
  });
});
