// Where a lap stood still, for drawing only: contracts/protocol.md section 6, "Pauses". Every
// count still takes a lap's paused time from its start, so nothing here may feed a total.

export type Span = [number, number];

/** The most pauses a run keeps. One past them still counts in `paused_ms`, drawn as if the lap ran through it. */
export const PAUSES_MAX = 48;

/** A list of pauses as the schemas have it: at most 48 pairs of times. A row from another build may hold anything. */
export const isPauses = (v: unknown): v is Span[] =>
  Array.isArray(v) &&
  v.length <= PAUSES_MAX &&
  v.every((p) => Array.isArray(p) && p.length === 2 && p.every((t) => typeof t === 'number' && Number.isFinite(t)));

/**
 * `[started, ended]` cut around each pause that lies inside it, in order. No pauses, one piece.
 * A pause out of order, backwards or outside the lap is passed over: the lap draws through it.
 */
export function pieces(started: number, ended: number, pauses: readonly Span[] = []): Span[] {
  const out: Span[] = [];
  let from = started;
  for (const [a, b] of pauses) {
    if (a < from || b < a || b > ended) continue;
    if (a > from) out.push([from, a]);
    from = b;
  }
  if (ended > from || out.length === 0) out.push([from, ended]);
  return out;
}
