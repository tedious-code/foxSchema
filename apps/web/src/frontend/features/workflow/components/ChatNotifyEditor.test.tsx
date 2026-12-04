/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatNotifyEditor } from './ChatNotifyEditor';

describe('ChatNotifyEditor', () => {
  it('configures provider, mode, severity, title, message, and failOnError', () => {
    const onConfigChange = vi.fn();
    render(
      <ChatNotifyEditor
        config={{
          provider: 'slack',
          webhookUrl: '{{secrets.SLACK_WEBHOOK}}',
          mode: 'summary',
          severity: 'info',
          failOnError: true,
        }}
        onConfigChange={onConfigChange}
      />,
    );

    expect(screen.queryByTestId('workflow-chat-secret-tip')).toBeNull();

    fireEvent.change(screen.getByTestId('workflow-chat-provider'), { target: { value: 'discord' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ provider: 'discord' }));

    fireEvent.change(screen.getByTestId('workflow-chat-severity'), { target: { value: 'error' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));

    fireEvent.change(screen.getByTestId('workflow-chat-title'), { target: { value: 'Nightly alert' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ title: 'Nightly alert' }));

    fireEvent.click(screen.getByTestId('workflow-chat-fail-on-error'));
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ failOnError: false }));
  });

  it('masks literal webhook URLs with a safety tip and shows maxMessages in per-record mode', () => {
    render(
      <ChatNotifyEditor
        config={{
          provider: 'teams',
          webhookUrl: 'https://hooks.example.com/secret/token123',
          mode: 'per-record',
          maxMessages: 15,
        }}
        onConfigChange={vi.fn()}
      />,
    );

    const urlInput = screen.getByTestId('workflow-chat-webhook-url') as HTMLInputElement;
    expect(urlInput.type).toBe('password');
    expect(screen.getByTestId('workflow-chat-secret-tip')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-chat-webhook-toggle'));
    expect(urlInput.type).toBe('text');

    expect((screen.getByTestId('workflow-chat-max-messages') as HTMLInputElement).value).toBe('15');
  });
});
