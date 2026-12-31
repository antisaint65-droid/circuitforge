/** The performance test: what it can do, and what it reports. The test itself is only loaded when someone starts it (`run.ts`). */
export type BenchmarkLevel = 'light' | 'standard' | 'stress';
export interface BenchmarkStep {
  parts: number;
  dense?: true;
}
export const LEVELS: Record<BenchmarkLevel, { steps: readonly BenchmarkStep[]; limitMs: number }> = {
  light: { steps: [{ parts: 25 }, { parts: 100 }], limitMs: 60_000 },
  standard: { steps: [{ parts: 25 }, { parts: 100 }, { parts: 400 }], limitMs: 120_000 },
  stress: { steps: [{ parts: 25 }, { parts: 100 }, { parts: 400 }, { parts: 400, dense: true }, { parts: 1000 }, { parts: 1600 }], limitMs: 360_000 },
};

/** Milliseconds, unless the name says otherwise. Null where this browser does not say. */
export interface StepResult extends BenchmarkStep {
  pads: number;
  tracks: number;
  vias: number;
  layers: number;
  load: number;
  /** The middle one of several edits. */
  edit: number;
  worstEdit: number;
  save: number;
  firstChecks: number;
  allChecks: number;
  /** The longest time without a new picture on the page while editing. */
  longestPause: number;
  /** All checks again, while a synthetic load runs beside them. */
  allChecksBesideLoad: number;
  pauseBesideLoad: number;
  /** From stopping a synthetic load until it has ended. */
  cancelLoad: number;
  draw: { build: number; middle: number; worst: number } | null;
}
export interface BenchmarkReport {
  level: BenchmarkLevel;
  startedAt: number;
  /** Only `complete` covers everything that was asked for. */
  ending: 'complete' | 'cancelled' | 'left_screen' | 'out_of_time' | 'failed' | 'interrupted';
  problem: string | null;
  steps: StepResult[];
  /** Sizes that were not finished, and have no figures. */
  missing: BenchmarkStep[];
  /** After the sizes: starting a worker, and what is left after ten loads were started and stopped. */
  workerStart: number | null;
  memoryMb: { before: number; after: number } | null;
  /** Null when it was not checked. False would mean that something was left behind. */
  cleanedUp: boolean | null;
  device: DeviceFacts;
}
/** What the browser says about the phone. Shown to the person, and sent nowhere. */
export interface DeviceFacts {
  app: string;
  browser: string;
  cores: number | null;
  memoryGb: number | null;
  screen: string;
  profile: string;
  rendering: string;
  /** True when the browser says that a program, and not a person, is using it. */
  automated: boolean;
}
export interface BenchmarkUpdate {
  doing: string;
  /** From 0 to 1. */
  fraction: number;
  report: BenchmarkReport;
}
export interface BenchmarkService {
  /** One at a time. Nothing starts it but a call. */
  start(level: BenchmarkLevel, box: HTMLElement | null, onUpdate: (update: BenchmarkUpdate) => void): { done: Promise<BenchmarkReport>; cancel(): void };
  /** A test that never came to its end, because the app was closed or stopped. Clears up after it, and tells of it once. */
  leftOver(): Promise<BenchmarkReport | null>;
}

const ENDINGS: Record<BenchmarkReport['ending'], string> = {
  complete: 'Complete.',
  cancelled: 'NOT COMPLETE: cancelled.',
  left_screen: 'NOT COMPLETE: stopped because the app went out of sight.',
  out_of_time: 'NOT COMPLETE: stopped at the time limit.',
  failed: 'NOT COMPLETE: stopped by a problem.',
  interrupted: 'NOT COMPLETE: the app closed or was stopped during the test.',
};
export const endingWords = (r: BenchmarkReport): string => `${ENDINGS[r.ending]}${r.problem ? ` ${r.problem}` : ''}`;
export const stepName = (s: BenchmarkStep): string => `${s.parts.toLocaleString('en')} components${s.dense ? ', dense, 8 layers' : ''}`;
const ms = (n: number | null) => (n === null ? 'not known' : n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`);

export const ROWS: readonly { label: string; of: (s: StepResult) => string }[] = [
  { label: 'Open the project', of: (s) => ms(s.load) },
  { label: 'One edit, until it is accepted', of: (s) => `${ms(s.edit)} (slowest ${ms(s.worstEdit)})` },
  { label: 'Save', of: (s) => ms(s.save) },
  { label: 'First check results', of: (s) => ms(s.firstChecks) },
  { label: 'All check results', of: (s) => ms(s.allChecks) },
  { label: 'Longest pause of the page', of: (s) => ms(s.longestPause) },
  { label: 'All checks beside a synthetic load', of: (s) => ms(s.allChecksBesideLoad) },
  { label: 'Longest pause beside a synthetic load', of: (s) => ms(s.pauseBesideLoad) },
  { label: 'Stopping a synthetic load', of: (s) => ms(s.cancelLoad) },
  { label: '3D: building the board', of: (s) => (s.draw ? ms(s.draw.build) : 'not measured') },
  { label: '3D: one picture', of: (s) => (s.draw ? `${ms(s.draw.middle)} (slowest ${ms(s.draw.worst)})` : 'not measured') },
];

/** Exactly what is copied. The page shows the same text, so nobody copies something they have not seen. */
export function reportText(r: BenchmarkReport): string {
  const d = r.device;
  return [
    `CircuitForge performance test, ${r.level}`,
    endingWords(r),
    `${new Date(r.startedAt).toISOString()} · app ${d.app}`,
    d.automated ? 'Run by an automated browser, not by a person on a phone.' : 'Run in a browser by a person. Whether it is a phone is for the reader to judge from the next lines.',
    `Browser: ${d.browser}`,
    `Cores: ${d.cores ?? 'not known'} · memory: ${d.memoryGb === null ? 'not known' : `${d.memoryGb} GB or more`} · screen: ${d.screen}`,
    `Profile: ${d.profile} · rendering: ${d.rendering}`,
    'Projects are made up. The load is synthetic and says nothing about the speed of a circuit simulator.',
    ...r.steps.flatMap((s) => ['', `${stepName(s)} (${s.pads.toLocaleString('en')} pads, ${s.tracks.toLocaleString('en')} tracks, ${s.vias.toLocaleString('en')} vias)`, ...ROWS.map((row) => `  ${row.label}: ${row.of(s)}`)]),
    ...(r.missing.length ? ['', `Not measured: ${r.missing.map(stepName).join('; ')}`] : []),
    '',
    `Starting a worker: ${ms(r.workerStart)}`,
    `Page memory before and after ten stopped loads: ${r.memoryMb ? `${r.memoryMb.before.toFixed(1)} MB and ${r.memoryMb.after.toFixed(1)} MB (the browser's rough figure)` : 'not known'}`,
    `Temporary data removed: ${r.cleanedUp === null ? 'not checked' : r.cleanedUp ? 'yes' : 'NO'}`,
  ].join('\n');
}
