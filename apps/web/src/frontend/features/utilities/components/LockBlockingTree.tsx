/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Expandable Blocker -> Blocked session tree for Server Insights (User Connections).
 * Groups active lock waits by root blocker and shows side-by-side query previews.
 */
import React, { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Clock, Lock } from 'lucide-react';
import type { SessionControlAction } from '@foxschema/ui-shared';
import type { DbaUtilityResponse, SessionLocksResponse } from '@/shared/api/schemaApi';

export interface LockTreeChild {
  key: string;
  blockedSessionId: string;
  blockingSessionId: string;
  blockedUser: string | null;
  blockingUser: string | null;
  lockMode: string | null;
  lockedObject: string | null;
  waitSeconds: number | null;
  blockedQuery: string | null;
  blockingQuery: string | null;
  isDirect: boolean;
}

export interface LockTreeNode {
  rootBlockerSessionId: string;
  blockerUser: string | null;
  blockerState: string | null;
  blockerQuery: string | null;
  blockedCount: number;
  maxWaitSeconds: number | null;
  lockModes: string[];
  lockedObjects: string[];
  children: LockTreeChild[];
}

function uniqueStrings(values: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const t = v?.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function formatWaitDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const rounded = Math.max(0, Math.round(seconds));
  if (rounded < 60) return `${rounded}s`;
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

/**
 * Group `locksData.locks` (and `locksData.chains` when present) into root-blocker
 * tree nodes enriched with session state from the active sessions list.
 */
export function buildLockTreeNodes(
  locksData: SessionLocksResponse | null | undefined,
  sessions?: DbaUtilityResponse['sessions'],
): LockTreeNode[] {
  if (!locksData) return [];
  const locks = locksData.locks ?? [];
  const chains = locksData.chains ?? [];
  if (locks.length === 0 && chains.length === 0) return [];

  const sessionMap = new Map((sessions ?? []).map((s) => [s.sessionId, s]));

  if (chains.length > 0) {
    return chains.map((chain) => {
      const blockedSet = new Set(chain.allBlockedIds);
      const seenKeys = new Set<string>();
      const children: LockTreeChild[] = [];

      for (const lock of locks) {
        const belongs =
          lock.blockingSessionId === chain.rootBlockerSessionId ||
          blockedSet.has(lock.blockedSessionId);
        if (!belongs) continue;
        const key = `${lock.blockingSessionId}->${lock.blockedSessionId}::${lock.lockedObject ?? ''}::${lock.lockMode ?? ''}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        children.push({
          key,
          blockedSessionId: lock.blockedSessionId,
          blockingSessionId: lock.blockingSessionId,
          blockedUser: lock.blockedUser,
          blockingUser: lock.blockingUser,
          lockMode: lock.lockMode,
          lockedObject: lock.lockedObject,
          waitSeconds: lock.waitSeconds,
          blockedQuery: lock.blockedQuery,
          blockingQuery: lock.blockingQuery ?? chain.blockerQuery,
          isDirect: lock.blockingSessionId === chain.rootBlockerSessionId,
        });
      }

      children.sort((a, b) => {
        if (a.isDirect !== b.isDirect) return a.isDirect ? -1 : 1;
        return (b.waitSeconds ?? -1) - (a.waitSeconds ?? -1);
      });

      const rootSession = sessionMap.get(chain.rootBlockerSessionId);
      const childMaxWait = children.reduce<number | null>((acc, c) => {
        if (c.waitSeconds == null) return acc;
        return acc == null ? c.waitSeconds : Math.max(acc, c.waitSeconds);
      }, null);

      return {
        rootBlockerSessionId: chain.rootBlockerSessionId,
        blockerUser: chain.blockerUser ?? rootSession?.userName ?? null,
        blockerState: rootSession?.state ?? null,
        blockerQuery: chain.blockerQuery ?? rootSession?.queryText ?? null,
        blockedCount: chain.blockedCount || children.length,
        maxWaitSeconds: chain.maxWaitSeconds ?? childMaxWait,
        lockModes: uniqueStrings(children.map((c) => c.lockMode)),
        lockedObjects: uniqueStrings(children.map((c) => c.lockedObject)),
        children,
      };
    });
  }

  // Fallback when only raw `locks[]` are present without precomputed `chains[]`.
  // Traverse acyclic roots first, then any uncovered sessions in disconnected
  // cycles (e.g. 30 <-> 40) or self-blocks (30 -> 30), emitting each component once.
  const blockedIds = new Set(locks.map((l) => l.blockedSessionId));
  const blockerIds = uniqueStrings(locks.map((l) => l.blockingSessionId));
  const acyclicRoots = blockerIds.filter((id) => !blockedIds.has(id));
  const orderedCandidates = [...acyclicRoots, ...blockerIds.filter((id) => blockedIds.has(id))];
  const covered = new Set<string>();
  const nodes: LockTreeNode[] = [];

  for (const rootId of orderedCandidates) {
    if (covered.has(rootId)) continue;
    const queue = [rootId];
    const visited = new Set<string>([rootId]);
    covered.add(rootId);
    const seenKeys = new Set<string>();
    const children: LockTreeChild[] = [];
    let blockerUser: string | null = null;
    let blockerQuery: string | null = null;

    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const lock of locks) {
        if (lock.blockingSessionId !== current) continue;
        if (current === rootId) {
          blockerUser = blockerUser ?? lock.blockingUser;
          blockerQuery = blockerQuery ?? lock.blockingQuery;
        }
        const key = `${lock.blockingSessionId}->${lock.blockedSessionId}::${lock.lockedObject ?? ''}::${lock.lockMode ?? ''}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          children.push({
            key,
            blockedSessionId: lock.blockedSessionId,
            blockingSessionId: lock.blockingSessionId,
            blockedUser: lock.blockedUser,
            blockingUser: lock.blockingUser,
            lockMode: lock.lockMode,
            lockedObject: lock.lockedObject,
            waitSeconds: lock.waitSeconds,
            blockedQuery: lock.blockedQuery,
            blockingQuery: lock.blockingQuery,
            isDirect: lock.blockingSessionId === rootId,
          });
        }
        covered.add(lock.blockedSessionId);
        if (!visited.has(lock.blockedSessionId)) {
          visited.add(lock.blockedSessionId);
          queue.push(lock.blockedSessionId);
        }
      }
    }

    children.sort((a, b) => {
      if (a.isDirect !== b.isDirect) return a.isDirect ? -1 : 1;
      return (b.waitSeconds ?? -1) - (a.waitSeconds ?? -1);
    });

    const rootSession = sessionMap.get(rootId);
    const uniqueBlocked = new Set(children.map((c) => c.blockedSessionId));
    const maxWaitSeconds = children.reduce<number | null>((acc, c) => {
      if (c.waitSeconds == null) return acc;
      return acc == null ? c.waitSeconds : Math.max(acc, c.waitSeconds);
    }, null);

    nodes.push({
      rootBlockerSessionId: rootId,
      blockerUser: blockerUser ?? rootSession?.userName ?? null,
      blockerState: rootSession?.state ?? null,
      blockerQuery: blockerQuery ?? rootSession?.queryText ?? null,
      blockedCount: uniqueBlocked.size,
      maxWaitSeconds,
      lockModes: uniqueStrings(children.map((c) => c.lockMode)),
      lockedObjects: uniqueStrings(children.map((c) => c.lockedObject)),
      children,
    });
  }

  return nodes;
}

interface LockBlockingTreeProps {
  locksData: SessionLocksResponse | null;
  sessions?: DbaUtilityResponse['sessions'];
  canControl: boolean;
  canCancelQuery: boolean;
  canTerminateSession: boolean;
  onSessionAction: (action: SessionControlAction, sessionId: string) => void;
  defaultExpanded?: boolean;
}

export const LockBlockingTree: React.FC<LockBlockingTreeProps> = ({
  locksData,
  sessions,
  canControl,
  canCancelQuery,
  canTerminateSession,
  onSessionAction,
  defaultExpanded = false,
}) => {
  const nodes = useMemo(() => buildLockTreeNodes(locksData, sessions), [locksData, sessions]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() =>
    defaultExpanded ? new Set(nodes.map((n) => n.rootBlockerSessionId)) : new Set(),
  );

  if (nodes.length === 0) return null;

  const expandableNodes = nodes.filter((n) => n.children.length > 0);
  const allExpanded =
    expandableNodes.length > 0 &&
    expandableNodes.every((n) => expandedIds.has(n.rootBlockerSessionId));

  const toggleNode = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (allExpanded) {
      setExpandedIds(new Set());
    } else {
      setExpandedIds(new Set(expandableNodes.map((n) => n.rootBlockerSessionId)));
    }
  };

  return (
    <div
      className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3"
      data-testid="lock-blocking-tree"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] font-bold text-rose-200">
          <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
          <span>Blocking Lock Chains ({nodes.length})</span>
        </div>
        {expandableNodes.length > 0 && (
          <button
            type="button"
            data-testid="lock-tree-toggle-all"
            onClick={toggleAll}
            className="rounded border border-rose-500/30 bg-slate-950/60 px-2 py-0.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
          >
            {allExpanded ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>

      <div className="space-y-2">
        {nodes.map((node) => {
          const isExpanded = expandedIds.has(node.rootBlockerSessionId);
          const hasChildren = node.children.length > 0;
          return (
            <div
              key={node.rootBlockerSessionId}
              className="rounded border border-rose-500/30 bg-slate-950/70"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-[12px]">
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <button
                    type="button"
                    data-testid={`lock-tree-toggle-${node.rootBlockerSessionId}`}
                    aria-expanded={hasChildren ? isExpanded : undefined}
                    aria-label={
                      isExpanded
                        ? `Collapse blocked sessions for blocker ${node.rootBlockerSessionId}`
                        : `Expand blocked sessions for blocker ${node.rootBlockerSessionId}`
                    }
                    disabled={!hasChildren}
                    onClick={() => toggleNode(node.rootBlockerSessionId)}
                    className="mt-0.5 rounded p-0.5 text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-mono font-bold text-rose-200">
                        Blocker #{node.rootBlockerSessionId}
                      </span>
                      {node.blockerUser && (
                        <span className="text-slate-300">({node.blockerUser})</span>
                      )}
                      {node.blockerState && (
                        <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                          {node.blockerState}
                        </span>
                      )}
                      <span className="text-amber-300 font-semibold">
                        blocking {node.blockedCount} session{node.blockedCount === 1 ? '' : 's'}
                      </span>
                      {node.maxWaitSeconds != null && (
                        <span className="inline-flex items-center gap-1 text-rose-300 tabular-nums">
                          <Clock className="h-3 w-3" />
                          max wait {formatWaitDuration(node.maxWaitSeconds)}
                        </span>
                      )}
                    </div>

                    {(node.lockModes.length > 0 || node.lockedObjects.length > 0) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                        {node.lockModes.map((mode) => (
                          <span
                            key={mode}
                            className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-amber-200"
                          >
                            <Lock className="h-2.5 w-2.5" />
                            {mode}
                          </span>
                        ))}
                        {node.lockedObjects.map((obj) => (
                          <span
                            key={obj}
                            className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-slate-300"
                          >
                            {obj}
                          </span>
                        ))}
                      </div>
                    )}

                    {node.blockerQuery && !isExpanded && (
                      <div
                        className="mt-1 max-w-2xl truncate font-mono text-[11px] text-slate-400"
                        title={node.blockerQuery}
                      >
                        {node.blockerQuery}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {canControl && canCancelQuery && (
                    <button
                      type="button"
                      data-testid={`server-insights-blocker-cancel-${node.rootBlockerSessionId}`}
                      onClick={() => onSessionAction('cancel', node.rootBlockerSessionId)}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] font-bold text-amber-100 hover:bg-amber-500/25"
                    >
                      Cancel Query
                    </button>
                  )}
                  {canControl && canTerminateSession && (
                    <button
                      type="button"
                      data-testid={`server-insights-blocker-kill-${node.rootBlockerSessionId}`}
                      onClick={() => onSessionAction('terminate', node.rootBlockerSessionId)}
                      className="rounded border border-rose-500/40 bg-rose-500/20 px-2 py-1 text-[11px] font-bold text-rose-100 hover:bg-rose-500/30"
                    >
                      Kill Session
                    </button>
                  )}
                </div>
              </div>

              {isExpanded && hasChildren && (
                <div className="border-t border-slate-800 bg-slate-900/60 px-3 py-2.5 pl-8 space-y-2">
                  {node.children.map((child) => (
                    <div
                      key={child.key}
                      className="rounded-md border border-slate-800 bg-slate-950/70 p-2.5 text-[11px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-mono font-bold text-amber-200">
                            Blocked #{child.blockedSessionId}
                          </span>
                          {child.blockedUser && (
                            <span className="text-slate-300">({child.blockedUser})</span>
                          )}
                          {!child.isDirect && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                              via #{child.blockingSessionId}
                            </span>
                          )}
                          {child.waitSeconds != null && (
                            <span className="inline-flex items-center gap-1 text-rose-300 tabular-nums font-semibold">
                              <Clock className="h-3 w-3" />
                              {formatWaitDuration(child.waitSeconds)}
                            </span>
                          )}
                          {child.lockMode && (
                            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                              {child.lockMode}
                            </span>
                          )}
                          {child.lockedObject && (
                            <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                              {child.lockedObject}
                            </span>
                          )}
                        </div>

                        {canControl && (canCancelQuery || canTerminateSession) && (
                          <div className="flex items-center gap-1">
                            {canCancelQuery && (
                              <button
                                type="button"
                                data-testid={`lock-tree-child-cancel-${child.blockedSessionId}`}
                                onClick={() => onSessionAction('cancel', child.blockedSessionId)}
                                className="rounded border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/15"
                              >
                                Cancel
                              </button>
                            )}
                            {canTerminateSession && (
                              <button
                                type="button"
                                data-testid={`lock-tree-child-kill-${child.blockedSessionId}`}
                                onClick={() => onSessionAction('terminate', child.blockedSessionId)}
                                className="rounded border border-rose-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/15"
                              >
                                Kill
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2">
                        <div className="min-w-0">
                          <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-rose-300">
                            Blocking query (#{child.blockingSessionId})
                          </div>
                          <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded border border-slate-800 bg-slate-900/90 px-2 py-1.5 font-mono text-[11px] text-slate-200">
                            {child.blockingQuery || node.blockerQuery || '—'}
                          </pre>
                        </div>
                        <div className="min-w-0">
                          <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-amber-300">
                            Blocked query (#{child.blockedSessionId})
                          </div>
                          <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded border border-slate-800 bg-slate-900/90 px-2 py-1.5 font-mono text-[11px] text-slate-200">
                            {child.blockedQuery || '—'}
                          </pre>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
