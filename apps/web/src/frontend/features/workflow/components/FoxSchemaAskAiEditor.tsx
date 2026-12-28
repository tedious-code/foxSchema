/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `transform.foxschema.ai` — one question to FoxSchema's AI
 * assistant about the records of the step before it.
 */
import { useAssistant } from '@/features/assistant';
import { SavedConnectionPicker, resolveRawId, useSavedConnections } from './SavedConnectionPicker';
import { hasSecretTemplate } from '../lib/secretTemplate';
import { Input } from './controls';

const LEGACY_MODES = new Set(['auto', 'fast', 'save', 'standard', 'deep']);

interface Props {
  config: Record<string, unknown>;
  onConfigChange: (next: Record<string, unknown>) => void;
}

export function FoxSchemaAskAiEditor({ config, onConfigChange }: Props) {
  const saved = useSavedConnections();
  const status = useAssistant((s) => s.status);
  const instruction = typeof config.instruction === 'string' ? config.instruction : '';
  const maxRecords = typeof config.maxRecords === 'number' ? config.maxRecords : 20;
  const rawModel = typeof config.model === 'string' ? config.model.trim() : '';
  const selectedModel = rawModel && !LEGACY_MODES.has(rawModel) ? rawModel : '';
  const defaultChoice = status.models.find((m) => m.id === status.defaultModel) ?? status.models[0];
  const providers = [...new Set(status.models.map((m) => m.provider))];
  const groupByProvider = providers.length > 1;
  const isCustomOrUnavailable = selectedModel !== '' && !status.models.some((m) => m.id === selectedModel);

  const handleModelChange = (value: string) => {
    const { mode: _legacyMode, model: _prevModel, ...rest } = config;
    onConfigChange(value ? { ...rest, model: value } : rest);
  };

  return (
    <div className="sql-pipe-editor">
      <SavedConnectionPicker
        label="About the connection"
        testId="foxschema-ask-ai-connection"
        connectionId={resolveRawId(config.connectionId)}
        saved={saved}
        onSelect={(id) => onConfigChange({ ...config, connectionId: id })}
      />
      <label>What to do with the records</label>
      <textarea
        aria-label="What to do with the records"
        data-testid="workflow-ask-ai-instruction"
        maxLength={4000}
        rows={5}
        placeholder="Say in three short sentences what stands out."
        value={instruction}
        onChange={(ev) => onConfigChange({ ...config, instruction: ev.target.value })}
      />
      {hasSecretTemplate(instruction) && (
        <div className="field-error" data-testid="workflow-ask-ai-secret-error">
          The instruction cannot reference <code>{'{{secrets.*}}'}</code>.
        </div>
      )}
      <label>Records to send, at most 50</label>
      <Input
        aria-label="Records to send"
        data-testid="workflow-ask-ai-max-records"
        type="number"
        min={1}
        max={50}
        value={maxRecords}
        onChange={(ev) => onConfigChange({ ...config, maxRecords: Math.min(50, Math.max(1, Math.floor(Number(ev.target.value)) || 1)) })}
      />
      <label>Model</label>
      <select
        aria-label="Model"
        data-testid="workflow-ask-ai-model"
        value={selectedModel}
        onChange={(ev) => handleModelChange(ev.target.value)}
      >
        <option value="">Workspace default{defaultChoice ? ` (${defaultChoice.label})` : ''}</option>
        {isCustomOrUnavailable && <option value={selectedModel}>{selectedModel} (unavailable)</option>}
        {groupByProvider
          ? providers.map((provider) => (
              <optgroup key={provider} label={provider}>
                {status.models
                  .filter((m) => m.provider === provider)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
              </optgroup>
            ))
          : status.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
      </select>
      <div className="hint">
        Each run sends the first records to the AI your admin set up, without asking anyone. An admin has to allow it in
        App users &amp; roles → AI, for this connection too. The step hands on one record with <code>answer</code>. With
        no records it asks nothing. A dry run skips it.
      </div>
    </div>
  );
}
