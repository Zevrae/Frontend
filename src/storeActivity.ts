import { tokenUtils } from './utils/token';

type Action = 'Visit'|'Product'|'CartAdd'|'LoginPrompt'|'CheckoutClick'|'Checkout'|'OrderConfirmation';
export const storePreference = 'zevrae:store-analytics:v1';
let previous = '';
export function prefs() {
  try { return window.localStorage.getItem(storePreference) === 'yes'; } catch { return false; }
}
export function setPrefs(enabled: boolean) {
  try {
    window.localStorage.setItem(storePreference, enabled ? 'yes' : 'no');
    if (!enabled) {
      previous = '';
      sessionStorage.removeItem('storeActivitySession');
      sessionStorage.removeItem('storeActivitySource');
    }
  } catch { /* No storage, no collection. */ }
}
export function activity(kind: Action, product?: string, order?: string) {
  try {
    if (!prefs() || !['www.zevrae.com','zevrae.com'].includes(location.hostname)) return;
    const path = location.pathname;
    if (/password|account|verify|auth|token/i.test(path)) return;
    if (kind === 'Visit' && previous === path) return;
    if (kind === 'Visit') previous = path;
    let session = sessionStorage.getItem('storeActivitySession');
    if (!session) {
      session = crypto.randomUUID();
      sessionStorage.setItem('storeActivitySession',session);
    }
    let source = sessionStorage.getItem('storeActivitySource');
    if (!source) {
      const utm = new URLSearchParams(location.search).get('utm_source')?.toLowerCase();
      const host = document.referrer ? new URL(document.referrer).hostname : '';
      source = utm === 'ig' || utm === 'instagram' || /(^|\.)instagram\.com$/.test(host) ? 'instagram'
        : utm === 'facebook' || /(^|\.)facebook\.com$/.test(host) ? 'facebook'
        : utm === 'google' || /(^|\.)google\.com$/.test(host) ? 'google'
        : host || utm ? 'other' : 'direct';
      sessionStorage.setItem('storeActivitySource',source);
    }
    const section = path === '/' ? 'home' : /^\/(product|bag|checkout|collection)(?:\/|$)/.exec(path)?.[1] || 'other';
    const headers: Record<string,string> = { 'Content-Type':'application/json' };
    const token = tokenUtils.getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    void fetch('https://api.zevrae.com/api/activity', {
      method:'POST', headers, redirect:'error', referrerPolicy:'origin', keepalive:true,
      body:JSON.stringify({kind, session, source, section, product, order, consent:true})
    }).catch(()=>{});
  } catch { /* Keep storefront actions independent of analytics. */ }
}
