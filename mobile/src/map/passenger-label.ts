// Pure passenger label formatting for the driver's map (unit-tested with `node --test`).

export type NamedPassenger = { userId: string; name: string };

const FALLBACK_LABEL = 'Pasajero';

function normalizeKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function splitName(raw: string): string[] {
  return raw.trim().split(/\s+/).filter(Boolean);
}

/**
 * Builds concise, unambiguous display labels for every waiting passenger on the driver's map.
 * - Uses the first name when it is unique among waiting passengers (fastest to scan while driving).
 * - When two or more passengers share the same first name, adds the second word's initial
 *   (e.g. "María G." vs "María L."), or the full second word if the initials also match.
 */
export function buildPassengerLabels(passengers: ReadonlyArray<NamedPassenger>): Record<string, string> {
  const parsed = passengers.map((p) => ({
    userId: p.userId,
    parts: splitName(p.name),
  }));

  const firstCounts = new Map<string, number>();
  for (const item of parsed) {
    const first = item.parts[0];
    if (!first) continue;
    const key = normalizeKey(first);
    firstCounts.set(key, (firstCounts.get(key) ?? 0) + 1);
  }

  const initialCounts = new Map<string, number>();
  for (const item of parsed) {
    const first = item.parts[0];
    const second = item.parts[1];
    if (!first || !second) continue;
    const firstKey = normalizeKey(first);
    if ((firstCounts.get(firstKey) ?? 0) <= 1) continue;
    const initialKey = `${firstKey}|${normalizeKey(second[0] ?? '')}`;
    initialCounts.set(initialKey, (initialCounts.get(initialKey) ?? 0) + 1);
  }

  const labels: Record<string, string> = {};
  for (const item of parsed) {
    const first = item.parts[0];
    if (!first) {
      labels[item.userId] = FALLBACK_LABEL;
      continue;
    }
    const firstKey = normalizeKey(first);
    if ((firstCounts.get(firstKey) ?? 0) <= 1 || !item.parts[1]) {
      labels[item.userId] = first;
      continue;
    }
    const second = item.parts[1];
    const initial = second[0]!.toLocaleUpperCase();
    const initialKey = `${firstKey}|${normalizeKey(initial)}`;
    labels[item.userId] = (initialCounts.get(initialKey) ?? 0) > 1 ? `${first} ${second}` : `${first} ${initial}.`;
  }
  return labels;
}
