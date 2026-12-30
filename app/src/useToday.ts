import { useEffect, useState } from 'react';
import { todayIso } from './format';

/**
 * Today's local date, checked from the clock just after midnight, every minute,
 * and whenever the app becomes visible or focused again. A phone that was
 * asleep across midnight therefore sees the new date as soon as it wakes,
 * without needing a reload.
 */
export function useToday(): string {
  const [today, setToday] = useState(todayIso);
  useEffect(() => {
    let timer = 0;
    const refresh = () => {
      const next = todayIso();
      setToday((current) => (current === next ? current : next));
    };
    const schedule = () => {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
      timer = window.setTimeout(() => { refresh(); schedule(); }, midnight.getTime() - now.getTime());
    };
    schedule();
    const minute = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(minute);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return today;
}
