import { BrandMark } from '../brandMark';

/** Neutral loading screen used by the app shell and lazy routes. */
export function AuthLoading() {
  return (
    <div className="auth-loading">
      <BrandMark />
      <div>
        <strong>FinanceHub™</strong>
        <span>Checking your secure session…</span>
      </div>
    </div>
  );
}
