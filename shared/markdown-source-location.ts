export function markdownSourceLocation(lineStart?: number, lineEnd?: number, lineCount?: number) {
  if (lineStart === undefined || !Number.isInteger(lineStart) || lineStart < 1) return;
  const limit = lineCount ?? Number.MAX_SAFE_INTEGER;
  const first = Math.min(lineStart, limit);
  const last = lineEnd !== undefined && Number.isInteger(lineEnd) && lineEnd >= lineStart
    ? Math.min(lineEnd, limit) : first;
  return { first, last };
}
