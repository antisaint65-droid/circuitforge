import { useId, useState } from 'react';
import { findLesson, type LearningPlace, presentLesson } from '../education/engine';
import { useServices, useSettings } from '../services/context';
import { Button } from './controls';
import { Icon } from './Icon';

/** The one component that shows teaching material. It renders nothing when learning is Off. */
export function LessonCard({ place, lessonId }: { place: LearningPlace; lessonId: string }) {
  const settings = useSettings((s) => s.settings);
  const dismiss = useSettings((s) => s.dismissLesson);
  const recordProgress = useServices().progress((s) => s.record);
  const [asked, setAsked] = useState(false);
  const bodyId = useId();
  const lesson = findLesson(lessonId);
  const presentation = presentLesson(settings, place, lessonId);
  if (!lesson || presentation === 'hidden') return null;

  if (presentation === 'button' && !asked) {
    return (
      <button
        type="button"
        onClick={() => {
          setAsked(true);
          recordProgress(lessonId, 'opened');
        }}
        className="inline-flex min-h-11 items-center gap-2 text-left text-base text-learn hover:text-ink"
      >
        <Icon name="learn" className="size-5" />
        <span className="underline underline-offset-4">{lesson.title}</span>
      </button>
    );
  }
  return (
    <aside aria-labelledby={bodyId} className="flex gap-3 rounded-lg bg-learn-ground p-4 text-ink">
      <Icon name="learn" className="mt-0.5 size-5 text-learn" />
      <div className="min-w-0 flex-1">
        <h3 id={bodyId} className="font-semibold">
          {lesson.title}
        </h3>
        <p className="mt-1">{lesson.body}</p>
      </div>
      <Button
        look="quiet"
        label={`Close: ${lesson.title}`}
        className="-mt-2 -mr-2 self-start px-2"
        onClick={() => {
          setAsked(false);
          recordProgress(lessonId, 'finished');
          if (presentation === 'open') dismiss(lessonId);
        }}
      >
        <Icon name="close" className="size-5" />
      </Button>
    </aside>
  );
}
