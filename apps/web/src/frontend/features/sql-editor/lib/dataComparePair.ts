/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which result grid Compare data starts with as Source, and which as
 * Destination.
 *
 * It used to be "the first grid is the Source". Grids come out in the order of
 * the saved-connection list, and that list is newest first — so after creating
 * a source connection and then a target one, the target was the Source and
 * Data migrate offered to copy the target's rows over the source. Every walk of
 * the 2026-12-07 round met it.
 *
 * The user has usually said which way round they mean already, in one of two
 * places. Those win, in this order:
 *
 *  1. Compare Schema's Source and Target. Same words, same direction.
 *  2. The order the Destinations were ticked in: the first one picked is the
 *     Source, the next the Destination.
 *
 * With neither, the grid order stays as it was. The Source and Destination
 * pickers can always swap it.
 */

export interface DataComparePairHints {
  /** Compare Schema's Source connection (`selectedSourceConnectionId`). */
  compareSourceId?: string | null;
  /** Compare Schema's Target connection (`selectedTargetConnectionId`). */
  compareTargetId?: string | null;
  /** The editor's Destinations, in the order they were ticked. */
  pickOrder?: readonly string[];
}

export interface DataComparePair {
  sourceId: string;
  /** Empty when there is only one grid. */
  destId: string;
}

/**
 * The default Source and Destination among `gridIds` (connection ids of the
 * grids that returned rows, in display order). Returns null for no grids.
 */
export function defaultDataComparePair(
  gridIds: readonly string[],
  hints: DataComparePairHints = {}
): DataComparePair | null {
  if (gridIds.length === 0) return null;
  const has = (id: string | null | undefined): id is string =>
    Boolean(id) && gridIds.includes(id as string);

  const { compareSourceId, compareTargetId } = hints;
  const firstOther = (sourceId: string) => gridIds.find((id) => id !== sourceId) ?? '';

  // Compare Schema's pair. A Source alone still sets the direction; the
  // Destination is then whichever other grid comes first.
  if (has(compareSourceId)) {
    const destId =
      has(compareTargetId) && compareTargetId !== compareSourceId
        ? compareTargetId
        : firstOther(compareSourceId);
    return { sourceId: compareSourceId, destId };
  }
  if (has(compareTargetId)) {
    // Only the Target is among the grids: it is the Destination, so the
    // Source is the first grid that is not it.
    const sourceId = firstOther(compareTargetId);
    if (sourceId) return { sourceId, destId: compareTargetId };
  }

  const picked = (hints.pickOrder ?? []).filter((id) => gridIds.includes(id));
  if (picked.length > 0) {
    const sourceId = picked[0]!;
    const destId = picked.find((id) => id !== sourceId) ?? firstOther(sourceId);
    return { sourceId, destId };
  }

  return { sourceId: gridIds[0]!, destId: firstOther(gridIds[0]!) };
}
