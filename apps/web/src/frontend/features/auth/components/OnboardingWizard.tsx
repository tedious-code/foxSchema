import React, { useState } from 'react';
import { Loader2, Table2, Eye, FunctionSquare, Code, Database, Terminal, Workflow } from 'lucide-react';
import { useAuthStore } from '@/platform/authStore';
import { useUiStore } from '@/platform/uiStore';
import { landingForGoal } from '../lib/onboardingLanding';

const GOALS: { id: string; label: string; icon: React.ReactNode }[] = [
  { id: 'COMPARE_SCHEMAS', label: 'Compare schemas & plan migrations', icon: <Table2 className="w-5 h-5" /> },
  { id: 'RUN_SQL', label: 'Run SQL queries & inspect data', icon: <Terminal className="w-5 h-5" /> },
  { id: 'AUTOMATE_WORKFLOWS', label: 'Build ELT & DBA automation workflows', icon: <Workflow className="w-5 h-5" /> },
  { id: 'GENERATE_SQL', label: 'Generate migration SQL', icon: <Code className="w-5 h-5" /> },
  { id: 'EXPLORE_DATABASE', label: 'Explore a database', icon: <Eye className="w-5 h-5" /> },
  { id: 'CREATE_DOCUMENTATION', label: 'Browse & document a schema', icon: <FunctionSquare className="w-5 h-5" /> },
];

/**
 * The one question a new account gets: where to start. It is optional, and
 * asks only what Fox acts on.
 */
export const OnboardingWizard: React.FC = () => {
  const { completeOnboarding, busy, error } = useAuthStore();
  const [picked, setPicked] = useState<string>();

  const finish = async (goal?: string) => {
    setPicked(goal);
    await completeOnboarding(goal ? { primaryGoal: goal } : {});
    if (useAuthStore.getState().status !== 'ready') return;
    const landing = landingForGoal(goal);
    if (!landing) return;
    const ui = useUiStore.getState();
    if (landing.syncPane) ui.setSyncPane(landing.syncPane);
    ui.setActiveView(landing.view);
  };

  return (
    <div className="h-screen flex items-center justify-center bg-slate-950 text-slate-100 p-4">
      <div className="w-full max-w-2xl">
        <h2 className="text-lg font-bold text-center mb-6">What would you like to do first?</h2>
        <div className="grid grid-cols-1 gap-3">
          {GOALS.map((g) => (
            <button
              key={g.id}
              type="button"
              disabled={busy}
              data-testid={`onboarding-goal-${g.id}`}
              onClick={() => void finish(g.id)}
              className="flex items-center gap-3 px-4 py-3 rounded-lg border border-slate-800 bg-slate-900/60 hover:border-cyan-500/40 hover:bg-cyan-500/5 text-sm font-semibold text-slate-200 transition cursor-pointer disabled:opacity-60"
            >
              <span className="text-cyan-400">{g.icon}</span>
              {g.label}
              {busy && picked === g.id && <Loader2 className="w-4 h-4 animate-spin ml-auto" />}
            </button>
          ))}
        </div>

        <div className="mt-6 flex justify-center">
          <button
            type="button"
            data-testid="onboarding-skip"
            disabled={busy}
            onClick={() => void finish()}
            className="text-xs font-semibold text-slate-400 hover:text-slate-200 disabled:opacity-50"
          >
            {busy && picked === undefined ? 'Skipping…' : 'Skip — take me to the app'}
          </button>
        </div>
        {error && <p role="alert" className="mt-4 text-xs text-rose-400 text-center">{error}</p>}

        <div className="flex items-center justify-center gap-1.5 mt-8 text-slate-600">
          <Database className="w-3.5 h-3.5" />
          <span className="text-[10px] uppercase tracking-wider">FoxSchema</span>
        </div>
      </div>
    </div>
  );
};
