/**
 * A question handed from the Savings plan to the AI assistant.
 *
 * It lives in session storage for one navigation only: the assistant reads it
 * on open and clears it, so a later visit starts blank. It never holds budget
 * data that is not already on screen, and it is not part of the document.
 */
const KEY = 'financehub.plan.question';

export function setPlanQuestion(text: string): void {
  try {
    sessionStorage.setItem(KEY, text);
  } catch {
    // Private mode or a blocked store: the chat simply opens without a question.
  }
}

export function takePlanQuestion(): string {
  try {
    const value = sessionStorage.getItem(KEY);
    if (value) sessionStorage.removeItem(KEY);
    return value ?? '';
  } catch {
    return '';
  }
}
