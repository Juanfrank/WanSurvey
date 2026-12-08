import type { PlanCheck } from '@wansurvey/logic';
import {
  NONPROBABILITY_METHODS,
  PROBABILITY_METHODS,
  SPECIAL_METHODS,
  type SamplingPlanInput,
} from '@wansurvey/schema/sampling';

export type Plan = SamplingPlanInput;
export type Family = Plan['design']['family'];
export type Method = Plan['design']['method'];

export interface Sampling {
  plan: Plan;
  status: 'draft' | 'selected';
  seed: string | null;
  selectedAt: string | null;
  result: unknown;
  checks: PlanCheck[];
  frame: {
    units: number;
    eligible: number;
    excluded: number;
    strata: number;
    smallestStratum: number | null;
    clusters: number;
    byStratum: { stratum: string; units: number }[];
    sources: { label: string; units: number }[];
    /** Units left out by the cross-case checks. */
    crossChecked?: number;
  };
  cases: Record<string, number>;
  reservesLeft: number;
  unitsLeft: number;
  fields: string[];
}

export interface Preview {
  errors: PlanCheck[];
  selected: number;
  reserves: number;
  strata: { stratum: string; population: number; selected: number; reserve: number }[];
  warnings: string[];
  prob: { min: number; max: number } | null;
}

export const METHODS: Record<Family, readonly [Method, ...Method[]]> = {
  probability: PROBABILITY_METHODS,
  nonprobability: NONPROBABILITY_METHODS,
  special: SPECIAL_METHODS,
  census: ['census'],
};

/** What a layer needs of a save mutation. */
export interface Mutate {
  mutate: (p: Plan) => void;
  isPending: boolean;
}
