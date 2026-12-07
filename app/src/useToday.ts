import { useEffect, useState } from 'react';
import { todayIso } from './format';

/**
 * Today's date, refreshed just after midnight so a bill due today starts
 * reducing the Starling balance without needing a reload.
 */
export function useToday(): string {
  const [today, setToday] = useState(todayIso);
  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
      timer = window.setTimeout(() => { setToday(todayIso()); schedule(); }, midnight.getTime() - now.getTime());
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, []);
  return today;
}
