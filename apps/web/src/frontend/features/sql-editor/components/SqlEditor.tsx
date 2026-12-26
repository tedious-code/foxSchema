import React, { useRef, useEffect, useCallback, useMemo } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import { MONACO_THEME, MONACO_THEME_LIGHT, MONACO_DIFF_THEME, MONACO_DIFF_THEME_LIGHT, monacoLanguage, MONACO_EDITOR_BASE_OPTIONS } from '@/features/sql-editor/lib/monacoSetup';
import { MONACO_FONT_PX, useUiStore } from '@/platform/uiStore';

/**
 * Highlight every (case-insensitive) occurrence of `term` in a Monaco editor,
 * reusing/replacing the previous decorations collection. Mirrors the search
 * highlight in the object browser so a matched keyword is visible in the SQL.
 */
function decorate(editor: any, term: string, prev: any): any {
  try {
    prev?.clear?.();
    const model = editor?.getModel?.();
    if (!model || model.isDisposed?.() || !term.trim()) return null;
    const matches = model.findMatches(term, true, false, false, null, false);
    if (!matches.length) return null;
    return editor.createDecorationsCollection(
      matches.map((m: any) => ({ range: m.range, options: { inlineClassName: 'fox-search-hl' } }))
    );
  } catch {
    // Editor or model may already be disposed during a rapid tab/object switch.
    return null;
  }
}

/**
 * Detach models from a Monaco DiffEditor before disposing them so Monaco does
 * not log "TextModel got disposed before DiffEditorWidget model got reset" or
 * throw when a widget is torn down mid-initialization.
 */
function disposeDiffModels(diff: any): void {
  if (!diff) return;
  let models: {
    original?: { isDisposed?: () => boolean; dispose(): void };
    modified?: { isDisposed?: () => boolean; dispose(): void };
  } | null = null;
  try {
    models = diff.getModel?.() ?? null;
    diff.setModel?.(null);
  } catch {
    // already disposed — the models are still ours to free
  }
  try {
    if (models?.original && !models.original.isDisposed?.()) models.original.dispose();
  } catch {
    // already disposed
  }
  try {
    if (models?.modified && !models.modified.isDisposed?.()) models.modified.dispose();
  } catch {
    // already disposed
  }
}

/**
 * Local boundary around Monaco's DiffEditor so transient Monaco teardown races
 * (e.g. "InstantiationService has been disposed" or undefined domNode/getWidgets
 * when switching tabs/objects quickly) never crash the parent Compare screen.
 */
class MonacoDiffBoundary extends React.Component<
  { resetKey: string; children: React.ReactNode },
  { hasError: boolean; lastResetKey: string }
> {
  state = { hasError: false, lastResetKey: this.props.resetKey };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: { resetKey: string },
    state: { hasError: boolean; lastResetKey: string }
  ) {
    if (props.resetKey !== state.lastResetKey) {
      return { hasError: false, lastResetKey: props.resetKey };
    }
    return null;
  }

  componentDidCatch(): void {
    // Contained locally so a Monaco lifecycle race does not take down Compare.
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full w-full flex items-center justify-center text-xs text-slate-500">
          Diff view reloaded — select the object again if needed.
        </div>
      );
    }
    return this.props.children;
  }
}

interface SqlViewerProps {
  value: string;
  dialect: string;
  /** When false (default) the editor is read-only. */
  editable?: boolean;
  onChange?: (value: string) => void;
  height?: string | number;
  /** Highlight occurrences of this term (the object-browser search keyword). */
  highlight?: string;
}

/** Single-pane SQL editor/viewer backed by Monaco. */
export const SqlEditor: React.FC<SqlViewerProps> = ({ value, dialect, editable = false, onChange, height = '100%', highlight }) => {
  const editorRef = useRef<any>(null);
  const decoRef = useRef<any>(null);
  const mountedRef = useRef(true);
  const monacoTheme = useUiStore((s) => s.resolvedMode) === 'light' ? MONACO_THEME_LIGHT : MONACO_THEME;
  const fontSizePref = useUiStore((s) => s.fontSize);
  const monacoFontSize = MONACO_FONT_PX[fontSizePref] ?? MONACO_FONT_PX.md;
  const options = useMemo(
    () => ({
      ...MONACO_EDITOR_BASE_OPTIONS,
      renderLineHighlight: 'none' as const,
      fontSize: monacoFontSize,
      readOnly: !editable,
      domReadOnly: !editable,
    }),
    [monacoFontSize, editable]
  );

  const apply = useCallback(() => {
    if (!mountedRef.current || !editorRef.current) return;
    decoRef.current = decorate(editorRef.current, highlight ?? '', decoRef.current);
  }, [highlight]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      try {
        decoRef.current?.clear?.();
      } catch {
        // already disposed
      }
      decoRef.current = null;
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    apply();
  }, [apply, value]);

  useEffect(() => {
    if (!mountedRef.current) return;
    try {
      editorRef.current?.updateOptions?.({ fontSize: monacoFontSize });
    } catch {
      // already disposed
    }
  }, [monacoFontSize]);

  return (
    <Editor
      height={height}
      theme={monacoTheme}
      language={monacoLanguage(dialect)}
      value={value}
      onChange={(v: string | undefined) => onChange?.(v ?? '')}
      onMount={(editor: any) => {
        if (!mountedRef.current) return;
        editorRef.current = editor;
        apply();
      }}
      options={options}
    />
  );
};

