import { describe, expect, it } from 'vitest';
import { Desk, MemoryStorage, type QueueEvent, type SyncResponse, type Transport } from '../src/index.ts';

/** A tiny server: one append-only log. */
function hub() {
  const log: QueueEvent[] = [];
  const connect = () => {
    const link = { online: true, loseReply: false };
    const transport: Transport = async ({ cursor, events }): Promise<SyncResponse> => {
      if (!link.online) throw new Error('offline');
      for (const e of events) if (!log.some((x) => x.id === e.id)) log.push(e);
      if (link.loseReply) { link.loseReply = false; throw new Error('reply lost'); }
      return { events: log.slice(cursor), cursor: log.length, serverTime: Date.now(), history: [] };
    };
    return { link, transport };
  };
  return { log, connect };
}
const show = (d: Desk) => {
  const { state } = d.getSnapshot();
  return { now: state.current && state.tokens.get(state.current)!.label, queue: state.queue.map((id) => state.tokens.get(id)!.label) };
};

describe('desk sync', () => {
  it('two offline desks agree after they reconnect', async () => {
    const server = hub();
    const [ca, cb] = [server.connect(), server.connect()];
    const a = new Desk({ id: 'desk-a', lane: 'A', clinicId: 'c' }, new MemoryStorage(), ca.transport);
    const b = new Desk({ id: 'desk-b', lane: 'B', clinicId: 'c' }, new MemoryStorage(), cb.transport);
    for (let i = 0; i < 4; i++) await a.issue();
    await a.next();
    await a.sync(); await b.sync();
    expect(show(b)).toEqual({ now: '1', queue: ['2', '3', '4'] });

    ca.link.online = cb.link.online = false;
    await a.next(); // both call 2
    await b.next();
    await a.issue(); // 5
    await b.issue(); // B-1
    expect(a.getSnapshot().pending).toBe(2);

    ca.link.online = cb.link.online = true;
    await a.sync(); await b.sync(); await a.sync();
    expect(show(a)).toEqual({ now: '2', queue: ['3', '4', '5', 'B-1'] });
    expect(show(b)).toEqual(show(a));
    expect(a.getSnapshot().pending + b.getSnapshot().pending).toBe(0);
    a.stop(); b.stop();
  });

  it('a lost reply does not duplicate anything', async () => {
    const server = hub();
    const c = server.connect();
    const d = new Desk({ id: 'desk-a', lane: 'A', clinicId: 'c' }, new MemoryStorage(), c.transport);
    c.link.loseReply = true;
    await d.issue();
    await d.sync(); await d.sync();
    expect(server.log).toHaveLength(1);
    expect(d.getSnapshot().pending).toBe(0);
    d.stop();
  });

  it('two tabs of one desk never hand out the same number', async () => {
    const storage = new MemoryStorage();
    const c = hub().connect();
    const tabs = [1, 2].map(() => new Desk({ id: 'desk-a', lane: 'A', clinicId: 'c' }, storage, c.transport));
    const issued = await Promise.all([...Array(20)].map((_, i) => tabs[i % 2]!.issue()));
    expect(new Set(issued.map((e) => (e!.body as { n: number }).n)).size).toBe(20);
    tabs.forEach((t) => t.stop());
  });
});
