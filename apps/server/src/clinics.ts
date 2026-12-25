import { createHash, randomBytes, randomInt } from 'node:crypto';
import { newId, type ClinicInfo, type QueueInfo } from '@turnwise/core';
import type { Db, Query } from './db.ts';

/** The owner manages doctors, desks and the clinic. A desk runs the queue. */
export type Role = 'owner' | 'desk';
export interface Device { id: string; clinicId: string; lane: string; name: string; role: Role }
export interface Pairing { clinic: ClinicInfo; device: Device; secret: string }
export type DoctorInput = Omit<QueueInfo, 'id'>;

const PAIR_CODE_MINUTES = 10;
export const MAX_DOCTORS = 12;
/** Secrets are long and random, so a fast hash is enough. Only the hash is stored. */
export const hash = (secret: string): string => createHash('sha256').update(secret).digest('hex');
/** No letters that look like another one. Letters only, so nobody mixes it up with a desk's six-digit code. */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const newCode = (): string => Array.from({ length: 5 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
const newSecret = (): string => randomBytes(32).toString('base64url');

export class Clinics {
  constructor(private readonly db: Db) {}

  async create(name: string, doctor: DoctorInput, deviceName: string): Promise<Pairing & { recoveryKey: string }> {
    const id = newId(10);
    // Groups of five are easier to copy onto paper.
    const recoveryKey = newId(25).match(/.{5}/g)!.join('-');
    return this.db.transaction(async (query) => {
      const taken = async () => (await query('INSERT INTO clinics (id, name, recovery_hash, join_code) VALUES ($1, $2, $3, $4) ON CONFLICT (join_code) DO NOTHING RETURNING 1',
        [id, name, hash(recoveryKey), newCode()])).length === 0;
      while (await taken());
      await insertQueue(query, id, doctor);
      return { ...(await this.addDevice(query, id, deviceName, 'owner')), recoveryKey };
    });
  }

  get = (id: string): Promise<ClinicInfo | null> => readClinic(this.db.query, id);

  async findByCode(code: string): Promise<ClinicInfo | null> {
    const [row] = await this.db.query<{ id: string }>('SELECT id FROM clinics WHERE join_code = $1', [code.toUpperCase()]);
    return row ? this.get(row.id) : null;
  }

  async rename(id: string, name: string): Promise<void> {
    await this.db.query('UPDATE clinics SET name = $2 WHERE id = $1', [id, name]);
  }

  /** Returns false when the clinic already has as many doctors as one screen can show. */
  async addDoctor(clinicId: string, doctor: DoctorInput): Promise<boolean> {
    return this.db.transaction(async (query) => {
      const clinic = await readClinic(query, clinicId, true);
      if (!clinic || clinic.queues.length >= MAX_DOCTORS) return false;
      await insertQueue(query, clinicId, doctor);
      return true;
    });
  }

  async updateDoctor(clinicId: string, queueId: string, doctor: DoctorInput): Promise<boolean> {
    return (await this.db.query('UPDATE queues SET doctor = $3, average_minutes = $4 WHERE clinic_id = $1 AND id = $2 AND removed_at IS NULL RETURNING 1',
      [clinicId, queueId, doctor.doctor, doctor.averageMinutes])).length > 0;
  }

  /** The history stays. A clinic always keeps at least one doctor. */
  async removeDoctor(clinicId: string, queueId: string): Promise<boolean> {
    return this.db.transaction(async (query) => {
      const clinic = await readClinic(query, clinicId, true);
      if (!clinic || clinic.queues.length < 2) return false;
      return (await query('UPDATE queues SET removed_at = now() WHERE clinic_id = $1 AND id = $2 AND removed_at IS NULL RETURNING 1', [clinicId, queueId])).length > 0;
    });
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

  /** A six-digit code from the owner's desk makes a desk. The clinic's recovery key makes an owner. */
  async pair(codeOrKey: string, deviceName: string): Promise<Pairing | null> {
    const secret = codeOrKey.replace(/\s/g, '');
    return this.db.transaction(async (query) => {
      const isCode = /^\d{6}$/.test(secret);
      const found = isCode
        ? await query<{ clinic_id: string }>('DELETE FROM pair_codes WHERE code_hash = $1 AND expires_at > now() RETURNING clinic_id', [hash(secret)])
        : await query<{ clinic_id: string }>('SELECT id AS clinic_id FROM clinics WHERE recovery_hash = $1', [hash(secret)]);
      return found[0] ? this.addDevice(query, found[0].clinic_id, deviceName, isCode ? 'desk' : 'owner') : null;
    });
  }

  async authenticate(secret: string | undefined): Promise<Device | null> {
    if (!secret) return null;
    const [device] = await this.db.query<Device>(
      'SELECT id, clinic_id AS "clinicId", lane, name, role FROM devices WHERE token_hash = $1 AND removed_at IS NULL', [hash(secret)]);
    return device ?? null;
  }

  devices(clinicId: string): Promise<Omit<Device, 'clinicId'>[]> {
    return this.db.query('SELECT id, lane, name, role FROM devices WHERE clinic_id = $1 AND removed_at IS NULL ORDER BY length(lane), lane', [clinicId]);
  }

  /** Lanes are never reused, so an old slip can never carry the same number as a new one. */
  async removeDevice(clinicId: string, id: string): Promise<boolean> {
    return (await this.db.query('UPDATE devices SET removed_at = now() WHERE clinic_id = $1 AND id = $2 AND removed_at IS NULL RETURNING 1', [clinicId, id])).length > 0;
  }

  private async addDevice(query: Query, clinicId: string, name: string, role: Role): Promise<Pairing> {
    const clinic = (await readClinic(query, clinicId, true))!; // locked, so two phones cannot get one lane
    const [row] = await query<{ count: number }>('SELECT count(*)::int AS count FROM devices WHERE clinic_id = $1', [clinicId]);
    const device: Device = { id: newId(12), clinicId, lane: laneName(row!.count), name, role };
    const secret = newSecret();
    await query('INSERT INTO devices (id, clinic_id, name, lane, token_hash, role) VALUES ($1, $2, $3, $4, $5, $6)', [device.id, clinicId, name, device.lane, hash(secret), role]);
    return { clinic, device, secret };
  }
}

async function readClinic(query: Query, id: string, lock = false): Promise<ClinicInfo | null> {
  const [clinic] = await query<{ id: string; name: string; code: string }>(`SELECT id, name, join_code AS code FROM clinics WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!clinic) return null;
  const queues = await query<QueueInfo>(
    'SELECT id, doctor, average_minutes AS "averageMinutes" FROM queues WHERE clinic_id = $1 AND removed_at IS NULL ORDER BY created_at, id', [id]);
  return { ...clinic, queues };
}

async function insertQueue(query: Query, clinicId: string, { doctor, averageMinutes }: DoctorInput): Promise<void> {
  // clock_timestamp, because now() is the same for everything inside one transaction.
  await query('INSERT INTO queues (id, clinic_id, doctor, average_minutes, created_at) VALUES ($1, $2, $3, $4, clock_timestamp())', [newId(10), clinicId, doctor, averageMinutes]);
}

/** 0 is A, 25 is Z, 26 is AA. */
export function laneName(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : laneName(Math.floor(index / 26) - 1) + letter;
}
