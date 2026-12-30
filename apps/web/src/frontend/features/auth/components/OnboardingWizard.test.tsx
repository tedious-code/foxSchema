/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAuthStore } from '@/platform/authStore';
import { useUiStore } from '@/platform/uiStore';
import { OnboardingWizard } from './OnboardingWizard';

const completeOnboarding = vi.fn(async () => useAuthStore.setState({ status: 'ready' }));

beforeEach(() => {
  completeOnboarding.mockClear();
  useAuthStore.setState({ status: 'onboarding', busy: false, error: null, completeOnboarding });
  useUiStore.setState({ activeView: 'home' });
});

describe('the welcome question', () => {
  it('is the only one, and opens the screen that was picked', async () => {
    render(<OnboardingWizard />);
    fireEvent.click(screen.getByTestId('onboarding-goal-RUN_SQL'));
    await waitFor(() => expect(useUiStore.getState().activeView).toBe('sqlEditor'));
    expect(completeOnboarding).toHaveBeenCalledWith({ primaryGoal: 'RUN_SQL' });
  });

  it('can be skipped, which leaves people on Home', async () => {
    render(<OnboardingWizard />);
    fireEvent.click(screen.getByTestId('onboarding-skip'));
    await waitFor(() => expect(completeOnboarding).toHaveBeenCalledWith({}));
    expect(useUiStore.getState().activeView).toBe('home');
  });
});
