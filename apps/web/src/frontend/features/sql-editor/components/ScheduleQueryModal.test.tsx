/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScheduleQueryModal } from './ScheduleQueryModal';

afterEach(cleanup);

const CONNECTION = {
  id: 'conn-1',
  name: 'Prod Postgres',
  dialect: 'postgres',
  schema: 'public',
};

describe('ScheduleQueryModal', () => {
  it('pre-fills name, auto-detects read query, lets user pick preset and submit', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();

    render(
      <ScheduleQueryModal
        open
        initialName="Orders Report"
        sql="SELECT * FROM orders LIMIT 50;"
        connection={CONNECTION}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />,
    );

    expect((screen.getByTestId('schedule-workflow-name') as HTMLInputElement).value).toBe('Orders Report');
    expect(screen.getByTestId('schedule-pipe-kind-read').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('schedule-pipe-kind-write').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByTestId('schedule-preset-hourly'));
    expect((screen.getByTestId('schedule-cron-input') as HTMLInputElement).value).toBe('0 * * * *');

    fireEvent.change(screen.getByTestId('schedule-timezone-input'), { target: { value: 'UTC' } });
    fireEvent.click(screen.getByTestId('schedule-modal-submit'));

    expect(onSubmit).toHaveBeenCalledWith({
      name: 'Orders Report',
      cron: '0 * * * *',
      timezone: 'UTC',
      pipeKind: 'source.db.sql',
    });
  });

  it('auto-detects write SQL as sink.db.sql and supports Escape to close', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();

    render(
      <ScheduleQueryModal
        open
        initialName="Cleanup"
        sql="DELETE FROM temp_events WHERE created_at < NOW();"
        connection={CONNECTION}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByTestId('schedule-pipe-kind-write').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('1 line')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('pluralizes multi-line SQL preview count properly', () => {
    render(
      <ScheduleQueryModal
        open
        initialName="Multi-line"
        sql={'SELECT 1\nFROM orders;'}
        connection={CONNECTION}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByText('2 lines')).toBeTruthy();
  });
});
