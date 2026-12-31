import { useEffect, useState } from 'react';
import { routeHref } from '@/shared/navigation/routes';
import type { ResourceProfile } from '@/shared/resources/manager';
import { useServices, useSettings } from '@/shared/services/context';
import type { EducationMode } from '@/shared/settings/model';
import { PLACEHOLDER_VIEWS, preference, type THEMES } from '@/shared/settings/model';
import type { StudioId } from '@/shared/studio/ids';
import { Button, Choice, Section, Select } from '@/shared/ui/controls';

const MODES: readonly { value: EducationMode; label: string; effect: string }[] = [
  { value: 'guided', label: 'Guided', effect: 'Short lessons appear next to what you are doing.' },
  { value: 'on_demand', label: 'On demand', effect: 'Lessons stay folded away until you tap one.' },
  { value: 'off', label: 'Off', effect: 'No lessons.' },
];

const THEME_NAMES: readonly { value: (typeof THEMES)[number]; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'contrast', label: 'High contrast' },
  { value: 'system', label: 'Same as device' },
];

const PROFILES: readonly { value: ResourceProfile; label: string; effect: string }[] = [
  { value: 'performance', label: 'Performance', effect: 'Saves battery and keeps touch quick: lighter graphics, one heavy job at a time, and background work waits.' },
  { value: 'balanced', label: 'Balanced', effect: 'Normal graphics and background work.' },
  { value: 'high_fidelity', label: 'High Fidelity', effect: 'The sharpest 3D picture, and more time and room for heavy work. Uses more battery. On a low battery it eases off like Performance.' },
];

export function PreferencesScreen() {
  const { studios, storageDurable } = useServices();
  const state = useSettings((s) => s);
  const { settings, setPreference } = state;
  const { units, education } = settings;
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
      <Section title="Appearance">
        <div className="space-y-4">
          <Select
            label="Theme"
            value={preference(settings, 'theme')}
            options={THEME_NAMES}
            onChange={(value) => setPreference('theme', value)}
          />
          <Choice
            label="Motion"
            value={preference(settings, 'motion')}
            options={[
              { value: 'system', label: 'Same as device' },
              { value: 'reduced', label: 'Reduced' },
            ]}
            onChange={(value) => setPreference('motion', value)}
          />
        </div>
      </Section>
      <Section title="Performance">
        <div className="space-y-4">
          <Choice
            label="Profile"
            value={preference(settings, 'profile')}
            options={PROFILES}
            onChange={(value) => setPreference('profile', value)}
          />
          <p data-testid="profile-effect">{PROFILES.find((p) => p.value === preference(settings, 'profile'))?.effect}</p>
          <Choice
            label="Rendering quality"
            value={preference(settings, 'rendering')}
            options={[
              { value: 'auto', label: 'Automatic' },
              { value: 'full', label: 'Full' },
              { value: 'reduced', label: 'Reduced' },
            ]}
            onChange={(value) => setPreference('rendering', value)}
          />
          <BudgetInUse />
          <p>
            <a href={routeHref({ page: 'benchmark' })} className="text-gold underline underline-offset-4">
              Performance test
            </a>
          </p>
        </div>
      </Section>
      <Section title="Working without internet">
        <OfflineSettings />
      </Section>
      <Section title="Each studio">
        <StudioOptions />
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

/** What the resource manager is doing now, so a choice here visibly changes something. */
function BudgetInUse() {
  const { resources } = useServices();
  const [budget, setBudget] = useState(resources.budget);
  useEffect(() => {
    setBudget(resources.budget());
    return resources.subscribe(setBudget);
  }, [resources]);
  return (
    <p data-testid="budget" className="text-muted">
      In use now: {budget.renderQuality} rendering, up to {budget.maxJobs} heavy {budget.maxJobs === 1 ? 'job' : 'jobs'} at once,
      background work {budget.backgroundPaused ? 'paused' : 'allowed'}. Reduced rendering turns off animation, and draws the
      3D board with fewer dots, no shadows and at most 30 pictures a second. Engineering checks always run at once, whatever you choose, and no profile changes how exactly anything is computed.
    </p>
  );
}

function OfflineSettings() {
  const { offline } = useServices();
  const { status, updateReady } = offline();
  const choice = useSettings((s) => preference(s.settings, 'offline'));
  const setPreference = useSettings((s) => s.setPreference);
  const [message, setMessage] = useState<string | null>(null);
  if (status === 'unsupported') return <p className="text-muted">This browser cannot keep a copy of the app here.</p>;
  const words = {
    off: 'No copy is kept. The app needs internet to open. Your projects stay on this device either way.',
    preparing: 'Saving a copy of the app…',
    ready: 'The app is saved on this device and opens without internet.',
    failed: 'A copy could not be saved. The app still works while you have internet.',
  }[status];
  return (
    <div className="space-y-3">
      <Choice
        label="Copy of the app"
        value={choice}
        options={[
          { value: 'keep', label: 'Keep a copy' },
          { value: 'online_only', label: 'Internet only' },
        ]}
        onChange={(value) => setPreference('offline', value)}
      />
      <p data-testid="offline-status">{words}</p>
      {status === 'ready' && <p className="text-sm text-muted">The 3D view is a larger download. It joins the copy the first time you open a board.</p>}
      {updateReady ? (
        <Button look="primary" onClick={offline.useUpdate}>
          Restart into the new version
        </Button>
      ) : (
        status === 'ready' && (
          <Button
            onClick={() => {
              setMessage('Checking…');
              offline.checkForUpdate().then(
                () => setMessage('Checked. If there is a new version, a button to use it appears here.'),
                () => setMessage('Could not check. Are you connected to the internet?'),
              );
            }}
          >
            Check for a new version
          </Button>
        )
      )}
      <p role="status" className="text-muted empty:hidden">
        {updateReady ? 'A new version is ready.' : message}
      </p>
    </div>
  );
}

function StudioOptions() {
  const { studios } = useServices();
  const saved = useSettings((s) => s.settings.studios);
  const setStudioSetting = useSettings((s) => s.setStudioSetting);
  // A finished studio opens on its real tools, so this choice is only for the placeholders.
  const planned = studios.filter((s) => s.status === 'planned');
  const [studio, setStudio] = useState<StudioId>((planned[0] ?? studios[0]!).id);
  const names = { plan: 'Planned tools', data: 'Project data' } as const;
  return (
    <div className="space-y-4">
      <Select
        label="Studio"
        value={studio}
        options={planned.map((s) => ({ value: s.id, label: s.shortName }))}
        onChange={setStudio}
      />
      <Choice
        label="Shows first"
        value={saved?.[studio]?.opensOn ?? 'plan'}
        options={PLACEHOLDER_VIEWS.map((value) => ({ value, label: names[value] }))}
        onChange={(opensOn) => setStudioSetting(studio, { opensOn })}
      />
      <p className="text-muted">More options arrive with each studio. Lessons for one studio are under Learning.</p>
    </div>
  );
}
