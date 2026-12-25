/**
 * Drives the built app in a real browser against a real server: two desks, a patient and the
 * TV screen, with the internet cut for real. Run with `npm run e2e` after `npm run build`.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { startServer } from '../apps/server/src/main.ts';

const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const remote = process.env.URL; // set it to check a site that is already online
const server = remote ? undefined : await startServer({ port: 0, dataDir: 'memory://', production: false });
const url = remote ?? `http://localhost:${server!.port}`;
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }), args: ['--no-sandbox'] });
const problems: string[] = [];

async function phone(name: string, options = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-IN', ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  return { context, page };
}
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };
/** The page is there and no lights are in front of it. */
const uncovered = (page: Page) => page.waitForFunction(() => document.querySelector('main') !== null && document.querySelector('.cover') === null);
const step = (name: string) => console.log(`ok  ${name}`);
const number = (page: Page) => page.locator('.now-number').innerText();
const queue = async (page: Page) => (await page.locator('.queue').first().locator('.row b').allInnerTexts()).join(' ');
const press = async (page: Page, name: string | RegExp) => page.getByRole('button', { name }).first().click();
const eventually = async (check: () => Promise<unknown>, expected: unknown, what: string) => {
  let last: unknown;
  for (let i = 0; i < 80; i++) { last = await check(); if (last === expected) return; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(last, expected, what);
};

try {
  // A clinic is set up on the first phone.
  const a = await phone('desk A');
  await a.page.goto(`${url}/desk`);
  await shot(a.page, 'welcome');
  await a.page.getByLabel('Clinic name').fill('Sample Clinic');
  await a.page.getByLabel('Doctor').fill('Dr Sample');
  await press(a.page, 'Open the desk');
  await a.page.locator('.key').waitFor();
  await press(a.page, 'I have written it down');
  let link = '';
  for (let n = 1; n <= 8; n++) {
    await press(a.page, 'New token');
    if (n === 1) await shot(a.page, 'share');
    if (n === 7) link = (await a.page.locator('.qr').getAttribute('aria-label'))!;
    await press(a.page, 'Done');
  }
  await press(a.page, /^Next/);
  await eventually(() => number(a.page), '1', 'first patient is called');
  assert.match(link, /\/t\/[\w]{14}$/);
  step('clinic set up, 8 tokens given, first patient called');

  // The second phone joins with a code.
  await press(a.page, 'Setup');
  await press(a.page, 'Add another desk');
  const code = await a.page.locator('.code').innerText();
  const tvPath = await a.page.getByRole('link', { name: 'Open the screen' }).getAttribute('href');
  const b = await phone('desk B');
  await b.page.goto(`${url}/desk`);
  await press(b.page, 'I have a code');
  await b.page.getByLabel('Code or recovery key').fill(code);
  await b.page.getByLabel('Name for this desk').fill('Doctor');
  await press(b.page, /^Join/);
  await eventually(() => number(b.page), '1', 'second desk sees the queue');
  await a.page.getByRole('button', { name: 'Desk', exact: true }).click();
  await b.page.getByRole('button', { name: 'Setup' }).click();
  await b.page.getByText('changed on the main desk').waitFor();
  assert.equal(await b.page.getByRole('button', { name: 'Remove' }).count(), 0, 'a desk that joined with a code cannot remove others');
  await b.page.getByRole('button', { name: 'Desk', exact: true }).click();
  step('second desk joined with a code, without the owner\'s rights');

  // The patient and the TV follow live.
  const patient = await phone('patient');
  await patient.page.goto(link);
  await patient.page.locator('.numbers').waitFor();
  await shot(patient.page, 'patient-calm');
  const tv = await phone('tv', { viewport: { width: 1280, height: 720 } });
  await tv.page.goto(url + tvPath);
  await eventually(() => tv.page.locator('.board-number').innerText(), '1', 'TV shows the number');
  await new Promise((r) => setTimeout(r, 1_300));
  await press(a.page, /^Next/);
  await eventually(() => patient.page.locator('.numbers dd').first().innerText(), '2', 'patient sees the new number');
  await eventually(() => tv.page.locator('.board-number').innerText(), '2', 'TV sees the new number');
  await shot(tv.page, 'tv');
  step('patient page and TV update live');

  // Somebody without the private link: poster, code, token number.
  const relative = await phone('relative');
  await a.page.getByRole('button', { name: 'Setup' }).click();
  const joinCode = await a.page.locator('.join-code').innerText();
  await a.page.getByRole('button', { name: 'Desk', exact: true }).click();
  await relative.page.goto(url);
  await relative.page.getByRole('link', { name: 'Connect to my clinic' }).first().click(); // impatient: during the opening
  await relative.page.getByLabel('Clinic code').waitFor();
  await uncovered(relative.page);
  await relative.page.goto(url);
  await uncovered(relative.page); // the opening also ends by itself
  await relative.page.getByRole('link', { name: 'Connect to my clinic' }).first().click();
  await relative.page.getByLabel('Clinic code').fill(joinCode.toLowerCase());
  await relative.page.getByLabel('Clinic code').waitFor();
  await uncovered(relative.page);
  await shot(relative.page, 'connect-code');
  await press(relative.page, 'Connect');
  await eventually(() => relative.page.locator('.lines b').innerText(), '2', 'the clinic page shows the number');
  await shot(relative.page, 'connect-clinic');
  await relative.page.getByLabel('Your token number').fill('6');
  await press(relative.page, 'Follow my number');
  await eventually(() => relative.page.locator('.numbers dd').allInnerTexts().then((n) => [n[0], n[2]].join(' ')), '2 6', 'the relative sees both numbers');
  assert.equal(await relative.page.getByRole('button', { name: 'I am not coming' }).count(), 0, 'a typed number cannot cancel a token');
  await shot(relative.page, 'connect-follow');
  await relative.page.goto(`${url}/c/${joinCode}/poster`);
  await relative.page.getByText('Sample Clinic').waitFor();
  await shot(relative.page, 'poster');
  await relative.page.goto(url);
  await relative.page.getByRole('link', { name: 'Back to token 6' }).waitFor();
  step('poster code, token number, live view, and the way back');

  // Offline: both desks press Next, desk A even reloads the page.
  await a.page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await a.context.setOffline(true);
  await b.context.setOffline(true);
  await new Promise((r) => setTimeout(r, 1_300));
  await press(a.page, /^Next/);
  await press(b.page, /^Next/);
  await press(a.page, 'New token'); await press(a.page, 'Done');
  await press(b.page, 'New token'); await press(b.page, 'Done');
  await eventually(() => number(a.page), '3', 'desk A works offline');
  await eventually(() => number(b.page), '3', 'desk B works offline');
  await a.page.getByText('No internet').waitFor();
  await a.page.reload();
  await eventually(() => number(a.page), '3', 'desk A opens again without internet and still has the queue');
  await shot(a.page, 'desk-offline');
  step('both desks work offline, and survive a reload');

  await a.context.setOffline(false);
  await b.context.setOffline(false);
  await eventually(() => queue(a.page), '4 5 6 7 8 9 B-1', 'desk A after merge');
  await eventually(() => queue(b.page), '4 5 6 7 8 9 B-1', 'desk B after merge');
  assert.equal(await number(a.page), '3');
  assert.equal(await number(b.page), '3');
  step('after reconnecting the queue moved by one, not two');

  // Undo, no-show, urgent, doctor away.
  await press(a.page, /^Undo/);
  await press(a.page, 'Urgent'); await press(a.page, 'Done');
  await eventually(async () => (await queue(b.page)).split(' ')[0], '10', 'urgent token goes first');
  await press(a.page, 'Did not come');
  await eventually(() => a.page.locator('.now-number').innerText(), '–', 'no-show empties the room');
  await press(a.page, 'Bring back');
  await eventually(async () => (await queue(a.page)).split(' ').slice(0, 3).join(' '), '10 4 3', 'a no-show returns after two others');
  await press(a.page, 'Doctor away'); await press(a.page, /^30/);
  await patient.page.getByText('Doctor expected at').waitFor();
  await shot(a.page, 'desk');
  await press(a.page, 'Doctor is back');
  step('undo, urgent, no-show, bring back and doctor away');

  // The patient acts.
  await patient.page.getByRole('button', { name: /^60/ }).click();
  await patient.page.getByText('Leave now', { exact: true }).waitFor();
  await shot(patient.page, 'patient-go');
  await patient.page.getByRole('button', { name: 'हिन्दी' }).click();
  await patient.page.getByText('अभी निकलिए', { exact: true }).waitFor();
  await shot(patient.page, 'patient-hindi');
  await patient.page.getByRole('button', { name: 'English' }).click();
  await press(patient.page, 'I have reached');
  await a.page.locator('.here').waitFor();
  step('patient: distance, Hindi, and "I have reached" shows at the desk');

  await a.page.getByRole('button', { name: /^7/ }).click();
  await press(a.page, 'Call now');
  await patient.page.getByText('Your turn', { exact: true }).waitFor();
  await shot(patient.page, 'patient-turn');
  await a.page.getByRole('button', { name: 'Setup' }).click();
  await a.page.getByText('Patients seen').waitFor();
  await shot(a.page, 'setup');
  step('patient is called, and the desk shows measured numbers');

  // A second doctor appears on the other desk and on the TV by itself.
  await press(a.page, 'Add another doctor');
  const form = a.page.locator('form', { has: a.page.getByRole('button', { name: 'Add this doctor' }) });
  await form.getByLabel('Doctor').fill('Dr Second');
  await press(a.page, 'Add this doctor');
  await a.page.getByRole('button', { name: 'Desk', exact: true }).click();
  await press(a.page, /^Dr Second/);
  await eventually(() => number(a.page), '–', 'the second doctor starts with an empty line');
  await press(a.page, 'New token'); await press(a.page, 'Done');
  await new Promise((r) => setTimeout(r, 1_300));
  await press(a.page, /^Next/);
  await b.page.getByRole('button', { name: /^Dr Second/ }).click({ timeout: 30_000 });
  await eventually(() => number(b.page), '1', 'the other desk sees the second doctor');
  await tv.page.reload();
  await eventually(() => tv.page.locator('.board-number').allInnerTexts().then((n) => n.join(' ')), '7 1', 'TV shows both doctors');
  await shot(tv.page, 'tv-two');
  await shot(a.page, 'desk-two');
  step('two doctors, each with a separate line');

  // The notification itself, handed to the service worker the way a push service does it.
  await patient.context.grantPermissions(['notifications'], { origin: url });
  const cdp = await patient.context.newCDPSession(patient.page);
  const registered = new Promise<string>((resolve) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => { const r = e.registrations[0]; if (r) resolve(r.registrationId); }));
  await cdp.send('ServiceWorker.enable');
  await patient.page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  const push = async (title: string, at: number, loud: boolean) => cdp.send('ServiceWorker.deliverPushMessage', {
    origin: url, registrationId: await registered, data: JSON.stringify({ title, body: 'Token 7', url: new URL(link).pathname, tag: 'x', at, loud, number: '13', quiet: 'Stop' }),
  });
  const shown = () => patient.page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => `${n.title}, ${n.silent ? 'silent' : 'rings'}, ${(n as Notification & { badge: string }).badge.slice(0, 14)}`).join());
  await push('25 min', 100, false);
  await eventually(shown, '25 min, silent, data:image/png', 'the live line is silent and carries the number');
  await push('20 min', 200, false); await push('20 min', 200, false);
  await eventually(shown, '20 min, silent, data:image/png', 'a new line replaces the old one');
  await push('25 min', 100, false);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await shown(), '20 min, silent, data:image/png', 'a late old line is ignored');
  await push('Time to leave', 300, true);
  await eventually(shown, 'Time to leave, rings, data:image/png', 'an important alert rings in the same place');
  step('one notification stays current, in silence, and rings only when it matters');

  // Landing page to demo and back, by clicking.
  const visitor = await phone('visitor', { reducedMotion: 'reduce' });
  await visitor.page.goto(url);
  // Motion is on for everyone, also when the phone asks for less, until the button switches it off.
  await uncovered(visitor.page);
  await press(visitor.page, 'Motion on');
  await visitor.page.reload();
  await visitor.page.getByRole('button', { name: 'Motion off' }).waitFor();
  assert.equal(await visitor.page.locator('.cover').count(), 0, 'no opening when motion is off');
  await press(visitor.page, 'Motion off');
  await visitor.page.getByRole('button', { name: 'Motion on' }).waitFor();
  // The scroll presses Next, and so can the visitor.
  const part = (n: number, share: number) => visitor.page.evaluate(([i, f]) => {
    const track = document.querySelectorAll<HTMLElement>('.stage-track')[i!]!;
    scrollTo(0, track.getBoundingClientRect().top + scrollY + (track.offsetHeight - innerHeight) * f!);
  }, [n, share]);
  await uncovered(visitor.page);
  await part(0, 0.02);
  await visitor.page.getByRole('button', { name: 'Next Call 13' }).click();
  await visitor.page.getByRole('button', { name: 'Next Call 14' }).waitFor();
  await part(0, 1);
  await visitor.page.getByText('Token 21: please go in').waitFor();
  await part(1, 0.45);
  await visitor.page.getByText('No internet', { exact: true }).waitFor();
  await part(1, 1);
  await visitor.page.getByText('Back online').waitFor();
  await eventually(() => visitor.page.locator('.result b').innerText(), '13', 'two offline presses move the number by one');
  await part(1, 0.02);
  await eventually(() => visitor.page.locator('.result b').innerText(), '12', 'the story also plays backwards');
  await visitor.page.evaluate(() => scrollTo(0, 0));
  await visitor.page.locator('.stage').getByRole('link', { name: 'Try the demo' }).click();
  const nets = visitor.page.getByRole('switch'), nexts = visitor.page.locator('.next');
  await nets.nth(0).click(); await nets.nth(1).click();
  await nexts.nth(0).click(); await nexts.nth(1).click();
  await nets.nth(0).click(); await nets.nth(1).click();
  await eventually(() => visitor.page.locator('.numbers dd').first().innerText(), '13', 'demo moves by one');
  await visitor.page.locator('.demo-head a').click();
  await visitor.page.getByRole('heading', { name: 'Skip the waiting room.' }).waitFor();
  step('landing page, demo, and back');

  for (const [name, { page }] of Object.entries({ a, b, patient, relative, tv, visitor })) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`);
  }
  assert.deepEqual(problems, []);
  step('no page errors, nothing scrolls sideways');
} finally {
  await browser.close();
  await server?.stop();
}
