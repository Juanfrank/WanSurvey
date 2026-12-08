/**
 * A value the code knows is there (an invariant the type cannot see, such as an index inside a
 * loop's bounds or a key just set in a map). Instead of `value!`, which lets `undefined` travel
 * on and fail later somewhere else, this stops at once and says what was expected.
 */
export function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Expected ${what}`);
  return value;
}
