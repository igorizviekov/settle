import { App as AntApp } from 'antd';
import { useMemo } from 'react';

type Show = (text: string, opts?: { duration?: number }) => void;

/**
 * Short confirmations ("Added to basket", "Payment received"), shown at the bottom centre of the screen.
 * Uses AntD's notification API because its message API only supports the top of the screen.
 */
export function useToast(): { success: Show; warning: Show; error: Show } {
  const { notification } = AntApp.useApp();
  return useMemo(() => {
    const show =
      (type: 'success' | 'warning' | 'error'): Show =>
      (text, opts) =>
        notification[type]({ title: text, placement: 'bottom', duration: opts?.duration ?? 3, className: 'toast' });
    return { success: show('success'), warning: show('warning'), error: show('error') };
  }, [notification]);
}
