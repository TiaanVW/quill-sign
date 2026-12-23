const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Formats a date with tokens YYYY, MMM (short English month), MM and DD. Other text is kept. */
export function formatDate(date: Date, format: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const tokens: Record<string, string> = {
    YYYY: String(date.getFullYear()),
    MMM: MONTHS[date.getMonth()],
    MM: pad(date.getMonth() + 1),
    DD: pad(date.getDate()),
  };
  return format.replace(/YYYY|MMM|MM|DD/g, (t) => tokens[t]);
}
