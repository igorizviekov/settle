import type { Country, Currency } from '@settle/shared';
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useMe, type BasketItem } from './api';

/** A tiny localStorage-backed store that also syncs across browser tabs. */
function createPersistentStore<T>(key: string, fallback: T) {
  const read = (): T => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  let value = read();
  const listeners = new Set<() => void>();
  window.addEventListener('storage', (e) => {
    if (e.key === key) {
      value = read();
      listeners.forEach((l) => l());
    }
  });
  return {
    get: () => value,
    set(next: T) {
      value = next;
      localStorage.setItem(key, JSON.stringify(next));
      listeners.forEach((l) => l());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// ---------------------------------------------------------------------------
// Basket
// ---------------------------------------------------------------------------

const basketStore = createPersistentStore<BasketItem[]>('settle.basket', []);

export function useBasket() {
  const items = useSyncExternalStore(basketStore.subscribe, basketStore.get);

  const setQuantity = useCallback((productId: string, quantity: number) => {
    const current = basketStore.get();
    const next =
      quantity <= 0
        ? current.filter((i) => i.productId !== productId)
        : current.some((i) => i.productId === productId)
          ? current.map((i) => (i.productId === productId ? { ...i, quantity } : i))
          : [...current, { productId, quantity }];
    basketStore.set(next);
  }, []);

  const add = useCallback(
    (productId: string, max: number) => {
      const existing = basketStore.get().find((i) => i.productId === productId)?.quantity ?? 0;
      setQuantity(productId, Math.min(existing + 1, max));
    },
    [setQuantity],
  );

  return {
    items,
    count: items.reduce((n, i) => n + i.quantity, 0),
    quantityOf: (productId: string) => items.find((i) => i.productId === productId)?.quantity ?? 0,
    add,
    setQuantity,
    remove: (productId: string) => setQuantity(productId, 0),
    clear: () => basketStore.set([]),
  };
}

// ---------------------------------------------------------------------------
// Market: a signed-in customer's own currency and country, or the visitor's pick
// ---------------------------------------------------------------------------

export interface Market {
  currency: Currency;
  country: Country;
}

export const MARKETS: Record<'GB' | 'IE', Market> = {
  GB: { currency: 'GBP', country: 'GB' },
  IE: { currency: 'EUR', country: 'IE' },
};

const marketStore = createPersistentStore<Market>('settle.market', MARKETS.GB);

export function useMarket(): Market & { locked: boolean; setMarket: (m: Market) => void } {
  const { data: me } = useMe();
  const chosen = useSyncExternalStore(marketStore.subscribe, marketStore.get);
  if (me) return { currency: me.orderCurrency, country: me.deliveryCountry, locked: true, setMarket: () => undefined };
  return { ...chosen, locked: false, setMarket: marketStore.set };
}

// ---------------------------------------------------------------------------
// UI: sign-in dialog and basket drawer, openable from anywhere
// ---------------------------------------------------------------------------

interface UiState {
  signInOpen: boolean;
  basketOpen: boolean;
  openSignIn: () => void;
  closeSignIn: () => void;
  openBasket: () => void;
  closeBasket: () => void;
}

const UiContext = createContext<UiState | null>(null);

export function UiProvider({ children }: { children: ReactNode }) {
  const [signInOpen, setSignIn] = useState(false);
  const [basketOpen, setBasket] = useState(false);
  const value = useMemo(
    () => ({
      signInOpen,
      basketOpen,
      openSignIn: () => setSignIn(true),
      closeSignIn: () => setSignIn(false),
      openBasket: () => setBasket(true),
      closeBasket: () => setBasket(false),
    }),
    [signInOpen, basketOpen],
  );
  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}

export function useUi(): UiState {
  const ctx = useContext(UiContext);
  if (!ctx) throw new Error('useUi must be used inside UiProvider');
  return ctx;
}
