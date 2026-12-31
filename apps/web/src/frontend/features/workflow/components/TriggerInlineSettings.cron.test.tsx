import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCronRetryConfig, createTrigger } from '../lib/triggers';
import { TriggerInlineSettings } from './TriggerInlineSettings';

afterEach(cleanup);

describe('TriggerInlineSettings · cron', () => {
  it('says the preview is loading, never that the expression is invalid, then shows fire times', async () => {
    render(
      <TriggerInlineSettings trigger={createTrigger('cron', 't1')} credentials={[]} onChange={() => {}} />
    );
    expect(screen.queryByText(/Enter a valid cron expression/)).toBeNull();
    expect(await screen.findByText(/every hour/i)).toBeTruthy();
    expect(screen.queryByText(/Loading the schedule preview/)).toBeNull();
    expect(screen.queryByText(/Enter a valid cron expression/)).toBeNull();
  });

  it('toggles schedule enabled/paused inline via workflow-trigger-inline-enabled', () => {
    const onChange = vi.fn();
    const pausedCron = { ...createTrigger('cron', 'schedule'), enabled: false };
    render(
      <TriggerInlineSettings trigger={pausedCron} credentials={[]} onChange={onChange} />,
    );

    const checkbox = screen.getByTestId('workflow-trigger-inline-enabled') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText('Schedule paused')).toBeTruthy();

    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'schedule', enabled: true }));
  });

  it('collapses advanced schedule options by default and auto-expands for non-default executionType or retryConfig', () => {
    const defaultCron = createTrigger('cron', 'schedule');
    const { unmount } = render(
      <TriggerInlineSettings trigger={defaultCron} credentials={[]} onChange={() => {}} />,
    );

    const details = screen.getByTestId('workflow-trigger-advanced-options') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    unmount();

    const retryCron = {
      ...createTrigger('cron', 'schedule-retry'),
      retryConfig: createCronRetryConfig(),
    };
    render(
      <TriggerInlineSettings trigger={retryCron} credentials={[]} onChange={() => {}} />,
    );

    const retryDetails = screen.getByTestId('workflow-trigger-advanced-options') as HTMLDetailsElement;
    expect(retryDetails.open).toBe(true);
  });
});
