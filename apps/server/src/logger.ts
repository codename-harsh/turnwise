type Fields = Record<string, string | number | undefined>;

/** One JSON object per line, so a log tool can filter and count without guessing at sentences. */
export function note(level: 'info' | 'error', event: string, fields: Fields = {}): void {
  console[level](JSON.stringify({ level, event, ...fields }));
}
export const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Links and ids are keys or point at one clinic, so they do not belong in log files. It also groups the lines by route. */
export const route = (path: string): string => path.replace(/\/(t|board|join|stats|doctors|devices)\/[^/]+/, '/$1/*');
