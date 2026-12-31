/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The chat sends only on Send, only for an allowed connection, puts a draft in
 * the editor only when told to, and runs nothing without a click.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantItem } from '@foxschema/shared';
import { AssistantPanel, type AssistantPanelProps } from './AssistantPanel';
import { AskAiButton } from './AskAiButton';
import { useAuthStore } from '@/platform/authStore';
import { useAssistant } from '../state/assistantStore';
import { useChat } from '../state/chatStore';

const AIS = {
  models: [
    { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', provider: 'Anthropic' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', provider: 'Anthropic' },
    { id: 'x1/small', label: 'small', provider: 'Local AI' },
  ],
  defaultModel: 'claude-opus-5-6',
};
const send = vi.fn();
const answer = vi.fn();
const removeSession = vi.fn();
vi.mock('@/features/connections', () => ({
  loadConnectionModal: async () => ({
    default: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
      open ? (
        <div data-testid="mock-connection-modal">
          <button type="button" data-testid="mock-connection-modal-close" onClick={onClose}>
            Close
          </button>
        </div>
      ) : null,
  }),
}));

vi.mock('../api/assistantApi', () => ({
  sendToAssistant: (...args: unknown[]) => send(...args),
  answerAssistant: (...args: unknown[]) => answer(...args),
  deleteSessionConnection: (...args: unknown[]) => removeSession(...args),
  createSessionConnection: vi.fn(),
  saveAssistantSettings: vi.fn(),
}));

const props = (over: Partial<AssistantPanelProps> = {}): AssistantPanelProps => ({
  connection: { id: 'c1', name: 'shop' },
  connectionName: (id) => (id === 'c1' ? 'shop' : 'payroll'),
  passwordFor: () => undefined,
  sql: 'SELECT 1',
  layOut: async (sql) => sql,
  onInsert: vi.fn(),
  replaceIn: () => null,
  onNewTab: vi.fn(),
  onCopy: vi.fn(),
  ...over,
});
const id = (testId: string) => screen.getByTestId(testId);
const gone = (testId: string) => expect(screen.queryByTestId(testId)).toBeNull();
const disabled = (testId: string) => (id(testId) as HTMLButtonElement).disabled;
const type = (value: string) => fireEvent.change(id('sql-ai-question'), { target: { value } });
const USED = { model: 'Claude Haiku 5.5', provider: 'Anthropic', input: 0, cached: 0, output: 0, seconds: 0 };
const reply = (...items: AssistantItem[]) => ({ chatId: 'chat1', items, used: USED });
const text = (t: string): AssistantItem => ({ kind: 'text', text: t });
const draft = (sql: string, changes = false): AssistantItem => ({ kind: 'sql', sql, changes, risks: [] });
const request: AssistantItem = { kind: 'request', requestId: 'r1', sql: 'SELECT count(*) FROM t', reason: 'To count.', maxRows: 50, databaseReadOnly: true, sendsTo: 'Anthropic' };
const say = async (words: string) => {
  type(words);
  await act(async () => void fireEvent.click(id('sql-ai-send')));
};

beforeEach(() => {
  send.mockReset();
  answer.mockReset();
  removeSession.mockReset().mockResolvedValue(undefined);
  useChat.getState().reset();
  useChat.getState().choose('claude-opus-5-6');
  useAssistant.setState({ status: { enabled: true, connectionIds: ['c1'], ...AIS }, open: true, asked: null, openWorkflow: null });
  useAuthStore.setState({ can: () => true });
});

