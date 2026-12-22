import type { Order } from './api/orders';

const pixel = '2104573846981134';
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

function client() {
  if (choice() !== 'yes' || !safeLocation()) return;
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

export function page(path: string) {
  try {
    const fb = client();
    if (fb && path && path !== lastPath) {
      fb('trackSingle', pixel, 'PageView');
      lastPath = path;
    }
  } catch { /* Analytics must never interrupt navigation. */ }
}

export function commerce(event: 'ViewContent' | 'AddToCart' | 'InitiateCheckout' | 'Purchase',
                         items: Product[], total?: number, orderId?: string) {
  try {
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
      fb('trackSingle', pixel, event, params);
      return;
    }
    const key = 'zevrae:purchase:' + orderId;
    if (sent.has(key)) return;
    try { if (window.sessionStorage.getItem(key)) return; } catch {}
    fb('trackSingle', pixel, event, params, { eventID: 'purchase-' + orderId });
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
