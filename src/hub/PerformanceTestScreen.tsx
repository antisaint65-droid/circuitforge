import { useEffect, useRef, useState } from 'react';
import { type BenchmarkLevel, type BenchmarkReport, type BenchmarkUpdate, endingWords, reportText } from '@/shared/benchmark/model';
import { routeHref } from '@/shared/navigation/routes';
import { useServices } from '@/shared/services/context';
import { Button, Choice, Section } from '@/shared/ui/controls';

const CHOICES: readonly { value: BenchmarkLevel; label: string; about: string }[] = [
  { value: 'light', label: 'Light', about: '25 and 100 components. Stops after 1 minute at most.' },
  { value: 'standard', label: 'Standard', about: '25 to 400 components. Stops after 2 minutes at most.' },
  { value: 'stress', label: 'Stress', about: '25 to 1,600 components, and one dense board. Stops after 6 minutes at most. The phone may get warm, and the page may stop answering for a second at a time.' },
];

/** Nothing here starts by itself, and leaving the page stops the test. */
export function PerformanceTestScreen() {
  const { benchmark } = useServices();
  const [level, setLevel] = useState<BenchmarkLevel>('light');
  const [running, setRunning] = useState<{ cancel(): void } | null>(null);
  const [update, setUpdate] = useState<BenchmarkUpdate | null>(null);
  const [report, setReport] = useState<BenchmarkReport | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const live = useRef<{ cancel(): void } | null>(null);

  useEffect(() => {
    let here = true;
    void benchmark.leftOver().then((found) => here && found && setReport((shown) => shown ?? found));
    return () => {
      here = false;
      live.current?.cancel();
    };
  }, [benchmark]);

  const start = () => {
    setReport(null);
    setMessage(null);
    setUpdate(null);
    const test = benchmark.start(level, box.current, setUpdate);
    live.current = test;
    setRunning(test);
    void test.done.then((result) => {
      live.current = null;
      setRunning(null);
      setReport(result);
    });
  };
  const copy = async () => {
    const words = report && reportText(report);
    if (!words) return;
    try {
      await navigator.clipboard.writeText(words);
      setMessage('Copied. Paste it where you want to send it.');
    } catch {
      text.current?.focus();
      text.current?.select();
      setMessage('This browser did not allow copying. The text is selected, so you can copy it yourself.');
    }
  };
  const chosen = CHOICES.find((c) => c.value === level)!;
  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <h1 className="text-3xl font-semibold">Performance test</h1>
      <p className="mt-2 text-muted">
        Measures how fast CircuitForge works on this device, with made-up projects in a storage of their own. Your projects are not opened or changed. Nothing is sent anywhere.
      </p>
      <Section title="Run a test">
        <div className="space-y-4">
          <fieldset disabled={running !== null}>
            <Choice label="How much" value={level} options={CHOICES} onChange={setLevel} />
          </fieldset>
          <p data-testid="level-about">{chosen.about}</p>
          <p className="text-muted">For figures worth comparing: charge the phone above 20 %, close other apps, turn off the phone’s own power saving, and keep this page open until the test ends.</p>
          {running ? (
            <div className="space-y-3">
              <p role="status" data-testid="benchmark-doing">
                {update?.doing ?? 'Getting ready'}…
              </p>
              <progress aria-label="Progress of the test" className="w-full" max={1} value={update?.fraction ?? 0} />
              <Button onClick={running.cancel}>Cancel the test</Button>
            </div>
          ) : (
            <Button look="primary" onClick={start}>
              Start the {chosen.label.toLowerCase()} test
            </Button>
          )}
          {/* The 3D part of the test draws here. It takes no room at other times. */}
          <div ref={box} aria-hidden="true" className={running ? 'h-64 w-full overflow-hidden rounded-lg bg-panel' : 'h-0'} />
        </div>
      </Section>
      {report && (
        <Section title="Result" action={<Button onClick={() => void copy()}>Copy the result</Button>}>
          <div className="space-y-3">
            <p data-testid="benchmark-ending" className={report.ending === 'complete' ? '' : 'text-warn'}>
              {endingWords(report)}
            </p>
            <p role="status" className="text-muted empty:hidden">
              {message}
            </p>
            <textarea ref={text} readOnly aria-label="The result, as it is copied" value={reportText(report)} rows={18} className="w-full rounded-md border border-line bg-panel p-3 font-mono text-sm" />
          </div>
        </Section>
      )}
      <p className="mt-6">
        <a href={routeHref({ page: 'preferences' })} className="text-gold underline underline-offset-4">
          Back to Settings
        </a>
      </p>
    </div>
  );
}
