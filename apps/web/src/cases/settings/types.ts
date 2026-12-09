import type { ProjectSettings } from '@wansurvey/schema';

/** What a block of the settings form needs: the form being edited and how to change it. */
export interface SettingsBlockProps {
  form: ProjectSettings;
  setForm: (form: ProjectSettings) => void;
}
