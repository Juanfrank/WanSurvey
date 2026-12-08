export const FREQUENCIES = ['period', 'daily', 'business_days', 'weekly', 'monthly'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export type GoalState = 'upcoming' | 'on_track' | 'behind' | 'met' | 'missed' | 'rest';

/** A goal of a project with its progress, as `GET /projects/:id/goals` returns it. */
export interface Goal {
  id: string;
  /** Null: the whole team. */
  userId: string | null;
  name: string | null;
  frequency: Frequency;
  questionnaireId: string | null;
  startsOn: string;
  endsOn: string;
  target: number;
  windowFrom: string | null;
  windowTo: string | null;
  completes: number;
  percent: number;
  expectedByToday: number;
  periodCompletes: number;
  periodTarget: number;
  state: GoalState;
}
