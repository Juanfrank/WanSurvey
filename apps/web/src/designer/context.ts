import type { VariableInfo } from '@wansurvey/logic';
import { createContext, useContext } from 'react';

/**
 * Variable types of the questionnaire being edited (from `buildModel`), so condition editors
 * can type-check what is typed. Null when the draft does not parse.
 */
export const TypeEnvContext = createContext<Record<string, VariableInfo> | null>(null);

export const useTypeVars = () => useContext(TypeEnvContext);

/**
 * True while the item being edited is one with no wording yet (just added): its problems (a
 * blank label, a missing text) wait until it is left, instead of greeting it in red. Publishing
 * still checks everything.
 */
export const QuietItemContext = createContext(false);

export const useQuietItem = () => useContext(QuietItemContext);
