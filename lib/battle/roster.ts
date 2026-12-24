/** People in thousands, GDP in million USD, capital and where it is. */
export type CountryFigures = [
  people: number,
  gdp: number,
  seat: string | null,
  lng: number,
  lat: number,
];

export type CountryStats = Record<string, CountryFigures>;

/**
 * Detached parts that go to war with the country whose flag they carry. On the map they
 * are separate, so that they can be painted separately. Other overseas land stays out of it.
 */
const PARTS: Readonly<Record<string, readonly string[]>> = {
  USA: ["USK", "USH"],
  PRT: ["PMD", "PAZ"],
  ESP: ["ESC"],
  ECU: ["ECG"],
  UKR: ["CRM"],
};

const HOME = new Map(
  Object.entries(PARTS).flatMap(([home, parts]) => parts.map((part) => [part, home] as const)),
);

export function withParts(id: string): string[] {
  return [id, ...(PARTS[id] ?? [])];
}

/** The country to call up for a place on the map: Alaska means the United States. */
export function homeOf(id: string): string {
  return HOME.get(id) ?? id;
}

const MIN_TROOPS = 500;

/**
 * An army from population and economy. The result is in the region of real active
 * forces plus reserves for most countries, but it is an estimate, not a ranking.
 */
export function troopsOf(figures: CountryFigures | undefined): number {
  if (!figures) return 0;
  const [people, gdp] = figures;
  if (people <= 0) return 0;
  return Math.max(MIN_TROOPS, Math.round(people ** 0.4 * Math.max(1, gdp) ** 0.6));
}

/** Nobody lives there, so nobody can fight for it. */
export function canFight(figures: CountryFigures | undefined): boolean {
  return figures !== undefined && figures[0] > 0;
}
