/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The panel sends only on Ask, only for an allowed connection, and puts a
 * draft in the editor only when told to.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantPanel, type AssistantPanelProps } from './AssistantPanel';
import { FixWithAiButton } from './FixWithAiButton';
import { useAssistant } from '../state/assistantStore';

const askAssistant = vi.fn();
vi.mock('../api/assistantApi', () => ({ askAssistant: (...args: unknown[]) => askAssistant(...args) }));

const props = (over: Partial<AssistantPanelProps> = {}): AssistantPanelProps => ({
  connection: { id: 'c1', name: 'shop' },
  connectionName: (id) => (id === 'c1' ? 'shop' : 'payroll'),
  passwordFor: () => undefined,
  sql: 'SELECT 1',
  onInsert: vi.fn(),
  replaceIn: () => null,
  onNewTab: vi.fn(),
  onCopy: vi.fn(),
  ...over,
});
const id = (testId: string) => screen.getByTestId(testId);
const answer = { answer: 'Here it is.', sql: 'SELECT 2', changes: false, tables: ['t'], tablesLeftOut: 0 };

beforeEach(() => {
  askAssistant.mockReset();
  useAssistant.setState({ status: { enabled: true, connectionIds: ['c1'] }, open: true, failed: null });
});

describe('AssistantPanel', () => {
  it('writes a query and leaves it to the person to insert it', async () => {
    askAssistant.mockResolvedValue({ ...answer, changes: true });
    const p = props();
    render(<AssistantPanel {...p} />);
    expect((id('sql-ai-ask') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(id('sql-ai-question'), { target: { value: ' top customers ' } });
    fireEvent.click(id('sql-ai-ask'));
    await screen.findByTestId('sql-ai-draft');
    // The editor's SQL is not on screen in Write, so it is not sent.
    expect(askAssistant.mock.calls[0]![0]).toEqual({ task: 'write', connectionId: 'c1', question: 'top customers' });
    expect(id('sql-ai-changes')).toBeTruthy();
    expect(p.onInsert).not.toHaveBeenCalled();
    fireEvent.click(id('sql-ai-insert'));
    expect(p.onInsert).toHaveBeenCalledWith('SELECT 2');
  });

  it('will not ask about a connection the admin did not allow', () => {
    render(<AssistantPanel {...props({ connection: { id: 'c2', name: 'payroll' } })} />);
    fireEvent.change(id('sql-ai-question'), { target: { value: 'x' } });
    expect((id('sql-ai-ask') as HTMLButtonElement).disabled).toBe(true);
    expect(id('sql-ai-not-allowed').textContent).toContain('payroll');
  });

  it('shows a failed statement and its error first, and sends the error as edited', async () => {
    askAssistant.mockResolvedValue(answer);
    const put = vi.fn();
    render(
      <>
        <FixWithAiButton connectionId="c1" error="bad value 'ann@example.com'" sql={() => 'SELEC 2'} />
        <AssistantPanel {...props({ replaceIn: (original) => (original === 'SELEC 2' ? put : null) })} />
      </>
    );
    fireEvent.click(id('sql-error-fix-ai'));
    expect(id('sql-ai-subject').textContent).toBe('SELEC 2');
    expect(askAssistant).not.toHaveBeenCalled();
    fireEvent.change(id('sql-ai-error'), { target: { value: 'bad value' } });
    fireEvent.click(id('sql-ai-ask'));
    fireEvent.click(await screen.findByTestId('sql-ai-replace'));
    expect(askAssistant.mock.calls[0]![0]).toEqual({ task: 'fix', connectionId: 'c1', sql: 'SELEC 2', error: 'bad value' });
    expect(put).toHaveBeenCalledWith('SELECT 2');
  });

  it('Stop cancels the request and drops a late answer', async () => {
    let finish = (_: unknown) => {};
    askAssistant.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<AssistantPanel {...props()} />);
    fireEvent.click(id('sql-ai-task-explain'));
    fireEvent.click(id('sql-ai-ask'));
    fireEvent.click(await screen.findByTestId('sql-ai-stop'));
    expect((askAssistant.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
    await act(async () => finish(answer));
    expect(screen.queryByTestId('sql-ai-answer')).toBeNull();
  });

  it('says why when there is no answer', async () => {
    askAssistant.mockRejectedValue(new Error('The AI key has reached its limit.'));
    render(<AssistantPanel {...props()} />);
    fireEvent.click(id('sql-ai-task-explain'));
    fireEvent.click(id('sql-ai-ask'));
    await waitFor(() => expect(id('sql-ai-problem').textContent).toContain('limit'));
  });
});

describe('FixWithAiButton', () => {
  it('is absent while the assistant is off or may not use the connection', () => {
    const button = <FixWithAiButton connectionId="c1" error="e" sql={() => 's'} />;
    useAssistant.setState({ status: { enabled: true, connectionIds: [] } });
    const { rerender } = render(button);
    expect(screen.queryByTestId('sql-error-fix-ai')).toBeNull();
    act(() => useAssistant.setState({ status: { enabled: false, connectionIds: ['c1'] } }));
    rerender(button);
    expect(screen.queryByTestId('sql-error-fix-ai')).toBeNull();
  });
});
