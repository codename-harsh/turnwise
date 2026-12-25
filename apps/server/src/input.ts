import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

/** Small checks for what comes in from outside. Each one returns a clean value or answers 400. */
export type Input = Record<string, unknown>;

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 413 | 429, message: string): HTTPException => new HTTPException(status, { message });

export async function readJson(c: Context): Promise<Input> {
  // Browsers cannot send this type from a plain form on another site.
  if (!c.req.header('content-type')?.startsWith('application/json')) throw fail(400, 'Send JSON.');
  const value: unknown = await c.req.json().catch(() => null);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw fail(400, 'Send a JSON object.');
  return value as Input;
}

export function text(input: Input, key: string, max: number): string {
  const value = input[key];
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw fail(400, `Please check "${key}".`);
  return value.trim();
}

export function whole(input: Input, key: string, min: number, max: number): number {
  const value = input[key];
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw fail(400, `Please check "${key}".`);
  return value as number;
}

export function oneOf<T extends string>(input: Input, key: string, allowed: readonly T[]): T {
  if (!allowed.includes(input[key] as T)) throw fail(400, `Please check "${key}".`);
  return input[key] as T;
}

export function idParam(c: Context, key: string, shape = /^[\w-]{6,64}$/): string {
  const value = c.req.param(key) ?? '';
  if (!shape.test(value)) throw fail(404, 'Not found.');
  return value;
}
