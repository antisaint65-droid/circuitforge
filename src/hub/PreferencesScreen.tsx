import { useEffect, useState } from 'react';
import { useServices, useSettings } from '@/shared/services/context';
import type { EducationMode } from '@/shared/settings/model';
import { Button, Choice, Section, Select } from '@/shared/ui/controls';

const MODES: readonly { value: EducationMode; label: string; effect: string }[] = [
  { value: 'guided', label: 'Guided', effect: 'Short lessons appear next to what you are doing.' },
  { value: 'on_demand', label: 'On demand', effect: 'Lessons stay folded away until you tap one.' },
  { value: 'off', label: 'Off', effect: 'No lessons.' },
];

export function PreferencesScreen() {
  const { studios, storageDurable } = useServices();
  const state = useSettings((s) => s);
  const { units, education } = state.settings;
  const global = MODES.find((m) => m.value === education.mode);
  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <h1 className="text-3xl font-semibold">Settings</h1>
      {state.saveFailed && (
        <p role="alert" className="mt-3 text-danger">
          Your last settings change could not be saved on this device.
        </p>
      )}
      <Section title="Learning">
        <Choice label="Everywhere" value={education.mode} options={MODES} onChange={state.setEducationMode} />
        <p className="mt-2">{global?.effect}</p>
        <p className="mt-1 text-muted">Errors, design-rule checks and safety warnings always show, in every mode.</p>
        <h3 className="mt-6 mb-2 font-semibold">For one studio</h3>
        <div className="space-y-2">
          {studios.map((studio) => (
            <Select
              key={studio.id}
              label={studio.shortName}
              value={education.overrides[studio.id] ?? 'inherit'}
              options={[{ value: 'inherit' as const, label: `Same (${global?.label})` }, ...MODES]}
              onChange={(value) => state.setStudioOverride(studio.id, value === 'inherit' ? null : value)}
            />
          ))}
        </div>
        <Button className="mt-4" disabled={education.dismissed.length === 0} onClick={state.resetLessons}>
          Show closed lessons again
        </Button>
      </Section>
      <Section title="Units">
        <Choice
          label="Lengths in new and existing projects, unless a project sets its own"
          value={units}
          options={[
            { value: 'mm', label: 'Millimetres' },
            { value: 'mil', label: 'Mils' },
          ]}
          onChange={state.setUnits}
        />
      </Section>
      <Section title="Storage">
        <StorageStatus durable={storageDurable} />
      </Section>
    </div>
  );
}

function StorageStatus({ durable }: { durable: boolean }) {
  const [status, setStatus] = useState<{ usedMb: number; persisted: boolean } | null>(null);
  const read = async () => {
    const estimate = await navigator.storage.estimate();
    setStatus({ usedMb: (estimate.usage ?? 0) / 1_048_576, persisted: await navigator.storage.persisted() });
  };
  useEffect(() => {
    read().catch(() => setStatus(null));
  }, []);
  if (!durable) return <p className="text-warn">This browser is blocking storage. Projects are lost when you close the page.</p>;
  return (
    <div className="space-y-3">
      <p>
        Projects are stored only on this device{status ? `, using ${status.usedMb.toFixed(1)} MB` : ''}. Clearing browser
        data deletes them, so save backup files of work you care about.
      </p>
      {status &&
        (status.persisted ? (
          <p className="text-muted">The browser has agreed not to clear this data by itself.</p>
        ) : (
          <Button
            onClick={() => {
              navigator.storage
                .persist()
                .then(read)
                .catch(() => undefined);
            }}
          >
            Ask the browser to keep this data
          </Button>
        ))}
    </div>
  );
}
