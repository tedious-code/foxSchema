/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The inline form that adds or edits one column.
 */
import React, { useMemo, useState } from 'react';
import {
  applyTypeSize,
  classifyColumnType,
  columnTypeKindClasses,
  dialectBooleanDefaultOptions,
  dialectColumnConstraints,
  dialectIdentitySupport,
  isBooleanBitType,
  isIntegerAutoIncrementType,
  listDialectDataTypes,
  parseTypeSize,
  withAutoIncrement,
} from '../../lib/tableBlueprintSql';
import { columnWithType, type BlueprintColumn } from '../../lib/tableBlueprintDrafts';

const CUSTOM_TYPE = '__custom__';

export const ColumnForm: React.FC<{
  value: BlueprintColumn;
  onChange: (c: BlueprintColumn) => void;
  onSave: () => void;
  onCancel: () => void;
  nameLocked: boolean;
  dialect: string;
}> = ({ value, onChange, onSave, onCancel, nameLocked, dialect }) => {
  const identityUi = dialectIdentitySupport(dialect);
  const constraints = dialectColumnConstraints(dialect);
  const typeOptions = useMemo(() => listDialectDataTypes(dialect), [dialect]);
  const [forceCustom, setForceCustom] = useState(false);
  const matched = typeOptions.find(
    (t) => t.value.toLowerCase() === value.type.trim().toLowerCase()
  );
  const selectValue = forceCustom || !matched ? CUSTOM_TYPE : matched.value;
  const kind = classifyColumnType(value.type);
  const kindUi = columnTypeKindClasses(kind);
  const intOk = isIntegerAutoIncrementType(value.type);
  const boolOk = isBooleanBitType(value.type);
  const size = parseTypeSize(value.type);
  const boolDefaults = useMemo(
    () => dialectBooleanDefaultOptions(dialect),
    [dialect]
  );

  const setType = (type: string) => onChange(columnWithType(value, type, dialect));

  const groups = useMemo(() => {
    const map = new Map<string, typeof typeOptions>();
    for (const opt of typeOptions) {
      const list = map.get(opt.group) ?? [];
      list.push(opt);
      map.set(opt.group, list);
    }
    return [...map.entries()];
  }, [typeOptions]);

  return (
    <div className="flex flex-col gap-2" data-testid="blueprint-column-form">
      <div className="flex items-center gap-2">
        <span
          className={`text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border ${kindUi.badge}`}
        >
          {kindUi.label}
        </span>
        <span className="text-[10px] text-slate-500">{constraints.hint}</span>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="flex flex-col gap-0.5 min-w-0">
          <span className="text-[10px] font-bold text-slate-500 uppercase">Name</span>
          <input data-testid="blueprint-column-name"
            value={value.name}
            disabled={nameLocked}
            onChange={(e) => onChange({ ...value, name: e.target.value })}
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[12px] font-mono text-slate-200 outline-none accent-focus disabled:opacity-60"
          />
        </label>
        <label className="flex flex-col gap-0.5 min-w-0 sm:col-span-2">
          <span className="text-[10px] font-bold text-slate-500 uppercase">
            Type ({dialect})
          </span>
          <select
            value={selectValue}
            onChange={(e) => {
              const v = e.target.value;
              if (v === CUSTOM_TYPE) {
                setForceCustom(true);
                return;
              }
              setForceCustom(false);
              setType(v);
            }}
            data-testid="blueprint-type-select"
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[12px] font-mono text-slate-200 outline-none accent-focus"
          >
            {groups.map(([group, opts]) => (
              <optgroup key={group} label={group}>
                {opts.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                    {opt.integerLike ? ' · auto-inc' : ''}
                  </option>
                ))}
              </optgroup>
            ))}
            <option value={CUSTOM_TYPE}>Custom…</option>
          </select>
          {selectValue === CUSTOM_TYPE && (
            <input
              value={value.type}
              onChange={(e) => setType(e.target.value)}
              placeholder="custom type"
              data-testid="blueprint-type-custom"
              className="mt-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[12px] font-mono text-slate-200 outline-none accent-focus"
            />
          )}
        </label>

        {boolOk ? (
          <label className="flex flex-col gap-0.5 min-w-0">
            <span className="text-[10px] font-bold text-slate-500 uppercase">Default</span>
            <select
              value={value.defaultValue ?? ''}
              onChange={(e) =>
                onChange({
                  ...value,
                  defaultValue: e.target.value ? e.target.value : undefined,
                })
              }
              data-testid="blueprint-bool-default"
              className="bg-slate-900 border border-emerald-500/40 rounded px-2 py-1 text-[12px] font-mono text-emerald-100 outline-none focus:border-emerald-400"
            >
              {boolDefaults.map((o) => (
                <option key={o.label} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="flex flex-col gap-0.5 min-w-0">
            <span className="text-[10px] font-bold text-slate-500 uppercase">Default</span>
            <input data-testid="blueprint-column-default"
              value={value.defaultValue ?? ''}
              onChange={(e) =>
                onChange({
                  ...value,
                  defaultValue: e.target.value.trim() ? e.target.value : undefined,
                })
              }
              placeholder="—"
              className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[12px] font-mono text-slate-200 outline-none accent-focus"
            />
          </label>
        )}
      </div>

      {/* Length / precision */}
      {size.kind === 'length' && (
        <label className="flex items-center gap-2 text-[12px] text-amber-100">
          <span className="text-[10px] font-bold text-amber-400/90 uppercase shrink-0">Length</span>
          <input
            type="number"
            min={1}
            value={size.length ?? ''}
            placeholder="e.g. 255"
            data-testid="blueprint-type-length"
            onChange={(e) => {
              const n = e.target.value === '' ? undefined : Number(e.target.value);
              setType(applyTypeSize(value.type, { length: n }));
            }}
            className="w-28 bg-slate-900 border border-amber-500/35 rounded px-2 py-1 text-[12px] font-mono text-amber-50 outline-none accent-focus"
          />
          <span className="text-[11px] font-mono text-slate-500">{value.type}</span>
        </label>
      )}
      {size.kind === 'decimal' && (
        <div className="flex items-center gap-3 flex-wrap text-[12px] text-cyan-100">
          <label className="flex items-center gap-2">
            <span className="text-[10px] font-bold text-cyan-400/90 uppercase">Precision</span>
            <input
              type="number"
              min={1}
              value={size.precision ?? ''}
              placeholder="10"
              data-testid="blueprint-type-precision"
              onChange={(e) => {
                const precision = e.target.value === '' ? undefined : Number(e.target.value);
                setType(
                  applyTypeSize(value.type, {
                    precision,
                    scale: size.scale,
                  })
                );
              }}
              className="w-20 bg-slate-900 border border-cyan-500/35 rounded px-2 py-1 text-[12px] font-mono outline-none accent-focus"
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="text-[10px] font-bold text-cyan-400/90 uppercase">Scale</span>
            <input
              type="number"
              min={0}
              value={size.scale ?? ''}
              placeholder="2"
              data-testid="blueprint-type-scale"
              onChange={(e) => {
                const scale = e.target.value === '' ? undefined : Number(e.target.value);
                setType(
                  applyTypeSize(value.type, {
                    precision: size.precision,
                    scale,
                  })
                );
              }}
              className="w-20 bg-slate-900 border border-cyan-500/35 rounded px-2 py-1 text-[12px] font-mono outline-none accent-focus"
            />
          </label>
          <span className="text-[11px] font-mono text-slate-500">{value.type}</span>
        </div>
      )}

      {/* Auto-inc only for integers */}
      {intOk && (
        <div
          className="flex flex-col gap-1.5 rounded-md border border-violet-500/30 bg-violet-950/25 px-2.5 py-2"
          data-testid="blueprint-auto-increment"
        >
          <label className="flex items-center gap-2 text-[12px] text-violet-100 font-semibold cursor-pointer">
            <input data-testid="blueprint-column-identity"
              type="checkbox"
              checked={!!value.identity}
              onChange={(e) => onChange(withAutoIncrement(value, e.target.checked))}
              className="w-4 h-4 accent-violet-500"
            />
            Auto increment
            <span className="text-[10px] font-mono font-medium text-violet-300/90">
              → {identityUi.clauseHint}
            </span>
          </label>
          {value.identity && identityUi.generations && (
            <select data-testid="blueprint-column-identity-generation"
              value={value.identityGeneration ?? 'ALWAYS'}
              onChange={(e) =>
                onChange({
                  ...value,
                  identityGeneration: e.target.value as 'ALWAYS' | 'BY DEFAULT',
                })
              }
              className="ml-6 max-w-[200px] bg-slate-900 border border-violet-500/40 rounded px-2 py-1 text-[11px] font-mono text-violet-100 outline-none"
            >
              {identityUi.generations.map((g) => (
                <option key={g} value={g}>
                  GENERATED {g}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* Constraints */}
      <div className="flex items-center gap-3 flex-wrap">
        {constraints.notNull && (
          <label className="flex items-center gap-1.5 text-[12px] text-slate-300 font-medium cursor-pointer">
            <input data-testid="blueprint-column-nullable"
              type="checkbox"
              checked={!value.nullable}
              onChange={(e) => onChange({ ...value, nullable: !e.target.checked })}
              className="w-3.5 h-3.5 accent-cyan-500"
            />
            NOT NULL
          </label>
        )}
        {constraints.unique && (
          <label className="flex items-center gap-1.5 text-[12px] text-slate-300 font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={!!value.unique}
              onChange={(e) => onChange({ ...value, unique: e.target.checked })}
              className="w-3.5 h-3.5 accent-amber-500"
              data-testid="blueprint-unique"
            />
            UNIQUE
          </label>
        )}
        <div className="ml-auto flex gap-1.5">
          <button data-testid="blueprint-column-cancel"
            type="button"
            onClick={onCancel}
            className="px-2.5 py-1 text-[11px] font-semibold text-slate-400 hover:text-slate-200"
          >
            Cancel
          </button>
          <button data-testid="blueprint-column-save"
            type="button"
            onClick={onSave}
            className="px-2.5 py-1 text-[11px] font-bold rounded border border-cyan-500/35 text-cyan-300 bg-cyan-950/40"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
};