interface SqlDiffProps {
  /** Left side (the diff "original"). */
  original: string;
  /** Right side (the diff "modified"). */
  modified: string;
  dialect: string;
  inline?: boolean;
  ignoreCase?: boolean;
  height?: string | number;
  /** Highlight occurrences of this term on both sides of the diff. */
  highlight?: string;
  /** Object status — picks the diff highlight color (green/amber/red). Defaults to MODIFIED (amber). */
  status?: 'ADDED' | 'MODIFIED' | 'REMOVED';
}

/** Side-by-side (or inline) SQL diff backed by Monaco's DiffEditor. */
export const SqlDiffEditor: React.FC<SqlDiffProps> = ({ original, modified, dialect, inline = false, ignoreCase = false, height = '100%', highlight, status = 'MODIFIED' }) => {
  // Monaco's diff is case-sensitive; normalize both sides to collapse case-only differences
  const orig = ignoreCase ? original.toUpperCase() : original;
  const mod = ignoreCase ? modified.toUpperCase() : modified;

  const diffRef = useRef<any>(null);
  const decoModRef = useRef<any>(null);
  const decoOrigRef = useRef<any>(null);
  const mountedRef = useRef(true);
  const isLight = useUiStore((s) => s.resolvedMode) === 'light';
  const monacoTheme = isLight ? MONACO_DIFF_THEME_LIGHT[status] : MONACO_DIFF_THEME[status];
  const fontSizePref = useUiStore((s) => s.fontSize);
  const monacoFontSize = MONACO_FONT_PX[fontSizePref] ?? MONACO_FONT_PX.md;

  const diffOptions = useMemo(
    () => ({
      ...MONACO_EDITOR_BASE_OPTIONS,
      renderLineHighlight: 'none' as const,
      fontSize: monacoFontSize,
      readOnly: true,
      renderSideBySide: !inline,
      ignoreTrimWhitespace: false,
      renderOverviewRuler: false,
      diffWordWrap: 'off' as const,
      diffAlgorithm: 'advanced' as const,
    }),
    [monacoFontSize, inline]
  );

  const apply = useCallback(() => {
    const diff = diffRef.current;
    if (!mountedRef.current || !diff) return;
    try {
      decoModRef.current = decorate(diff.getModifiedEditor?.(), highlight ?? '', decoModRef.current);
      decoOrigRef.current = decorate(diff.getOriginalEditor?.(), highlight ?? '', decoOrigRef.current);
    } catch {
      // DiffEditorWidget may have been disposed mid-switch.
    }
  }, [highlight]);

  useEffect(() => {
    apply();
  }, [apply, orig, mod]);

  useEffect(() => {
    const diff = diffRef.current;
    if (!mountedRef.current || !diff) return;
    try {
      diff.getModifiedEditor?.()?.updateOptions?.({ fontSize: monacoFontSize });
      diff.getOriginalEditor?.()?.updateOptions?.({ fontSize: monacoFontSize });
    } catch {
      // DiffEditorWidget may already be disposed.
    }
  }, [monacoFontSize]);

  // @monaco-editor/react 4.7 disposes both text models on unmount and only then
  // the diff editor, which still shows them: Monaco logs "TextModel got disposed
  // before DiffEditorWidget model got reset" every time a diff closes. The
  // `keepCurrent…Model` props stop it disposing them; this cleanup (a parent's
  // runs before its child's) detaches them first and then disposes them, so
  // nothing leaks either.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      try {
        decoModRef.current?.clear?.();
        decoOrigRef.current?.clear?.();
      } catch {
        // already disposed
      }
      decoModRef.current = null;
      decoOrigRef.current = null;
      const diff = diffRef.current;
      diffRef.current = null;
      disposeDiffModels(diff);
    };
  }, []);

  const resetKey = `${dialect}:${inline ? '1' : '0'}:${orig.length}:${mod.length}`;

  return (
    <MonacoDiffBoundary resetKey={resetKey}>
      <DiffEditor
        height={height}
        theme={monacoTheme}
        language={monacoLanguage(dialect)}
        original={orig}
        modified={mod}
        keepCurrentOriginalModel
        keepCurrentModifiedModel
        onMount={(editor: any) => {
          if (!mountedRef.current) {
            disposeDiffModels(editor);
            return;
          }
          diffRef.current = editor;
          apply();
        }}
        options={diffOptions}
      />
    </MonacoDiffBoundary>
  );
};
