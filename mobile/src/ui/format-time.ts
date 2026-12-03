/** Formats a 24-hour `HH:MM` string (e.g. `"16:45"`) into 12-hour Spanish format (`"4:45 p. m."`). */
export function formatTime12h(hhmm: string): string {
  const [hourRaw, minuteRaw] = hhmm.split(':');
  const hour24 = Number(hourRaw);
  const minute = minuteRaw ?? '00';
  if (!Number.isInteger(hour24) || hour24 < 0 || hour24 > 23) return hhmm;
  const period = hour24 >= 12 ? 'p. m.' : 'a. m.';
  const hour12 = hour24 % 12 || 12;
  return `${hour12}:${minute} ${period}`;
}
