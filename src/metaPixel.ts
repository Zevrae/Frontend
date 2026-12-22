import { useAuthStore } from './store/authStore';
import { activity } from './storeActivity';
import { tokenUtils } from './utils/token';
import type { Order } from './api/orders';

const pixel = '2104573846981134';
export const matchKey = 'zevrae:contact-match:v1:';
export const preference = 'zevrae:meta-consent:v1';
type Queue = ((...args: unknown[]) => void) & {
  queue: unknown[][];
  callMethod?: (...args: unknown[]) => void;
  push: Queue;
  disablePushState: boolean;
  version: string;
  loaded: boolean;
};
type Product = { id: string | number; price: number; quantity?: number };
let initialized = false;
let lastPath = '';
const sent = new Set<string>();

export function choice() {
  if (typeof window === 'undefined' ||
      !['www.zevrae.com', 'zevrae.com'].includes(window.location.hostname)) return 'off';
  try { return window.localStorage.getItem(preference); }
  catch { return 'off'; }
}

// Meta collects the current URL and referrer, so skip credential-bearing pages entirely.
function safeLocation() {
  const privateUrl = /reset-password|forgot-password|[?&#](?:[^=&#]*token|password|code|signature|email|phone)=/i;
  return !privateUrl.test(decodeURIComponent(window.location.href)) &&
    !privateUrl.test(decodeURIComponent(document.referrer || ''));
}

let revoked = false;
export function syncConsent() {
  if (!initialized) return;
  try {
    const block = choice() !== 'yes' || !safeLocation();
    if (block === revoked) return;
    (window as Window & { fbq?: Queue }).fbq?.('consent', block ? 'revoke' : 'grant');
    revoked = block;
    if (block) lastPath = '';
  } catch { /* An unavailable SDK must not block the storefront. */ }
}

// Capture only a landing click after ad consent, before the asynchronous Pixel loads.
function captureClick() {
  try {
    const ids = new URLSearchParams(window.location.search).getAll('fbclid');
    const click = ids[0];
    if (ids.length !== 1 || !click || !/^[A-Za-z0-9_-]{10,400}$/.test(click)) return;
    const existing = document.cookie.split('; ').find(c => c.startsWith('_fbc='));
    if (existing?.split('.').slice(3).join('.') === click) return;
    document.cookie = '_fbc=fb.1.' + Date.now() + '.' + click +
      '; Domain=zevrae.com; Path=/; Max-Age=7776000; SameSite=Lax; Secure';
  } catch { /* Cookie restrictions must not interrupt tracking or shopping. */ }
}

function client() {
  if (choice() !== 'yes' || !safeLocation()) return;
  captureClick();
  syncConsent();
  const w = window as Window & { fbq?: Queue; _fbq?: Queue };
  if (initialized) return w.fbq;
  if (!w.fbq) {
    const q = function (...args: unknown[]) {
      if (q.callMethod) q.callMethod(...args);
      else q.queue.push(args);
    } as Queue;
    q.queue = [];
    q.push = q;
    // Next.js navigation is measured by page() only.
    q.disablePushState = true;
    q.loaded = true;
    q.version = '2.0';
    w.fbq = w._fbq = q;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(script);
  }
  w.fbq('set', 'autoConfig', false, pixel);
  w.fbq('init', pixel);
  initialized = true;
  return w.fbq;
}

// Send only consented, allowlisted data. Never include URL parameters or customer details.
function dispatch(fb: Queue, name: string, params: { contents?: unknown[]; value?: number } = {}, orderId?: string) {
  if (choice() !== 'yes' || !safeLocation()) return;
  const id = orderId ? 'purchase-' + orderId : globalThis.crypto?.randomUUID?.();
  if (!id) { fb('trackSingle', pixel, name, params); return; }
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Ads-Consent': 'yes' };
    const token = tokenUtils.getToken();
    try {
      const member = useAuthStore.getState().user;
      const account = member?._id || member?.id;
      if (token && account && /^[a-f0-9]{24}$/i.test(account) &&
          localStorage.getItem(matchKey + account) === 'yes') {
        headers['X-Match-Account'] = account;
      }
    } catch { /* Contact matching defaults to off. */ }
    if (token && (name !== 'ViewContent' || headers['X-Match-Account'])) headers.Authorization = 'Bearer ' + token;
    // This diagnostic is never persisted or forwarded to other pages.
    const testCode = name === 'PageView' && window.location.pathname === '/'
      ? /^#meta-test=(TEST[0-9]{4,12})$/.exec(window.location.hash)?.[1] : undefined;
    if (token || name === 'ViewContent') void fetch('/meta-events', {
      method: 'POST', headers, keepalive: true, mode: 'same-origin', redirect: 'error',
      referrerPolicy: 'origin',
      body: JSON.stringify({ name, id, testCode, path: window.location.pathname,
        items: params.contents, value: params.value })
    }).catch(() => {});
  } catch { /* Browser delivery can still succeed independently. */ }
  fb('trackSingle', pixel, name, params, { eventID: id });
}

export function page(path: string) {
  try {
    const fb = client();
    if (fb && path && path !== lastPath) {
      dispatch(fb, 'PageView');
      lastPath = path;
    }
  } catch { /* Analytics must never interrupt navigation. */ }
}

export function commerce(event: 'ViewContent' | 'AddToCart' | 'InitiateCheckout' | 'Purchase',
                         items: Product[], total?: number, orderId?: string) {
  try {
    if (event === 'AddToCart') activity('CartAdd', String(items[0]?.id));
    if (event === 'Purchase' && orderId) {
      try {
        const key = 'store-order:' + orderId;
        if (!sessionStorage.getItem(key)) {
          activity('OrderConfirmation', undefined, orderId);
          sessionStorage.setItem(key,'1');
        }
      } catch {}
    }
    if (!items.length || (event === 'Purchase' && !orderId)) return;
    const contents = items.map(i => ({
      id: String(i.id), quantity: i.quantity ?? 1, item_price: Number(i.price),
    }));
    if (items.some(i => !i.id) || contents.some(i => !Number.isFinite(i.item_price) ||
        i.item_price < 0 || !Number.isInteger(i.quantity) || i.quantity < 1)) return;
    const value = total ?? contents.reduce((sum, i) => sum + i.quantity * i.item_price, 0);
    if (!Number.isFinite(value) || value < 0) return;
    const fb = client();
    if (!fb) return;
    const params = {
      currency: 'INR', value: Number(value.toFixed(2)), content_type: 'product',
      content_ids: contents.map(i => i.id), contents,
      num_items: contents.reduce((sum, i) => sum + i.quantity, 0),
    };
    if (!orderId) {
      dispatch(fb, event, params);
      return;
    }
    const key = 'zevrae:purchase:' + orderId;
    if (sent.has(key)) return;
    try { if (window.sessionStorage.getItem(key)) return; } catch {}
    dispatch(fb, event, params, orderId);
    sent.add(key);
    try { window.sessionStorage.setItem(key, '1'); } catch {}
  } catch { /* Keep checkout independent of tracking failures. */ }
}

export function purchased(order: Order) {
  if (!order?.id || !Array.isArray(order.items) || order.order_status === 'cancelled' ||
      ['failed', 'refunded'].includes(order.payment_status)) return;
  commerce('Purchase', order.items.map(i => ({
    id: i.product, price: i.price, quantity: i.quantity,
  })), order.total, order.id);
}