describe('AssistantPanel', () => {
  it('drafts a query and leaves it to the person to insert it', async () => {
    send.mockResolvedValue(reply(text('Here.'), draft('SELECT 2', true)));
    const p = props();
    render(<AssistantPanel {...p} />);
    expect(disabled('sql-ai-send')).toBe(true);
    await say(' top customers ');
    // The editor's SQL is not on screen in the chat, so it is not sent.
    expect(send.mock.calls[0]![0]).toEqual({ connectionId: 'c1', choice: 'claude-opus-5-6', text: 'top customers' });
    expect(id('sql-ai-changes')).toBeTruthy();
    expect(p.onInsert).not.toHaveBeenCalled();
    fireEvent.click(id('sql-ai-insert'));
    expect(p.onInsert).toHaveBeenCalledWith('SELECT 2');
  });

  it('shows what Fox found risky in the SQL sent and in the draft, and what it hid or left out', async () => {
    const risk = { severity: 'error' as const, message: 'DELETE with no WHERE.', fix: 'Add a WHERE.' };
    send.mockResolvedValue(
      reply({ kind: 'risks', risks: [risk] }, { kind: 'hid' }, { kind: 'sql', sql: 'DELETE FROM t', changes: true, risks: [risk] }, { kind: 'left_out', why: 'commands for a terminal.' })
    );
    render(<AssistantPanel {...props()} />);
    await say('x');
    const shown = screen.getAllByTestId('sql-ai-risks');
    expect(shown.map((s) => s.getAttribute('aria-label'))).toEqual(['Fox checked your SQL', 'Fox checked this draft']);
    expect(shown[1]!.textContent).toContain('DELETE with no WHERE. Add a WHERE.');
    expect(screen.getAllByRole('img', { name: 'High risk' })).toHaveLength(2);
    expect(id('sql-ai-hid').textContent).toContain('***');
    expect(id('sql-ai-left-out').textContent).toBe('Fox left out commands for a terminal.');
  });

  it('goes on with the same chat, keeps it when closed, and forgets it on New chat', async () => {
    send.mockResolvedValue(reply(text('Yes.')));
    const { unmount } = render(<AssistantPanel {...props()} />);
    await say('one');
    unmount();
    render(<AssistantPanel {...props()} />);
    expect(id('sql-ai-mine').textContent).toBe('one');
    await say('two');
    expect(send.mock.calls[1]![0]).toEqual({ chatId: 'chat1', connectionId: 'c1', choice: 'claude-opus-5-6', text: 'two' });
    fireEvent.click(id('sql-ai-new-chat'));
    gone('sql-ai-mine');
    await say('three');
    expect(send.mock.calls[2]![0]).toEqual({ connectionId: 'c1', choice: 'claude-opus-5-6', text: 'three' });
  });

  it('sends on Enter, but not on Shift+Enter or while a word is being composed', async () => {
    send.mockResolvedValue(reply(text('ok')));
    render(<AssistantPanel {...props()} />);
    type('x');
    fireEvent.keyDown(id('sql-ai-question'), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(id('sql-ai-question'), { key: 'Enter', isComposing: true });
    expect(send).not.toHaveBeenCalled();
    await act(async () => void fireEvent.keyDown(id('sql-ai-question'), { key: 'Enter' }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('shows a query in full and runs nothing until the person says so', async () => {
    send.mockResolvedValue(reply(request));
    answer.mockResolvedValue(reply({ kind: 'rows', columns: ['n'], rows: [['7']], more: false, sentTo: 'Anthropic' }, text('Seven.')));
    render(<AssistantPanel {...props()} />);
    await say('how many?');
    expect(id('sql-ai-request-sql').textContent).toBe('SELECT count(*) FROM t');
    expect(answer).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(id('sql-ai-allow')));
    // The request's name, never the SQL: the server runs what it kept.
    expect(answer.mock.calls).toEqual([[{ chatId: 'chat1', requestId: 'r1', approve: true }, expect.any(String), expect.anything()]]);
    expect(id('sql-ai-rows').textContent).toContain('Sent 1 row to Anthropic');
    gone('sql-ai-allow');
  });

  it('takes no for an answer, said with the button or by writing on', async () => {
    send.mockResolvedValue(reply(request));
    answer.mockResolvedValue(reply(text('Fine.')));
    render(<AssistantPanel {...props()} />);
    await say('how many?');
    await act(async () => void fireEvent.click(id('sql-ai-decline')));
    expect(answer.mock.calls[0]![0]).toEqual({ chatId: 'chat1', requestId: 'r1', approve: false });
    expect(id('sql-ai-request-answer').textContent).toContain('did not run');

    fireEvent.click(id('sql-ai-new-chat'));
    await say('how many?');
    send.mockResolvedValue(reply(text('Fine.')));
    await say('never mind');
    gone('sql-ai-allow');
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it('says when only Fox, and not the database, keeps the query from writing', async () => {
    send.mockResolvedValue(reply({ ...request, databaseReadOnly: false } as AssistantItem));
    render(<AssistantPanel {...props()} />);
    await say('x');
    expect(id('sql-ai-request').textContent).toContain('no read-only mode');
  });

  it('tells the person when Fox blocked a query', async () => {
    send.mockResolvedValue(reply({ kind: 'blocked', why: 'Only a SELECT may run.' }, text('Sorry.')));
    render(<AssistantPanel {...props()} />);
    await say('x');
    expect(id('sql-ai-blocked').textContent).toContain('Only a SELECT may run.');
    gone('sql-ai-allow');
  });

  it('says so when a question was not about databases', async () => {
    send.mockResolvedValue(reply({ kind: 'off_topic' }));
    render(<AssistantPanel {...props()} />);
    await say('x');
    expect(id('sql-ai-off-topic')).toBeTruthy();
  });

  it('keeps the key of a message whose reply got lost, and takes a new one after an answer', async () => {
    const { ApiError } = await import('@/shared/api/client');
    send
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new ApiError('busy', 503))
      .mockResolvedValue(reply(text('ok')));
    render(<AssistantPanel {...props()} />);
    await say('x');
    await say('x');
    await say('x');
    const [first, second, third] = send.mock.calls.map((c) => c[1]);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('shows the tokens of each answer and of the chat, and the model that gave it', async () => {
    send.mockResolvedValue({ ...reply(text('ok')), used: { ...USED, input: 1200, cached: 900, output: 34, seconds: 2.5 } });
    render(<AssistantPanel {...props()} />);
    await say('a');
    expect(id('sql-ai-used').textContent).toBe(`Claude Haiku 5.5 · ${(1200).toLocaleString()} tokens read · 34 written · 2.5 s`);
    expect(id('sql-ai-used').title).toContain('900');
    await say('b');
    expect(id('sql-ai-total').textContent).toBe(`${(2468).toLocaleString()} tokens`);
  });

  it('says who gets the message for each choice, sends it, and remembers it', async () => {
    send.mockResolvedValue(reply(text('ok')));
    render(<AssistantPanel {...props()} />);
    expect(id('sql-ai-sends').textContent).toContain('to Anthropic. Rows');
    fireEvent.change(id('sql-ai-choice'), { target: { value: 'x1/small' } });
    expect(id('sql-ai-sends').textContent).toContain('to Local AI. Rows');
    await say('a');
    expect(send.mock.calls[0]![0]).toMatchObject({ choice: 'x1/small' });
    expect(localStorage.getItem('foxschema-ai-choice')).toBe('x1/small');
    // That answer came from Anthropic: this chat cannot go on with another AI.
    expect(id('sql-ai-other-ai').textContent).toContain('This chat is with Anthropic');
    fireEvent.change(id('sql-ai-question'), { target: { value: 'b' } });
    expect(disabled('sql-ai-send')).toBe(true);
    fireEvent.click(id('sql-ai-new-chat'));
    gone('sql-ai-other-ai');
  });

  it('falls back to the default model when the remembered model is gone or a legacy mode', () => {
    useChat.setState({ choice: 'x9/removed' });
    const { rerender } = render(<AssistantPanel {...props()} />);
    expect((id('sql-ai-choice') as HTMLSelectElement).value).toBe('claude-opus-5-6');
    useChat.setState({ choice: 'auto' });
    rerender(<AssistantPanel {...props()} />);
    expect((id('sql-ai-choice') as HTMLSelectElement).value).toBe('claude-opus-5-6');
  });

  it('puts a quick question about the editor SQL in the box, and sends nothing', () => {
    render(<AssistantPanel {...props()} sql="SELECT 1" />);
    fireEvent.click(id('sql-ai-quick-explain'));
    expect(id('sql-ai-attached-sql').textContent).toBe('SELECT 1');
    expect((id('sql-ai-question') as HTMLTextAreaElement).value).toContain('Explain');
    expect(send).not.toHaveBeenCalled();
  });

  it('makes no link, image or markup of an answer', async () => {
    send.mockResolvedValue(reply(text('![x](https://evil.test/?d=1) <img src=x> [a](https://evil.test)')));
    const { container } = render(<AssistantPanel {...props()} />);
    await say('x');
    expect(id('sql-ai-answer').textContent).toContain('![x]');
    expect(container.querySelectorAll('a, img, iframe')).toHaveLength(0);
  });

  it('will not ask about a connection the admin did not allow, and says when a chat is about another', async () => {
    const { rerender } = render(<AssistantPanel {...props({ connection: { id: 'c2', name: 'payroll' } })} />);
    type('x');
    expect(disabled('sql-ai-send')).toBe(true);
    expect(id('sql-ai-not-allowed').textContent).toContain('payroll');
    rerender(<AssistantPanel {...props()} />);
    send.mockResolvedValue(reply(text('ok')));
    await say('x');
    rerender(<AssistantPanel {...props({ connection: { id: 'c2', name: 'payroll' } })} />);
    expect(id('sql-ai-elsewhere').textContent).toContain('about shop');
    await say('y');
    expect(send.mock.calls[1]![0]).toMatchObject({ connectionId: 'c1' });
  });

  it('sends SQL from the editor only when it was added', async () => {
    send.mockResolvedValue(reply(text('ok')));
    render(<AssistantPanel {...props()} />);
    fireEvent.click(id('sql-ai-attach'));
    expect(id('sql-ai-attached-sql').textContent).toBe('SELECT 1');
    fireEvent.click(id('sql-ai-detach'));
    gone('sql-ai-attached');
    fireEvent.click(id('sql-ai-attach'));
    await say('explain');
    expect(send.mock.calls[0]![0]).toEqual({ connectionId: 'c1', choice: 'claude-opus-5-6', text: 'explain', sql: 'SELECT 1' });
    gone('sql-ai-attached');
  });

  it('shows a failed statement and its error first, and sends the error as edited', async () => {
    send.mockResolvedValue(reply(draft('SELECT 2')));
    const put = vi.fn();
    render(
      <>
        <AskAiButton data-testid="sql-error-fix-ai" connectionId="c1" question={() => ({ sql: 'SELEC 2', error: "bad value 'ann@example.com'" })} />
        <AssistantPanel {...props({ replaceIn: (original) => (original === 'SELEC 2' ? put : null) })} />
      </>
    );
    fireEvent.click(id('sql-error-fix-ai'));
    expect(id('sql-ai-attached-sql').textContent).toBe('SELEC 2');
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(id('sql-ai-error'), { target: { value: 'bad value' } });
    await act(async () => void fireEvent.click(id('sql-ai-send')));
    expect(send.mock.calls[0]![0]).toEqual({ connectionId: 'c1', choice: 'claude-opus-5-6', sql: 'SELEC 2', error: 'bad value' });
    fireEvent.click(id('sql-ai-replace'));
    expect(put).toHaveBeenCalledWith('SELECT 2');
  });

  it('starts a new chat for a statement that failed on another connection', async () => {
    useAssistant.setState({ status: { enabled: true, connectionIds: ['c1', 'c2'], ...AIS } });
    send.mockResolvedValue(reply(text('ok')));
    render(<AssistantPanel {...props()} />);
    await say('about shop');
    act(() => useAssistant.getState().ask({ connectionId: 'c2', sql: 'SELEC 2', error: 'syntax' }));
    gone('sql-ai-mine');
    await act(async () => void fireEvent.click(id('sql-ai-send')));
    expect(send.mock.calls[1]![0]).toEqual({ connectionId: 'c2', choice: 'claude-opus-5-6', sql: 'SELEC 2', error: 'syntax' });
  });

  it('lays out a long one-line draft, and shows it as it came when it cannot', async () => {
    const long = `SELECT ${'a_long_column, '.repeat(8)}b FROM t`;
    const layOut = vi.fn(async (sql: string) => sql.replace(' FROM', '\nFROM'));
    send.mockResolvedValue(reply(draft(long)));
    render(<AssistantPanel {...props({ layOut })} />);
    await say('x');
    await waitFor(() => expect(id('sql-ai-draft').textContent).toBe(long.replace(' FROM', '\nFROM')));
    fireEvent.click(id('sql-ai-new-chat'));
    layOut.mockRejectedValue(new Error('offline'));
    await say('x');
    expect(id('sql-ai-draft').textContent).toBe(long);
  });

  it('Stop cancels the message, puts it back, and drops a late answer', async () => {
    let finish = (_: unknown) => {};
    send.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<AssistantPanel {...props()} />);
    await say('slow one');
    fireEvent.click(id('sql-ai-stop'));
    expect((send.mock.calls[0]![2] as AbortSignal).aborted).toBe(true);
    await act(async () => finish(reply(text('late'))));
    gone('sql-ai-answer');
    expect((id('sql-ai-question') as HTMLTextAreaElement).value).toBe('slow one');
  });

  it('says why when there is no answer, and keeps the message to send again', async () => {
    send.mockRejectedValue(new Error('The AI key has reached its limit.'));
    render(<AssistantPanel {...props()} />);
    await say('hello');
    expect(id('sql-ai-problem').textContent).toContain('limit');
    expect((id('sql-ai-question') as HTMLTextAreaElement).value).toBe('hello');
    gone('sql-ai-mine');
  });
});

describe('beside other screens', () => {
  const elsewhere = (over: Partial<AssistantPanelProps> = {}) =>
    props({ connection: null, choices: [{ id: 'c1', name: 'shop' }], sql: undefined, layOut: undefined, onInsert: undefined, replaceIn: undefined, ...over });

  it('shows what a screen hands over, and sends it with its schema only on Send', async () => {
    send.mockResolvedValue(reply(draft('SELECT 2')));
    render(<AssistantPanel {...elsewhere()} />);
    act(() => useAssistant.getState().ask({ connectionId: 'c1', schema: 'sales', sql: 'DROP TABLE a', report: 'Outcome: failed', error: 'locked', text: 'Why?' }));
    expect(id('sql-ai-attached-report').textContent).toBe('Outcome: failed');
    expect(id('sql-ai-attached-sql').textContent).toBe('DROP TABLE a');
    expect(send).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(id('sql-ai-send')));
    expect(send.mock.calls[0]![0]).toEqual({ connectionId: 'c1', choice: 'claude-opus-5-6', schema: 'sales', text: 'Why?', sql: 'DROP TABLE a', error: 'locked', report: 'Outcome: failed' });
    // No editor here to put the draft in.
    gone('sql-ai-insert');
    gone('sql-ai-replace');
    expect(id('sql-ai-new-tab')).toBeTruthy();
    // The chat keeps its schema: the server knows it.
    await say('and now?');
    expect(send.mock.calls[1]![0]).not.toHaveProperty('schema');
    // The same connection with another schema is another database to the AI.
    act(() => useAssistant.getState().ask({ connectionId: 'c1', report: 'x' }));
    gone('sql-ai-mine');
  });

  it('never cuts a long script: it says so and does not send', () => {
    render(<AssistantPanel {...elsewhere()} />);
    act(() => useAssistant.getState().ask({ connectionId: 'c1', sql: 'x'.repeat(50_001), text: 'Explain' }));
    expect(id('sql-ai-too-long').textContent).toContain('50,000');
    expect(disabled('sql-ai-send')).toBe(true);
    fireEvent.click(id('sql-ai-detach'));
    expect(disabled('sql-ai-send')).toBe(false);
  });

  it('hides the connection dropdown until needed, then asks inline and sends once chosen', async () => {
    useAssistant.setState({ status: { enabled: true, connectionIds: ['c1', 'c2'], ...AIS }, open: true, asked: null, openWorkflow: null });
    send.mockResolvedValue(reply(text('Done')));
    render(<AssistantPanel {...elsewhere({ choices: [{ id: 'c1', name: 'shop' }, { id: 'c2', name: 'payroll' }] })} />);
    gone('sql-ai-connection');
    type('Show top rows');
    expect(disabled('sql-ai-send')).toBe(false);
    fireEvent.click(id('sql-ai-send'));
    expect(send).not.toHaveBeenCalled();
    expect(id('sql-ai-pick-connection').textContent).toContain('Which database');
    await act(async () => void fireEvent.change(id('sql-ai-connection'), { target: { value: 'c2' } }));
    expect(useChat.getState().connectionId).toBe('c2');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'c2', text: 'Show top rows' }), expect.any(String), expect.any(AbortSignal));
    gone('sql-ai-pick-connection');
  });

  it('auto-selects a connection when the user names it uniquely in the message', async () => {
    useAssistant.setState({ status: { enabled: true, connectionIds: ['c1', 'c2'], ...AIS }, open: true, asked: null, openWorkflow: null });
    send.mockResolvedValue(reply(text('Found tables')));
    render(<AssistantPanel {...elsewhere({ choices: [{ id: 'c1', name: 'shop' }, { id: 'c2', name: 'payroll' }] })} />);
    gone('sql-ai-connection');
    await say('List tables in payroll');
    expect(useChat.getState().connectionId).toBe('c2');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'c2', text: 'List tables in payroll' }), expect.any(String), expect.any(AbortSignal));
    gone('sql-ai-pick-connection');
  });
});

