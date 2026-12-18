export class TimeoutError extends Error {}

/** Runs fn with a per-attempt timeout and bounded exponential backoff. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: { attempts?: number; timeoutMs?: number; baseDelayMs?: number } = {}) {
  const attempts = opts.attempts ?? 3;
  const timeoutMs = opts.timeoutMs ?? 3000;
  const base = opts.baseDelayMs ?? 200;
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        fn(i),
        new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new TimeoutError(`timed out after ${timeoutMs}ms`)), timeoutMs); }),
      ]);
    } catch (e) {
      last = e;
      if (i < attempts) await new Promise((r) => setTimeout(r, base * 2 ** (i - 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}
