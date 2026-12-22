'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { choice, commerce, page, preference } from './metaPixel';

const change = 'zevrae:consent-change';
function subscribe(fn: () => void) {
  window.addEventListener(change, fn);
  window.addEventListener('storage', fn);
  return () => {
    window.removeEventListener(change, fn);
    window.removeEventListener('storage', fn);
  };
}
const server = () => 'off';
const useChoice = () => useSyncExternalStore(subscribe, choice, server);

export function useProductView(product?: { id: string | number; price: number } | null) {
  const consent = useChoice();
  const seen = useRef('');
  useEffect(() => {
    if (!product?.id || consent !== 'yes') { seen.current = ''; return; }
    if (seen.current === String(product.id)) return;
    page(window.location.pathname);
    commerce('ViewContent', [{ id: product.id, price: product.price }]);
    seen.current = String(product.id);
  }, [product, consent]);
}

export function useCheckoutEvent(items: Parameters<typeof commerce>[1], subtotal: number) {
  const consent = useChoice();
  const started = useRef(false);
  useEffect(() => {
    if (consent !== 'yes' || !items.length || started.current) return;
    page(window.location.pathname);
    commerce('InitiateCheckout', items, subtotal);
    started.current = true;
  }, [items, subtotal, consent]);
}

export function MetaConsent() {
  const consent = useChoice();
  const path = usePathname();
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (consent === 'yes' && path) page(window.location.pathname);
  }, [consent, path]);
  function save(allow: boolean) {
    try {
      window.localStorage.setItem(preference, allow ? 'yes' : 'no');
      if (allow || consent === 'yes') {
        (window as Window & { fbq?: (...args: string[]) => void }).fbq?.('consent', allow ? 'grant' : 'revoke');
      }
    } catch { /* Default to no tracking when storage is unavailable. */ }
    setEditing(false);
    window.dispatchEvent(new Event(change));
  }
  if (consent === 'off') return null;
  if (consent && !editing) return (
    <button type="button" className="block mx-auto p-3 text-xs underline"
      onClick={() => setEditing(true)}>Ad cookie preferences</button>
  );
  return (
    <aside aria-label="Ad cookie preferences"
      className="fixed bottom-4 left-4 right-4 z-[9999] max-w-md border bg-white p-5 text-sm text-black shadow-lg">
      <p>Allow Meta Pixel cookies to measure ads? Meta will receive page visits, product activity
        and order values. You can change your choice below the footer.</p>
      <div className="mt-3 flex gap-3">
        <button type="button" className="border px-4 py-2" onClick={() => save(false)}>Decline</button>
        <button type="button" className="border px-4 py-2" onClick={() => save(true)}>Allow</button>
      </div>
    </aside>
  );
}
