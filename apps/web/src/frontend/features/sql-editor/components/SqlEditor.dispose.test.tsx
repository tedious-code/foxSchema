/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * P2: closing a schema diff logged "TextModel got disposed before
 * DiffEditorWidget model got reset". @monaco-editor/react 4.7's DiffEditor
 * disposes both text models on unmount and only then the diff editor, so the
 * widget still holds them. The fake below behaves like that unmount, and like
 * Monaco: disposing a model a live diff editor still shows is the error.
 *
 * P1: switching tabs/objects quickly while Monaco DiffEditor is initializing
 * threw "InstantiationService has been disposed" / "Cannot read properties of
 * undefined (reading 'domNode'/'getWidgets')" and crashed into ErrorBoundary.
 */
import { render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const errors: string[] = [];

class FakeModel {
  disposed = false;
  constructor(private readonly owner: { diff: FakeDiff | null }) {}
  isDisposed() {
    return this.disposed;
  }
  dispose() {
    const d = this.owner.diff;
    if (d && !d.disposed && (d.model?.original === this || d.model?.modified === this)) {
      errors.push('TextModel got disposed before DiffEditorWidget model got reset');
    }
    this.disposed = true;
  }
}

class FakeDiff {
  disposed = false;
  model: { original: FakeModel; modified: FakeModel } | null = null;
  throwOnSubEditors = false;
  getModel() { return this.model; }
  setModel(m: FakeDiff['model']) { this.model = m; }
  dispose() { this.disposed = true; }
  getOriginalEditor() {
    if (this.throwOnSubEditors) throw new Error('InstantiationService has been disposed');
    return { getModel: () => null, updateOptions: () => {} };
  }
  getModifiedEditor() {
    if (this.throwOnSubEditors) throw new TypeError("Cannot read properties of undefined (reading 'domNode')");
    return { getModel: () => null, updateOptions: () => {} };
  }
}

const created: FakeModel[] = [];
let deferMountCallback: (() => void) | null = null;
let fakeDiffMode: 'sync' | 'deferred' | 'throwOnRender' = 'sync';

vi.mock('@monaco-editor/react', () => ({
  default: () => null,
  // The unmount of @monaco-editor/react 4.7.0's DiffEditor, verbatim in effect.
  DiffEditor: ({ onMount, keepCurrentOriginalModel, keepCurrentModifiedModel }: {
    onMount?: (d: FakeDiff) => void; keepCurrentOriginalModel?: boolean; keepCurrentModifiedModel?: boolean;
  }) => {
    if (fakeDiffMode === 'throwOnRender') {
      throw new Error('InstantiationService has been disposed');
    }
    useEffect(() => {
      const owner: { diff: FakeDiff | null } = { diff: null };
      const diff = new FakeDiff();
      owner.diff = diff;
      const original = new FakeModel(owner);
      const modified = new FakeModel(owner);
      created.push(original, modified);
      diff.setModel({ original, modified });

      if (fakeDiffMode === 'deferred') {
        deferMountCallback = () => {
          diff.throwOnSubEditors = true;
          onMount?.(diff);
        };
      } else {
        onMount?.(diff);
      }

      return () => {
        const m = diff.getModel();
        if (!keepCurrentOriginalModel) m?.original?.dispose();
        if (!keepCurrentModifiedModel) m?.modified?.dispose();
        diff.dispose();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
  },
}));
vi.mock('@/features/sql-editor/lib/monacoSetup', () => ({
  MONACO_THEME: 'd', MONACO_THEME_LIGHT: 'l', MONACO_DIFF_THEME: {}, MONACO_DIFF_THEME_LIGHT: {},
  monacoLanguage: (d: string) => d, MONACO_EDITOR_BASE_OPTIONS: {},
}));

import { SqlDiffEditor } from './SqlEditor';

afterEach(() => {
  fakeDiffMode = 'sync';
  deferMountCallback = null;
});

describe('SqlDiffEditor unmount', () => {
  it('resets the diff model before its text models are disposed, and still disposes them', () => {
    errors.length = 0;
    created.length = 0;
    const { unmount } = render(<SqlDiffEditor original="SELECT 1" modified="SELECT 2" dialect="postgres" />);
    unmount();
    expect(errors).toEqual([]);
    expect(created).toHaveLength(2);
    expect(created.every((m) => m.disposed)).toBe(true);
  });

  it('ignores late onMount after unmount and disposes late-arriving models safely', () => {
    errors.length = 0;
    created.length = 0;
    fakeDiffMode = 'deferred';
    const { unmount } = render(
      <SqlDiffEditor original="SELECT 1" modified="SELECT 2" dialect="postgres" highlight="SELECT" />
    );
    unmount();
    // Simulate Monaco finishing async initialization after React already unmounted.
    expect(() => deferMountCallback?.()).not.toThrow();
    expect(errors).toEqual([]);
    expect(created).toHaveLength(2);
    expect(created.every((m) => m.disposed)).toBe(true);
  });

  it('contains Monaco InstantiationService crashes without crashing the parent tree', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      fakeDiffMode = 'throwOnRender';
      expect(() =>
        render(<SqlDiffEditor original="SELECT 1" modified="SELECT 2" dialect="postgres" />)
      ).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });
});
