const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Make a year/month calendar from the periods present in the Mithi source catalogs. */
export function buildSiltPeriodCatalog(classPeriods = [], volumePeriods = []) {
  const classes = new Map(classPeriods.map((period) => [period.id, period]));
  const volumes = new Map(volumePeriods.map((period) => [period.id, period]));
  const years = [...new Set([...classPeriods, ...volumePeriods].map((period) => Number(period.year)).filter(Number.isInteger))].sort((a, b) => a - b);
  return {
    years,
    periods: years.flatMap((year) => MONTHS.map((label, index) => {
      const month = index + 1;
      const id = `${year}-${String(month).padStart(2, "0")}`;
      return { id, year, month, label, classPeriod: classes.get(id) || null, volumePeriod: volumes.get(id) || null };
    })),
  };
}

export function resolveSiltPeriod(catalog, id) {
  return catalog?.periods?.find((period) => period.id === id) || null;
}

export function selectSiltCalendarPeriod(catalog, year, month) {
  const exact = resolveSiltPeriod(catalog, `${year}-${String(month).padStart(2, "0")}`);
  return exact || catalog?.periods?.find((period) => period.year === year) || null;
}

export function stepSiltCalendarPeriod(catalog, id, step) {
  const periods = catalog?.periods || [];
  if (!periods.length) return null;
  const index = periods.findIndex((period) => period.id === id);
  const start = index < 0 ? 0 : index;
  return periods[(start + step + periods.length) % periods.length] || null;
}

export function siltPeriodAvailability(period) {
  return {
    classification: period?.classPeriod ? "available" : "unavailable",
    volume: period?.volumePeriod ? "available" : "unavailable",
    classificationSource: period?.classPeriod?.source || null,
    volumeSource: period?.volumePeriod?.source || null,
  };
}
