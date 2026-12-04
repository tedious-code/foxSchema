/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comma-separated list input backed by a local string buffer so users can
 * type trailing commas and spaces naturally without them being stripped
 * mid-keystroke.
 */
import { useEffect, useRef, useState } from 'react';
import { Input } from './controls';

export function parseCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

export interface CommaListInputProps {
  values: string[];
  onChange: (items: string[]) => void;
  id?: string;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'data-testid'?: string;
}

export function CommaListInput({
  values,
  onChange,
  id,
  className,
  placeholder,
  disabled,
  'aria-label': ariaLabel,
  'data-testid': testId,
}: CommaListInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const prevValuesRef = useRef<string[]>(values);

  // If the underlying list changes externally (e.g. picking a table or
  // switching pipes) to something different from what the draft parses to,
  // drop the local draft so the external value is shown.
  useEffect(() => {
    const prev = prevValuesRef.current;
    prevValuesRef.current = values;
    if (draft !== null && !sameList(prev, values) && !sameList(parseCommaList(draft), values)) {
      setDraft(null);
    }
  }, [draft, values]);

  const displayValue = draft !== null ? draft : values.join(', ');

  return (
    <Input
      id={id}
      type="text"
      className={className}
      placeholder={placeholder}
      disabled={disabled}
      aria-label={ariaLabel}
      data-testid={testId}
      value={displayValue}
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        onChange(parseCommaList(raw));
      }}
      onBlur={() => {
        if (draft !== null) {
          onChange(parseCommaList(draft));
          setDraft(null);
        }
      }}
    />
  );
}
