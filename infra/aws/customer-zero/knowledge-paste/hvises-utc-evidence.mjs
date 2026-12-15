const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/;

// JavaScript parses some impossible calendar dates by carrying into the next month.
export function utcMillis(value) {
  if (typeof value !== "string" || !utcTimestamp.test(value)) return NaN;
  const millis = Date.parse(value);
  if (!Number.isFinite(millis) || new Date(millis).toISOString().slice(0, 19) !== value.slice(0, 19)) return NaN;
  return millis;
}
