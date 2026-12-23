const quantity = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
const exact = new Intl.NumberFormat("en");
const calendarDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];

export function formatBytes(value: string | bigint): string {
  const bytes = BigInt(value);
  const magnitude = Math.abs(Number(bytes));
  const power = magnitude < 1024 ? 0 : Math.min(units.length - 1, Math.floor(Math.log(magnitude) / Math.log(1024)));
  return `${quantity.format(Number(bytes) / 1024 ** power)} ${units[power]}`;
}

export const exactBytes = (value: string) => `${exact.format(BigInt(value))} bytes`;
export const formatDate = (value: string) => calendarDate.format(new Date(value));
export const percent = (part: string, total: string) => Number(BigInt(total) > 0n ? (BigInt(part) * 10000n) / BigInt(total) : 0n) / 100;

export function initials(name: string) {
  const letters = name.trim().split(/\s+/u).slice(0, 2).map((word) => Array.from(word)[0]);
  return letters.join("").toLocaleUpperCase("en");
}
