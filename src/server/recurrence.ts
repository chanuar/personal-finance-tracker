import 'server-only';

export function addMonths(date: string, count: number) {
  const last = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) + count, 0));
  last.setUTCDate(Math.min(last.getUTCDate(), Number(date.slice(8))));
  return last.toISOString().slice(0, 10);
}

export type Charge = {
  id: number;
  date: string;
  accountId: number;
  currency: string;
  amountMinor: number;
  kind: 'expense' | 'financing';
  payee: string;
  manualCategory: string | null;
  blocked: boolean;
};

const tolerance = 3 * 86400000;

export function recurringCategories(charges: Charge[]) {
  const matches = new Map<number, string>();
  const groups = Map.groupBy(charges, (c) =>
    JSON.stringify([c.accountId, c.currency, c.kind, c.payee, c.amountMinor]),
  );
  for (const group of groups.values()) {
    if (group.length < 3 || !group[0]!.payee || group[0]!.amountMinor >= 0) continue;
    group.sort((a, b) => a.date.localeCompare(b.date));
    let anchor: Charge | undefined;
    let offset = 0;
    for (const [i, charge] of group.entries()) {
      const time = Date.parse(charge.date);
      const overlaps = (other?: Charge) =>
        other && Math.abs(time - Date.parse(other.date)) <= 2 * tolerance;
      if (charge.blocked || overlaps(group[i - 1]) || overlaps(group[i + 1])) {
        anchor = undefined;
        continue;
      }

      const label = charge.manualCategory;
      if (
        !anchor?.manualCategory ||
        Math.abs(time - Date.parse(addMonths(anchor.date, offset))) > tolerance ||
        (label && label !== anchor.manualCategory)
      ) {
        anchor = label ? charge : undefined;
        offset = 1;
      } else if (offset === 1 && !label) {
        anchor = undefined;
      } else {
        if (!label) matches.set(charge.id, anchor.manualCategory);
        offset++;
      }
    }
  }
  return matches;
}
