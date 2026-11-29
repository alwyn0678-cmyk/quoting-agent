/**
 * The company's time zone (migration 0043, company_settings.time_zone): one rule for the database and the dashboard.
 * The database's company_time_zone_ok holds TIME_ZONE_PATTERN (a test compares the two) and also requires the name in
 * pg_timezone_names; the dashboard requires the pattern and that this runtime knows the zone. A name the runtime offers
 * but the database does not know is refused by the database on save, naming the setting.
 */

/** An IANA zone name: UTC, or Area/Location(/Sub) with capitalised parts ("Europe/Amsterdam", "America/Argentina/Buenos_Aires"). */
export const TIME_ZONE_PATTERN = "^(UTC|[A-Z][A-Za-z_]+(/[A-Z][A-Za-z0-9_+-]*){1,2})$";
export const TIME_ZONE_NAME = new RegExp(TIME_ZONE_PATTERN);

export function isTimeZone(name: string): boolean {
  if (!TIME_ZONE_NAME.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** Offered first on the Settings page: where forwarders' quote desks usually are. */
export const COMMON_TIME_ZONES = [
  "Europe/Amsterdam", "Europe/London", "Europe/Berlin", "Europe/Paris", "Europe/Madrid", "Europe/Warsaw", "Europe/Istanbul",
  "America/New_York", "America/Chicago", "America/Los_Angeles", "America/Sao_Paulo", "America/Mexico_City",
  "Asia/Shanghai", "Asia/Hong_Kong", "Asia/Singapore", "Asia/Dubai", "Asia/Kolkata", "Asia/Tokyo",
  "Australia/Sydney", "Africa/Johannesburg", "UTC",
] as const;

/** Every zone the runtime knows that fits the rule, the common ones first (each once). */
export function timeZoneOptions(): string[] {
  let all: string[] = [];
  try {
    all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    all = [];
  }
  const rest = all.filter((z) => TIME_ZONE_NAME.test(z) && !(COMMON_TIME_ZONES as readonly string[]).includes(z)).sort();
  return [...COMMON_TIME_ZONES, ...rest];
}

/** The wall-clock time in a zone, e.g. "15:04" (the Settings page's preview). */
export function clockIn(zone: string, at: Date): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}
