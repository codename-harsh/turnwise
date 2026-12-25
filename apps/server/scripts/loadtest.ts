/**
 * How long does it take from "Next" until every open phone knows? One clinic, many patients.
 *   npm run loadtest -- 2000
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { clinicDay, HybridClock, newId, sessionId, type ClinicInfo, type EventBody } from '@turnwise/core';

const phones = Number(process.argv[2] ?? 1_000), presses = 20, tokens = 60, port = 4_600;
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../src/main.ts', import.meta.url))], {
  env: { ...process.env, PORT: String(port), DATA_DIR: 'memory://', NODE_ENV: 'development' }, stdio: ['ignore', 'ignore', 'inherit'],
});
try {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
    if (i > 100) throw new Error('server did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  const created = await fetch(`${base}/api/clinics`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Load', doctor: 'Dr', averageMinutes: 6, deviceName: 'd' }) });
  const cookie = created.headers.get('set-cookie')!.split(';')[0]!;
  const { device, clinic } = await created.json() as { device: { id: string }; clinic: ClinicInfo };
  const clock = new HybridClock(device.id), session = sessionId(clinic.queues[0]!.id, clinicDay(Date.now()));
  const send = async (bodies: EventBody[]) => {
    const at = Date.now();
    const r = await fetch(`${base}/api/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ session, cursor: 1e6, events: bodies.map((body) => ({ id: newId(), device: device.id, hlc: clock.tick(at), at, body })) }) });
    if (!r.ok) throw new Error(await r.text());
  };
  const ids = Array.from({ length: tokens }, () => newId());
  await send(ids.map((token, i) => ({ type: 'issue', token, lane: 'A', n: i + 1 })));

  let onMessage: (now: string) => void = () => {};
  let open = 0;
  const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
  for (let i = 0; i < phones; i += 100) {
    await Promise.all(Array.from({ length: Math.min(100, phones - i) }, (_, k) => new Promise<void>((resolve, reject) => {
      http.get(`${base}/api/t/${ids[(i + k) % tokens]}/live`, { agent }, (r) => {
        open++;
        resolve();
        r.on('data', (chunk: Buffer) => { const m = /"nowServing":"(\d+)"/.exec(chunk.toString()); if (m) onMessage(m[1]!); });
      }).on('error', reject);
    })));
  }

  const delays: number[] = [];
  for (let n = 1; n <= presses; n++) {
    let left = open;
    const all = new Promise<void>((resolve) => { const started = performance.now(); onMessage = (now) => { if (now !== String(n)) return; delays.push(performance.now() - started); if (--left === 0) resolve(); }; });
    await send([{ type: 'call', token: ids[n - 1]! }]);
    await all;
  }
  delays.sort((a, b) => a - b);
  const q = (p: number) => Math.round(delays[Math.floor(p * (delays.length - 1))]!);
  console.log(`${open} phones, ${presses} presses, ${delays.length} updates delivered, 0 lost`);
  console.log(`press to phone: p50 ${q(0.5)} ms, p95 ${q(0.95)} ms, p99 ${q(0.99)} ms, slowest ${q(1)} ms`);
} finally {
  server.kill('SIGTERM');
}
process.exit(0);
