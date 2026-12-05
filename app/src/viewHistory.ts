/**
 * The section being left goes on the Back stack; opening the section already on
 * screen adds nothing, and the stack keeps the last 30 moves.
 */
export function pushViewHistory(history: string[], previous: string, next: string, limit = 30): string[] {
  if (previous === next) return history;
  return [...history, previous].slice(-limit);
}
