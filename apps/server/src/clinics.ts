import { createHash, randomBytes, randomInt } from 'node:crypto';
import { newId, type ClinicInfo } from '@turnwise/core';
import type { Db, Query } from './db.ts';

export interface Device { id: string; clinicId: string; lane: string; name: string }
export interface Pairing { clinic: ClinicInfo; device: Device; secret: string }

const PAIR_CODE_MINUTES = 10;
/** Secrets are long and random, so a fast hash is enough. Only the hash is stored. */
const hash = (secret: string): string => createHash('sha256').update(secret).digest('hex');
const newSecret = (): string => randomBytes(32).toString('base64url');

const CLINIC = 'id, name, doctor, average_minutes AS "averageMinutes"';

export class Clinics {
  constructor(private readonly db: Db) {}

  async create(input: Omit<ClinicInfo, 'id'>, deviceName: string): Promise<Pairing & { recoveryKey: string }> {
    const clinic: ClinicInfo = { id: newId(10), ...input };
    // Groups of five are easier to copy onto paper.
    const recoveryKey = newId(25).match(/.{5}/g)!.join('-');
    return this.db.transaction(async (query) => {
      await query('INSERT INTO clinics (id, name, doctor, average_minutes, recovery_hash) VALUES ($1, $2, $3, $4, $5)',
        [clinic.id, clinic.name, clinic.doctor, clinic.averageMinutes, hash(recoveryKey)]);
      return { ...(await this.addDevice(query, clinic, deviceName)), recoveryKey };
    });
  }

  async get(id: string): Promise<ClinicInfo | undefined> {
    return (await this.db.query<ClinicInfo>(`SELECT ${CLINIC} FROM clinics WHERE id = $1`, [id]))[0];
  }

  async update(id: string, input: Omit<ClinicInfo, 'id'>): Promise<ClinicInfo> {
    await this.db.query('UPDATE clinics SET name = $2, doctor = $3, average_minutes = $4 WHERE id = $1', [id, input.name, input.doctor, input.averageMinutes]);
    return { id, ...input };
  }

  async createPairCode(clinicId: string): Promise<{ code: string; expiresAt: number }> {
    const expiresAt = Date.now() + PAIR_CODE_MINUTES * 60_000;
    await this.db.query('DELETE FROM pair_codes WHERE expires_at < now() OR clinic_id = $1', [clinicId]);
    for (;;) {
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      const saved = await this.db.query('INSERT INTO pair_codes (code_hash, clinic_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1',
        [hash(code), clinicId, new Date(expiresAt)]);
      if (saved.length > 0) return { code, expiresAt };
    }
  }

  /** Accepts a six-digit code from another desk, or the clinic's recovery key. */
  async pair(codeOrKey: string, deviceName: string): Promise<Pairing | null> {
    const secret = codeOrKey.replace(/\s/g, '');
    return this.db.transaction(async (query) => {
      const found = /^\d{6}$/.test(secret)
        ? await query<{ clinic_id: string }>('DELETE FROM pair_codes WHERE code_hash = $1 AND expires_at > now() RETURNING clinic_id', [hash(secret)])
        : await query<{ clinic_id: string }>('SELECT id AS clinic_id FROM clinics WHERE recovery_hash = $1', [hash(secret)]);
      if (!found[0]) return null;
      const [clinic] = await query<ClinicInfo>(`SELECT ${CLINIC} FROM clinics WHERE id = $1 FOR UPDATE`, [found[0].clinic_id]);
      return this.addDevice(query, clinic!, deviceName);
    });
  }

  async authenticate(secret: string | undefined): Promise<Device | null> {
    if (!secret) return null;
    const [device] = await this.db.query<Device>(
      'UPDATE devices SET seen_at = now() WHERE token_hash = $1 AND removed_at IS NULL RETURNING id, clinic_id AS "clinicId", lane, name', [hash(secret)]);
    return device ?? null;
  }

  devices(clinicId: string): Promise<(Device & { seenAt: string })[]> {
    return this.db.query('SELECT id, lane, name, seen_at AS "seenAt" FROM devices WHERE clinic_id = $1 AND removed_at IS NULL ORDER BY lane', [clinicId]);
  }

  /** Lanes are never reused, so an old slip can never carry the same number as a new one. */
  async removeDevice(clinicId: string, id: string): Promise<boolean> {
    return (await this.db.query('UPDATE devices SET removed_at = now() WHERE clinic_id = $1 AND id = $2 AND removed_at IS NULL RETURNING 1', [clinicId, id])).length > 0;
  }

  private async addDevice(query: Query, clinic: ClinicInfo, name: string): Promise<Pairing> {
    const [{ count }] = await query<{ count: number }>('SELECT count(*)::int AS count FROM devices WHERE clinic_id = $1', [clinic.id]) as [{ count: number }];
    const device: Device = { id: newId(12), clinicId: clinic.id, lane: laneName(count), name };
    const secret = newSecret();
    await query('INSERT INTO devices (id, clinic_id, name, lane, token_hash) VALUES ($1, $2, $3, $4, $5)', [device.id, clinic.id, name, device.lane, hash(secret)]);
    return { clinic, device, secret };
  }
}

/** 0 is A, 25 is Z, 26 is AA. */
export function laneName(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : laneName(Math.floor(index / 26) - 1) + letter;
}
