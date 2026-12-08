export { pickText as pick } from '@wansurvey/schema';

/** DOM-safe id fragment for an answer key such as `HH[2].AGE`. */
export function keyId(key: string): string {
  return key.replace(/[^A-Za-z0-9_-]/g, '-');
}
