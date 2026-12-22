export type Translate = (key: string, params?: Record<string, string | number>) => string;

export function formatResidentMemory(bytes: number | undefined, unknownLabel: string): string {
  if (bytes === undefined) return unknownLabel;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

export function formatResidentDuration(minutes: number, t: Translate): string {
  if (minutes >= 1440) return t("residents.table.daysValue", { days: Math.floor(minutes / 1440), hours: Math.floor(minutes % 1440 / 60) });
  if (minutes >= 60) return t("residents.table.hoursValue", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  return t("residents.table.idleValue", { minutes });
}