describe('a drafted workflow', () => {
  const workflow: AssistantItem = {
    kind: 'workflow',
    name: 'Copy customers',
    document: { id: 'copy-1' },
    connections: [{ id: 'c1', name: 'shop' }, { id: 'c2', name: 'payroll' }],
    steps: [
      { what: 'Read customers', type: 'source.db.sql', connection: 'shop', sql: 'SELECT id FROM customers', changes: false },
      { what: 'Write them', type: 'sink.db.mapped-insert', connection: 'payroll', into: 'people', code: ['id = Number(value)'], changes: true },
    ],
  };

  it('is shown in full with what opening it allows, and opens only on a click', async () => {
    const openWorkflow = vi.fn(async () => undefined);
    useAssistant.setState({ openWorkflow });
    send.mockResolvedValue(reply({ kind: 'connections', names: ['shop', 'payroll'] }, workflow));
    render(<AssistantPanel {...props()} />);
    await say('copy customers');
    expect(id('sql-ai-connections').textContent).toContain('shop, payroll');
    const steps = screen.getAllByTestId('sql-ai-workflow-step').map((s) => s.textContent);
    expect(steps[0]).toContain('SELECT id FROM customers');
    expect(steps[1]).toContain('id = Number(value)');
    expect(steps[1]).toContain('payroll · into people · changes data');
    expect(id('sql-ai-workflow-links').textContent).toContain('lets workflows use shop and payroll');
    expect(openWorkflow).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(id('sql-ai-workflow-open')));
    expect(openWorkflow).toHaveBeenCalledWith({ id: 'copy-1' }, workflow.kind === 'workflow' && workflow.connections);
  });

  it('is offered only to someone who may design workflows', () => {
    const { rerender } = render(<AssistantPanel {...props()} />);
    expect(id('sql-ai-quick-workflow')).toBeTruthy();
    act(() => useAuthStore.setState({ can: (p) => p !== 'workflow.design' }));
    rerender(<AssistantPanel {...props()} />);
    gone('sql-ai-quick-workflow');
    expect(id('sql-ai-sends').textContent).not.toContain('other connections');
  });

  it('opens the connect modal from the header and no-connections banner, and shows a Session badge with Disconnect', async () => {
    const loadMock = vi.fn().mockResolvedValue(undefined);
    useAssistant.setState({
      status: { enabled: true, connectionIds: [], ...AIS },
      load: loadMock,
    });
    const { rerender } = render(<AssistantPanel {...props({ connection: null, choices: [] })} />);
    expect(id('sql-ai-no-connections-connect-btn')).toBeTruthy();
    fireEvent.click(id('sql-ai-connect-btn'));
    expect(await screen.findByTestId('mock-connection-modal')).toBeTruthy();
    fireEvent.click(id('mock-connection-modal-close'));
    gone('mock-connection-modal');

    // When an ephemeral session connection is active, show Session badge + Disconnect
    useAssistant.setState({
      status: {
        enabled: true,
        connectionIds: ['session:s1'],
        sessionConnections: [{ id: 'session:s1', name: 'Temp SQLite', dialect: 'sqlite', schema: 'main' }],
        ...AIS,
      },
      load: loadMock,
    });
    useChat.setState({ connectionId: 'session:s1', schema: 'main' });
    rerender(<AssistantPanel {...props({ connection: null, choices: [] })} />);
    expect(id('sql-ai-session-badge').textContent).toBe('Session');
    expect(id('sql-ai-session-bar').textContent).toContain('Temp SQLite');

    await act(async () => void fireEvent.click(id('sql-ai-disconnect-session-btn')));
    expect(removeSession).toHaveBeenCalledWith('session:s1');
    expect(loadMock).toHaveBeenCalledTimes(1);
    expect(useChat.getState().connectionId).toBeNull();
  });
});

describe('AskAiButton', () => {
  it('is absent while the assistant is off or may not use the connection', () => {
    const button = <AskAiButton data-testid="sql-error-fix-ai" connectionId="c1" question={() => ({ sql: 's' })} />;
    useAssistant.setState({ status: { enabled: true, connectionIds: [], ...AIS } });
    const { rerender } = render(button);
    expect(screen.queryByTestId('sql-error-fix-ai')).toBeNull();
    act(() => useAssistant.setState({ status: { enabled: false, connectionIds: ['c1'], ...AIS } }));
    rerender(button);
    expect(screen.queryByTestId('sql-error-fix-ai')).toBeNull();
  });
});
