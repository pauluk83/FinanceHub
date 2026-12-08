/**
 * Which parts of the signed-out sign-in card are shown.
 *
 * These are device preferences, not budget data: the login page renders before
 * any budget is loaded, so it cannot read `ds.settings`, and hiding the sample
 * budget says nothing about the money in the workspace. They live beside the
 * theme preference instead, and Settings → Menu layout is where they are set.
 */
export const LOGIN_SECTION_IDS = ['email', 'demo', 'theme'] as const;
export type LoginSection = (typeof LOGIN_SECTION_IDS)[number];

export const LOGIN_SECTIONS: { id: LoginSection; label: string; detail: string }[] = [
  {
    id: 'email',
    label: 'Email and password',
    detail: 'The email and password form, Create an account, Forgot password and the sign-in switches.',
  },
  {
    id: 'demo',
    label: 'Sample budget card',
    detail: 'The Explore a sample budget card and its Take a look around button.',
  },
  {
    id: 'theme',
    label: 'Theme switcher',
    detail: 'The Theme picker at the top of every signed-out card — sign-in, storage, verification and recovery.',
  },
];

const LOGIN_HIDDEN_KEY = 'financehub.login.hidden.v1';

/** A stored value that is not a known id is dropped, never trusted as-is. */
export function readHiddenLoginSections(): LoginSection[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(LOGIN_HIDDEN_KEY) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter(
      (entry): entry is LoginSection =>
        typeof entry === 'string' && (LOGIN_SECTION_IDS as readonly string[]).includes(entry),
    );
  } catch {
    return [];
  }
}

/** Writes the list in catalogue order so the stored value is stable. */
export function writeHiddenLoginSections(hidden: LoginSection[]): boolean {
  try {
    const next = LOGIN_SECTION_IDS.filter((id) => hidden.includes(id));
    window.localStorage.setItem(LOGIN_HIDDEN_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function isLoginSectionHidden(id: LoginSection): boolean {
  return readHiddenLoginSections().includes(id);
}
