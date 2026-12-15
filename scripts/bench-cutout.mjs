// Runs the cut-out splat benchmark (scripts/bench/cutout.html) in the managed
// browser. Browser scripts are limited to about 110 s, so it runs in steps:
//   BENCH_ACTION=start BENCH_QUERY='cut=door&prune=1'   opens the page and returns
//   BENCH_ACTION=read                                    the result, or the log so far
//   BENCH_ACTION=close
export default async function ({ page }) {
  const pages = () =>
    page
      .context()
      .pages()
      .filter((p) => p.url().includes('/scripts/bench/cutout.html'));
  const action = process.env.BENCH_ACTION ?? 'read';
  if (action === 'start') {
    for (const p of pages()) await p.close();
    const bench = await page.context().newPage();
    await bench.goto(new URL('/scripts/bench/cutout.html?' + (process.env.BENCH_QUERY ?? ''), page.url()).href);
    return 'started';
  }
  const bench = pages()[0];
  if (!bench) return JSON.stringify({ error: 'no benchmark page open' });
  if (action === 'close') {
    await bench.close();
    return 'closed';
  }
  return JSON.stringify(
    await bench.evaluate(
      () => window.benchResult ?? { running: true, log: document.getElementById('log')?.textContent ?? '' },
    ),
  );
}
