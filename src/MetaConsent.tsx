'use client';

import { activity, prefs, setPrefs, storePreference } from './storeActivity';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { useAuthStore } from './store/authStore';
import { matchKey, choice, commerce, page, preference, syncConsent } from './metaPixel';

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
  const opted = useSyncExternalStore(subscribe, prefs, () => false);
  const viewed = useRef('');
  useEffect(() => {
    const id = opted && product?.id ? String(product.id) : '';
    if (id && id !== viewed.current) activity('Product', id);
    viewed.current = id;
  }, [product?.id, opted]);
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
  const opted = useSyncExternalStore(subscribe, prefs, () => false);
  const recorded = useRef(false);
  useEffect(() => {
    if (opted && !recorded.current && items.length) {
      activity('Checkout');
      recorded.current = true;
    }
  }, [items.length, opted]);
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
  const stored = useSyncExternalStore(subscribe, prefs, () => false);
  const account = useAuthStore(s => s.user?._id || s.user?.id);
  const key = account ? matchKey + account : '';
  const enabled = useSyncExternalStore(subscribe, () => {
    try { return !!key && choice() === 'yes' && localStorage.getItem(key) === 'yes'; }
    catch { return false; }
  }, () => false);
  const [contact, setContact] = useState<{ key:string; yes:boolean } | null>(null);
  const checked = contact?.key === key ? contact.yes : enabled;
  const [draft, setDraft] = useState<boolean | null>(null);
  useEffect(() => {
    function resetDraft(e: StorageEvent) { if (e.key === null || e.key === storePreference) setDraft(null); }
    window.addEventListener('storage', resetDraft);
    return () => window.removeEventListener('storage', resetDraft);
  }, []);
  useEffect(() => { if (path) activity('Visit'); }, [path]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    syncConsent();
    if (consent === 'yes' && path) page(window.location.pathname);
  }, [consent, path]);
  function save(allow: boolean) {
    try {
      if (key) {
        if (allow && checked) localStorage.setItem(key, 'yes');
        else localStorage.removeItem(key);
      }
      window.localStorage.setItem(preference, allow ? 'yes' : 'no');
      syncConsent();
    } catch { /* Default to no tracking when storage is unavailable. */ }
    if (draft !== null) setPrefs(draft);
    setContact(null);
    setDraft(null);
    if (prefs()) activity('Visit');
    setEditing(false);
    window.dispatchEvent(new Event(change));
  }
  if (consent === 'off') return null;
  if (consent && !editing) return (
    <button type="button" className="block mx-auto p-3 text-xs underline"
      onClick={() => setEditing(true)}>Privacy preferences</button>
  );
  return (
    <aside aria-label="Ad cookie preferences"
      className="fixed bottom-4 left-4 right-4 z-[9999] max-w-md border bg-white p-5 text-sm text-black shadow-lg">
      <p>Allow Meta Pixel cookies to measure ads? Meta will receive page visits, product activity
        and order values. You can change your choice below the footer.</p>
      {key && <label className="block mt-3">
        <input type="checkbox" checked={checked}
          onChange={e => setContact({ key, yes: e.target.checked })} /> Optional Meta ad matching.
        If you select Allow ads, share your hashed verified email and hashed profile phone number
        with Meta to match shopping activity to your Meta account and measure ads.
        This choice applies to this account in this browser. Uncheck and save to stop.
      </label>}
      <label className="block mt-3"><input type="checkbox" checked={draft ?? stored}
        onChange={e => setDraft(e.target.checked)} /> Optional store analytics. Save visits,
        traffic source and shopping actions for 30 days, linked to your account when signed in.
        Either button saves this separate preference.</label>
      <div className="mt-3 flex gap-3">
        <button type="button" className="border px-4 py-2" onClick={() => save(false)}>Decline ads</button>
        <button type="button" className="border px-4 py-2" onClick={() => save(true)}>Allow ads</button>
      </div>
    </aside>
  );
}
