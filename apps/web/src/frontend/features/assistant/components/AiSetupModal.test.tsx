/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/platform/authStore';
import { useAssistant } from '../state/assistantStore';
import { AiSetupModal } from './AiSetupModal';

vi.mock('./AssistantSettingsPanel', () => ({
  AssistantSettingsPanel: () => <div data-testid="mock-assistant-settings">Settings Panel</div>,
}));

describe('AiSetupModal and unconfigured Ask AI toggle', () => {
  beforeEach(() => {
    useAssistant.setState({
      status: { enabled: false, connectionIds: [], models: [], defaultModel: '' },
      open: false,
      setupModalOpen: false,
      asked: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('opens setupModalOpen when toggle() is called while AI is not configured', () => {
    useAssistant.getState().toggle();
    expect(useAssistant.getState().setupModalOpen).toBe(true);
    expect(useAssistant.getState().open).toBe(false);

    useAssistant.setState({
      status: { enabled: true, connectionIds: [], models: [], defaultModel: 'claude' },
      setupModalOpen: false,
      open: false,
    });
    useAssistant.getState().toggle();
    expect(useAssistant.getState().open).toBe(true);
    expect(useAssistant.getState().setupModalOpen).toBe(false);
  });

  it('shows full AI settings panel inside modal for admins and closes on Escape', () => {
    useAuthStore.setState({ can: ((perm: string) => perm === 'admin.users') as never });
    useAssistant.setState({ setupModalOpen: true });

    render(<AiSetupModal />);
    expect(screen.getByTestId('ai-setup-modal')).toBeTruthy();
    expect(screen.getByTestId('mock-assistant-settings')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useAssistant.getState().setupModalOpen).toBe(false);
  });

  it('shows friendly non-admin notice and API key / local Ollama guide for non-admins', () => {
    useAuthStore.setState({ can: (() => false) as never });
    useAssistant.setState({ setupModalOpen: true });

    render(<AiSetupModal />);
    expect(screen.getByTestId('ai-setup-non-admin-notice')).toBeTruthy();
    const guide = screen.getByTestId('admin-ai-key-guide');
    expect(guide.textContent).toContain('Anthropic Console');
    expect(guide.textContent).toContain('OpenAI Platform');
    expect(guide.textContent).toContain('Google AI Studio (Gemini)');
    expect(guide.textContent).toContain('OpenRouter');
    expect(guide.textContent).toContain('http://localhost:11434/v1');

    fireEvent.click(screen.getByTestId('ai-setup-modal-close'));
    expect(useAssistant.getState().setupModalOpen).toBe(false);
  });
});
