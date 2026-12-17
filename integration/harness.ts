// Mini runner de testes executado dentro do Extension Host (sem mocha): suítes sequenciais, timeout por teste, relatório.
export interface TestContext {
  repoRoot: string;
}

export type TestFn = (ctx: TestContext) => Promise<void> | void;

interface RegisteredTest {
  name: string;
  fn: TestFn;
  timeoutMs: number;
}

export class Suite {
  readonly name: string;
  readonly tests: RegisteredTest[] = [];

  constructor(name: string) {
    this.name = name;
  }

  test(name: string, fn: TestFn, timeoutMs = 30_000): this {
    this.tests.push({ name, fn, timeoutMs });
    return this;
  }
}

export function suite(name: string): Suite {
  return new Suite(name);
}

export interface TestResult {
  suite: string;
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  error?: string;
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    const stack = (error.stack ?? '').split('\n').slice(0, 6).join('\n');
    return `${error.message}\n${stack}`;
  }
  return String(error);
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Tempo esgotado (${ms} ms): ${label}`)), ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Executa as suítes em ordem. Um teste que falha não impede os seguintes.
 * `only` filtra por substring "suite" ou "suite > teste".
 */
export async function runSuites(suites: Suite[], ctx: TestContext, options: { only?: string; log?: (line: string) => void } = {}): Promise<TestResult[]> {
  const log = options.log ?? ((line: string) => console.log(line));
  const results: TestResult[] = [];
  const only = options.only?.toLowerCase();

  for (const s of suites) {
    log(`\n[suite] ${s.name}`);
    for (const t of s.tests) {
      const full = `${s.name} > ${t.name}`;
      if (only && !full.toLowerCase().includes(only)) {
        results.push({ suite: s.name, name: t.name, status: 'skipped', durationMs: 0 });
        continue;
      }
      const started = Date.now();
      try {
        await withTimeout(Promise.resolve().then(() => t.fn(ctx)), t.timeoutMs, full);
        const durationMs = Date.now() - started;
        results.push({ suite: s.name, name: t.name, status: 'passed', durationMs });
        log(`  PASS  ${t.name} (${durationMs} ms)`);
      } catch (error) {
        const durationMs = Date.now() - started;
        const message = formatError(error);
        results.push({ suite: s.name, name: t.name, status: 'failed', durationMs, error: message });
        log(`  FAIL  ${t.name} (${durationMs} ms)\n        ${message.split('\n').join('\n        ')}`);
      }
    }
  }
  return results;
}
