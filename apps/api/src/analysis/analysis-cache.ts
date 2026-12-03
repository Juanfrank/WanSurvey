/**
 * The memory behind the analysis cache: a least-recently-used map bounded by an estimate of the
 * bytes its values hold (not by a count of entries, since one project's data can weigh a
 * thousand times another's), and a way for concurrent requests to share one build.
 */
export class ByteLru<V> {
  private readonly entries = new Map<string, { value: V; bytes: number }>();
  private used = 0;

  constructor(readonly maxBytes: number) {}

  /** Bytes held now (estimated). */
  get bytes() {
    return this.used;
  }

  get size() {
    return this.entries.size;
  }

  /** The value, without marking it used. */
  peek(key: string): V | undefined {
    return this.entries.get(key)?.value;
  }

  /** The value, marked as just used. */
  get(key: string): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    this.entries.delete(key);
    this.entries.set(key, e);
    return e.value;
  }

  /**
   * Keeps a value, evicting the least recently used ones until it fits. A value larger than the
   * whole budget is not kept (and any older value under its key goes): false.
   */
  set(key: string, value: V, bytes: number): boolean {
    this.delete(key);
    if (bytes > this.maxBytes) return false;
    this.entries.set(key, { value, bytes });
    this.used += bytes;
    this.evict();
    return true;
  }

  /** A kept value grew or shrank (a table added to it): the budget is checked again. */
  resize(key: string, bytes: number): boolean {
    const e = this.entries.get(key);
    if (!e) return false;
    if (bytes > this.maxBytes) {
      this.delete(key);
      return false;
    }
    this.used += bytes - e.bytes;
    e.bytes = bytes;
    // Most recently used, so the evictions below take the others first.
    this.entries.delete(key);
    this.entries.set(key, e);
    this.evict();
    return true;
  }

  delete(key: string) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.used -= e.bytes;
  }

  private evict() {
    while (this.used > this.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.delete(oldest.value);
    }
  }
}

/**
 * One build per key at a time: a request that asks while the same build runs waits for it
 * instead of reading all the data again (ten viewers opening a shared link at once read it
 * once). A failure reaches every waiter and is not remembered.
 */
export class Coalescer<V> {
  private readonly running = new Map<string, Promise<V>>();

  get pending() {
    return this.running.size;
  }

  run(key: string, build: () => Promise<V>): Promise<V> {
    const now = this.running.get(key);
    if (now) return now;
    const p = (async () => {
      try {
        return await build();
      } finally {
        this.running.delete(key);
      }
    })();
    this.running.set(key, p);
    return p;
  }
}

/**
 * The bytes of a long list, from an even sample of its items scaled up: the items of a dataset
 * or a table are alike, and walking every value of a large project would hold the event loop.
 */
export function estimateListBytes(items: readonly unknown[], sample = 500): number {
  if (items.length <= sample) return estimateBytes(items);
  const step = items.length / sample;
  let total = 0;
  for (let k = 0; k < sample; k++) total += estimateBytes(items[Math.floor(k * step)]);
  return 32 + 8 * items.length + Math.ceil((total / sample) * items.length);
}

/**
 * A rough count of the bytes a value takes in V8's heap: strings at two bytes a character,
 * numbers and references at eight, a fixed overhead per object and array. Close enough to keep
 * a cache within its budget; walked without recursion, so no nesting can overflow the stack.
 */
export function estimateBytes(value: unknown): number {
  let total = 0;
  const stack: unknown[] = [value];
  while (stack.length) {
    const v = stack.pop();
    switch (typeof v) {
      case 'string':
        total += 16 + 2 * v.length;
        break;
      case 'number':
      case 'boolean':
      case 'bigint':
        total += 8;
        break;
      case 'object':
        if (v === null) total += 8;
        else if (v instanceof Date) total += 48;
        else if (Array.isArray(v)) {
          total += 32 + 8 * v.length;
          for (const x of v) stack.push(x);
        } else if (v instanceof Map) {
          total += 64;
          for (const [k, x] of v) stack.push(k, x);
        } else {
          total += 32;
          for (const k in v) {
            // Keys of parsed JSON are shared strings: a slot each, not a copy.
            total += 16;
            stack.push((v as Record<string, unknown>)[k]);
          }
        }
        break;
      default:
        total += 8;
    }
  }
  return total;
}
