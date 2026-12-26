/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const connections = [
  { id: 'a', name: 'Prod', dialect: 'postgres', host: 'prod-db.internal', database: 'billing' },
  { id: 'b', name: 'Warehouse', dialect: 'snowflake-like', host: 'wh.internal', database: 'dw' },
  { id: 'c', name: 'Other PG', dialect: 'postgres', host: 'pg2.internal', database: 'crm' },
];
vi.mock('@/features/compare/state/useSyncStore', () => ({
  useSyncStore: (sel: (s: { connections: typeof connections }) => unknown) => sel({ connections }),
}));
vi.mock('@/platform/uiStore', () => ({
  useUiStore: (sel: (s: { activeView: string }) => unknown) => sel({ activeView: 'sqlEditor' }),
}));

const account = vi.hoisted(() => ({ user: { email: 'ann@example.com' }, permissions: ['app.write'] }));
vi.mock('@/platform/authStore', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) =>
    sel({ user: account.user, can: (p: string) => account.permissions.includes(p) }),
}));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/shared/api/client', () => ({ api }));

import { FeedbackDialog } from './FeedbackDialog';

const opened = vi.fn();
beforeEach(() => {
  account.permissions = ['app.write'];
  api.get.mockReset().mockResolvedValue({ ok: true, version: '0.2.295' });
  api.post.mockReset().mockResolvedValue({ ok: true });
  vi.spyOn(window, 'open').mockImplementation((...args) => {
    opened(...args);
    return null;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  opened.mockReset();
});

const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const openButton = () => screen.getByTestId('feedback-open-github') as HTMLButtonElement;
const openedUrl = () => new URL(opened.mock.calls[0]![0] as string);

const sendButton = () => screen.getByTestId('feedback-send') as HTMLButtonElement;
const mailAppHref = () => decodeURIComponent(screen.getByTestId('feedback-mail-app').getAttribute('href') ?? '');

describe('FeedbackDialog', () => {
  it('emails the report through Fox once, with the account’s address to answer', async () => {
    render(<FeedbackDialog open onClose={vi.fn()} />);
    await screen.findByText('Fox Schema: 0.2.295');
    expect(sendButton().disabled).toBe(true);
    type('feedback-title', ' Compare hangs ');
    type('feedback-description', 'It hangs.');
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());

    expect((await screen.findByTestId('feedback-sent')).textContent).toMatch(/Sent to the Fox team/);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/feedback', {
      kind: 'bug',
      title: 'Compare hangs',
      description: 'It hangs.',
      details: expect.stringContaining('- Engines in use: postgres, snowflake-like'),
      replyTo: 'ann@example.com',
    });
    // Nothing left to send a second time.
    expect(sendButton().disabled).toBe(true);
    expect(opened).not.toHaveBeenCalled();
  });

  it('sends no details and no address when the reader takes them out', async () => {
    render(<FeedbackDialog open onClose={vi.fn()} />);
    type('feedback-title', 'T');
    type('feedback-description', 'D');
    type('feedback-reply-to', '');
    fireEvent.click(screen.getByTestId('feedback-include-details'));
    fireEvent.click(sendButton());
    await screen.findByTestId('feedback-sent');
    expect(api.post.mock.calls[0]![1]).toMatchObject({ details: '', replyTo: '' });
  });

  it('keeps what was written when sending fails, and offers the reader’s own mail app', async () => {
    api.post.mockRejectedValue(new Error('Fox could not reach foxschema.com to send the report.'));
    render(<FeedbackDialog open onClose={vi.fn()} />);
    type('feedback-title', 'Hang & crash');
    type('feedback-description', 'First line\nsecond + line');
    fireEvent.click(sendButton());
    expect((await screen.findByTestId('feedback-send-error')).textContent).toMatch(/could not reach foxschema\.com/);
    expect((screen.getByTestId('feedback-description') as HTMLTextAreaElement).value).toBe('First line\nsecond + line');
    expect(mailAppHref()).toMatch(/^mailto:contact@foxschema\.com\?subject=\[Bug\] Hang & crash&body=First line\r\nsecond \+ line/);
    expect(sendButton().disabled).toBe(false);
  });

  it('gives a demo’s shared login its own mail app only', () => {
    account.permissions = [];
    render(<FeedbackDialog open onClose={vi.fn()} />);
    expect(screen.queryByTestId('feedback-send')).toBeNull();
    expect(screen.queryByTestId('feedback-reply-to')).toBeNull();
    expect(screen.getByTestId('feedback-mail-app').getAttribute('href')).toBeNull();
    type('feedback-title', 'T');
    type('feedback-description', 'D');
    expect(mailAppHref()).toContain('mailto:contact@foxschema.com');
  });

  it('opens a pre-filled GitHub issue in a new tab, once there is something to send', () => {
    const onClose = vi.fn();
    render(<FeedbackDialog open onClose={onClose} />);
    expect(openButton().disabled).toBe(true);

    fireEvent.click(screen.getByTestId('feedback-kind-idea'));
    type('feedback-title', 'Export a diff as HTML');
    expect(openButton().disabled).toBe(true);
    type('feedback-description', 'So I can attach it to a change request.');
    fireEvent.click(openButton());

    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened.mock.calls[0]!.slice(1)).toEqual(['_blank', 'noopener,noreferrer']);
    const url = openedUrl();
    expect(url.origin + url.pathname).toBe('https://github.com/tedious-code/foxSchema/issues/new');
    expect(url.searchParams.get('title')).toBe('[Idea] Export a diff as HTML');
    expect(url.searchParams.get('labels')).toBe('enhancement');
    expect(url.searchParams.get('body')).toContain('So I can attach it to a change request.');
    expect(screen.getByTestId('feedback-sent').textContent).toMatch(/Submit it there/);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows every app detail it would send, names no server, and leaves them out when asked', async () => {
    render(<FeedbackDialog open onClose={vi.fn()} />);
    await screen.findByText('Fox Schema: 0.2.295');
    const details = screen.getByTestId('feedback-details').textContent ?? '';
    expect(details).toContain('Fox Schema: 0.2.295');
    expect(details).toContain('Workspace: sqlEditor');
    // Engines, once each — never a host, database or connection name.
    expect(details).toContain('Engines in use: postgres, snowflake-like');
    for (const leak of ['prod-db.internal', 'billing', 'Prod', 'wh.internal', 'crm']) expect(details).not.toContain(leak);

    type('feedback-title', 'Hang');
    type('feedback-description', 'It hangs.');
    fireEvent.click(openButton());
    const withDetails = openedUrl().searchParams.get('body') ?? '';
    expect(withDetails).toContain('Engines in use: postgres, snowflake-like');
    for (const leak of ['prod-db.internal', 'billing', 'wh.internal']) expect(withDetails).not.toContain(leak);

    opened.mockReset();
    fireEvent.click(screen.getByTestId('feedback-include-details'));
    fireEvent.click(openButton());
    expect(openedUrl().searchParams.get('body')).not.toContain('App details');
  });

  it('warns about a line that looks like it carries a password, before anything is sent', () => {
    api.get.mockRejectedValue(new Error('offline'));
    render(<FeedbackDialog open onClose={vi.fn()} />);
    type('feedback-description', 'Connecting with\npostgres://app:hunter2@db/shop\nfails');
    expect(screen.getByTestId('feedback-secret-warning').textContent).toMatch(/Line 2 looks like it carries a password/);
    type('feedback-description', 'Connecting with the saved password fails');
    expect(screen.queryByTestId('feedback-secret-warning')).toBeNull();
    expect(screen.getByTestId('feedback-details').textContent).toContain('Fox Schema: unknown');
  });

  it('says when a long description had to be shortened to fit in the link', () => {
    render(<FeedbackDialog open onClose={vi.fn()} />);
    type('feedback-title', 'Long log');
    type('feedback-description', 'stack frame\n'.repeat(2000));
    expect(screen.getByTestId('feedback-truncated')).toBeTruthy();
    fireEvent.click(openButton());
    expect(opened.mock.calls[0]![0].length).toBeLessThanOrEqual(7000);
  });

  it('closes on Escape, Cancel and the backdrop, and renders nothing when closed', () => {
    const onClose = vi.fn();
    const { rerender } = render(<FeedbackDialog open onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('feedback-cancel'));
    fireEvent.click(screen.getByTestId('feedback-dialog'));
    expect(onClose).toHaveBeenCalledTimes(3);
    rerender(<FeedbackDialog open={false} onClose={onClose} />);
    expect(screen.queryByTestId('feedback-dialog')).toBeNull();
  });
});
