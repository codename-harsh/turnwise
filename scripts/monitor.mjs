// Asks the live site like a visitor would and fails when it is down or slow. GitHub then sends an email.
const site = process.env.URL ?? 'https://turnwise-app.vercel.app';
const REQUESTS = 20;
const LIMIT_MS = Number(process.env.LIMIT_MS ?? 1_500);

const check = async (path) => {
  const times = [];
  for (let i = 0; i < REQUESTS; i++) {
    const start = performance.now();
    const response = await fetch(site + path, { signal: AbortSignal.timeout(15_000) });
    await response.arrayBuffer();
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const at = (q) => Math.round(times[Math.ceil(q * REQUESTS) - 1]);
  console.log(`${path}  p50 ${at(0.5)} ms  p95 ${at(0.95)} ms  slowest ${at(1)} ms`);
  return at(0.95);
};
const api = await check('/api/health'), page = await check('/');
if (Math.max(api, page) > LIMIT_MS) throw new Error(`slower than ${LIMIT_MS} ms`);
