export interface WaitOptions {
  // probe reports whether `locally ci` is ready.
  probe: () => Promise<boolean>;
  // exited returns `locally ci`'s exit code once it has exited (null or
  // undefined while it's running, as a ChildProcess's exitCode is), so a
  // failed start is reported straight away.
  exited: () => number | null | undefined;
  timeoutMs: number;
  intervalMs: number;
}

// waitUntilReady polls probe until it succeeds, `locally ci` exits, or
// timeoutMs passes.
export async function waitUntilReady(options: WaitOptions): Promise<void> {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    const code = options.exited();
    if (code !== undefined && code !== null) {
      throw new Error(`locally ci exited with code ${code} before it was ready`);
    }
    let ready = false;
    try {
      ready = await options.probe();
    } catch {
      ready = false;
    }
    if (ready) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`locally ci did not become ready within ${Math.round(options.timeoutMs / 1000)}s`);
    }
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs));
  }
}
