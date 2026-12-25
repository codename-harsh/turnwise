/** [scroll progress, number]. It rests at 24 while the phone says when to leave. */
const CURVE: readonly (readonly [number, number])[] = [[0.05, 12], [0.36, 20], [0.68, 24], [0.85, 24], [0.98, 34]];

/** The number with the doctor at this point of the film. The board, the phone and the page all use it. */
export function numberAt(p: number): number {
  const after = CURVE.findIndex(([at]) => at >= p);
  if (after === 0) return CURVE[0]![1];
  if (after === -1) return CURVE.at(-1)![1];
  const [p0, n0] = CURVE[after - 1]!, [p1, n1] = CURVE[after]!;
  return Math.round(n0 + ((n1 - n0) * (p - p0)) / (p1 - p0));
}
