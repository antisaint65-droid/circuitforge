import type { AppSettings, EducationMode } from '../settings/model';
import type { StudioId } from '../studio/ids';
import { LESSONS, type Lesson } from './lessons';

/** Where a lesson is being asked for. `hub` always follows the global mode. */
export type LearningPlace = StudioId | 'hub';

export function educationModeFor(settings: AppSettings, place: LearningPlace): EducationMode {
  const { mode, overrides } = settings.education;
  return place === 'hub' ? mode : (overrides[place] ?? mode);
}

export type LessonPresentation = 'open' | 'button' | 'hidden';

/**
 * Guided shows a lesson until it is closed; On Demand offers a button; Off
 * shows nothing. This decides about lessons only. Findings from validation
 * never pass through here.
 */
export function presentLesson(settings: AppSettings, place: LearningPlace, lessonId: string): LessonPresentation {
  const mode = educationModeFor(settings, place);
  if (mode === 'off') return 'hidden';
  if (mode === 'on_demand') return 'button';
  return settings.education.dismissed.includes(lessonId) ? 'button' : 'open';
}

export const findLesson = (id: string): Lesson | undefined => LESSONS[id];
export const lessonIdForRule = (ruleId: string): string => `rule:${ruleId}`;
