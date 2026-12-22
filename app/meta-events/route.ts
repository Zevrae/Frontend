import { NextRequest } from 'next/server';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type { Order } from '@/api/orders';

export const runtime = 'nodejs';
const allowed = new Set(['PageView','ViewContent','AddToCart','InitiateCheckout','Purchase']);
const windows = new Map<string, { until: number; count: number }>();

function limit(ip: string) {
  const now = Date.now();
  const prior = windows.get(ip);
  if (prior && prior.until > now) return ++prior.count > 90;
  if (windows.size >= 5000) {
    for (const [k, v] of windows) if (v.until <= now) windows.delete(k);
    if (windows.size >= 5000) return true;
  }
  windows.set(ip, { until: now + 60000, count: 1 });
  return false;
}

export async function POST(req: NextRequest) {
  const stop = (status: number) => new Response(null, { status });
  const origin = req.headers.get('origin');
  if (!origin || !['https://www.zevrae.com','https://zevrae.com'].includes(origin) ||
      req.nextUrl.origin !== origin || req.headers.get('x-ads-consent') !== 'yes' ||
      req.headers.get('content-type') !== 'application/json') return stop(403);
  const token = process.env.META_CAPI_ACCESS_TOKEN;
  if (!token || process.env.VERCEL_ENV !== 'production') return stop(503);
  const ip = (req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const ua = req.headers.get('user-agent');
  if (!isIP(ip) || !ua || ua.length > 1024) return stop(400);
  if (limit(ip)) return stop(429);
  if (Number(req.headers.get('content-length')) > 16384) return stop(413);
  try {
    const body = await req.text();
    if (body.length > 16384) return stop(413);
    const { name, id, path, items, value, testCode } = JSON.parse(body);
    if (!allowed.has(name) || typeof id !== 'string' || typeof path !== 'string' ||
        !/^\/[a-zA-Z0-9/_-]{0,220}$/.test(path) || /password|token|auth|verify|account/i.test(path)) return stop(400);
    const purchase = name === 'Purchase';
    if (!(purchase ? /^purchase-[a-zA-Z0-9_-]{1,80}$/ : /^[a-f0-9-]{36}$/).test(id)) return stop(400);
    let lines = items;
    let amount = value;
    const auth = req.headers.get('authorization');
    const viewing = name === 'ViewContent';
    if (viewing) {
      // Validate guest and member views against the catalog, never against the cart.
      if (!Array.isArray(lines) || lines.length !== 1 || typeof lines[0]?.id !== 'string' ||
          !/^[a-f0-9]{24}$/i.test(lines[0].id) || lines[0].quantity !== 1) return stop(400);
      const productId = lines[0].id;
      const catalog = await fetch('https://api.zevrae.com/api/products/' + productId, {
        redirect:'error', cache:'no-store', signal:AbortSignal.timeout(4000)
      });
      if (!catalog.ok) return stop(404);
      const product = (await catalog.json()).data;
      if ((product?.id || product?._id) !== productId || product.is_active === false ||
          product.price == null) return stop(404);
      amount = Number(product.price);
      lines = [{ id:productId, quantity:1, item_price:amount }];
    } else if (!auth?.startsWith('Bearer ')) return stop(401);
    const lookup = (path: string) => fetch('https://api.zevrae.com/api/' + path, {
      headers: { Authorization: auth! }, cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!purchase && !viewing) {
      // Keep cart and checkout checks behind authenticated sessions.
      const cart = async () => {
        const response = await lookup('cart');
        if (!response.ok) return null;
        const data = (await response.json()).data;
        return Array.isArray(data?.items) ? data.items : null;
      };
      let current = await cart();
      if (!current) return stop(401);
      if (name === 'AddToCart' || name === 'InitiateCheckout') {
        type Row = { product: string; quantity: number; price: number };
        const matches = () => Array.isArray(lines) && lines.length > 0 && lines.length <= 100 &&
          lines.every(line => current?.some((i: Row) => i.product === line.id &&
            i.quantity >= line.quantity && Number(i.price) === line.item_price));
        // The cart store persists optimistic updates asynchronously.
        if (!matches()) {
          await new Promise(resolve => setTimeout(resolve, 650));
          current = await cart();
        }
        if (!matches()) return stop(409);
        amount = lines.reduce((sum: number, i: { quantity: number; item_price: number }) =>
          sum + i.quantity * i.item_price, 0);
      }
    }
    if (purchase) {
      const orderId = id.slice(9);
      const res = await fetch('https://api.zevrae.com/api/orders/' + orderId, {
        headers: { Authorization: auth! }, cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return stop(403);
      const order: Order = (await res.json()).data;
      if (order?.id !== orderId || order.order_status === 'cancelled' ||
          (order.payment_method === 'cod'
            ? order.order_status !== 'placed' || ['failed','refunded'].includes(order.payment_status)
            : order.payment_status !== 'paid')) return stop(409);
      amount = order.total;
      lines = order.items.map(i => ({ id: i.product, quantity: i.quantity, item_price: i.price }));
    }
    let custom_data;
    if (name !== 'PageView') {
      if (!Array.isArray(lines) || !lines.length || lines.length > 100 ||
          !Number.isFinite(amount) || amount < 0 || amount > 10000000) return stop(400);
      const contents: { id: string; quantity: number; item_price: number }[] = [];
      for (const line of lines) {
        const { id, quantity, item_price } = line;
        if (typeof id !== 'string' || !/^[\w.-]{1,100}$/.test(id) ||
            !Number.isInteger(quantity) || quantity < 1 || quantity > 1000 ||
            !Number.isFinite(item_price) || item_price < 0) return stop(400);
        contents.push({ id, quantity, item_price });
      }
      custom_data = { currency: 'INR', value: amount, content_type: 'product',
        content_ids: contents.map(i => i.id), contents };
    }
    const cookie = (key: string) => {
      const v = req.cookies.get(key)?.value;
      return v && /^fb\.\d+\.\d+\.[\w.-]{1,400}$/.test(v) ? v : undefined;
    };
    // Optional contact matching is scoped to a single consenting account.
    const contacts: { em?: string[]; ph?: string[] } = {};
    const owner = req.headers.get('x-match-account');
    if (owner && /^[a-f0-9]{24}$/i.test(owner) && auth?.startsWith('Bearer ')) {
      try {
        const response = await fetch('https://api.zevrae.com/api/auth/me', {
          headers: { Authorization: auth }, cache:'no-store', redirect:'error',
          signal: AbortSignal.timeout(1800)
        });
        if (response.ok) {
          const json = await response.json();
          const member = json?.data ?? json;
          if ((member?._id || member?.id) === owner && member.is_active !== false) {
            const hash = (s: string) => createHash('sha256').update(s).digest('hex');
            const email = String(member.email || '').trim().toLowerCase();
            if (member.is_email_verified === true && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
              contacts.em = [hash(email)];
            const raw = String(member.phone || '').replace(/[ ()-]/g, '');
            const phone = /^[6-9]\d{9}$/.test(raw) ? '91' + raw :
              /^\+[1-9]\d{7,14}$/.test(raw) ? raw.slice(1) : /^91[6-9]\d{9}$/.test(raw) ? raw : '';
            if (phone && !/^(\d)\1{9}$/.test(phone.slice(-10))) contacts.ph = [hash(phone)];
          }
        }
      } catch { /* Profile failures must not prevent ordinary event delivery. */ }
    }
    const event = {
      event_name: name, event_id: id, action_source: 'website',
      event_time: Math.floor(Date.now()/1000), event_source_url: origin + path,
      user_data: { ...contacts, client_ip_address: ip, client_user_agent: ua, fbp: cookie('_fbp'), fbc: cookie('_fbc') },
      custom_data,
    };
    // Only a signed-in homepage verification may carry a Meta test code.
    const test_event_code = !!auth && name === 'PageView' && path === '/' &&
      typeof testCode === 'string' && /^TEST[0-9]{4,12}$/.test(testCode) ? testCode : undefined;
    const result = await fetch('https://graph.facebook.com/v23.0/2104573846981134/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ data: [event], test_event_code }), redirect: 'error', signal: AbortSignal.timeout(6500)
    });
    const data = await result.json();
    if (!result.ok || data.events_received !== 1) {
      console.warn('Meta event rejected', name, result.status, data.error?.code);
      return stop(502);
    }
    console.info(test_event_code ? 'Meta test accepted' : 'Meta event accepted', name);
    return stop(204);
  } catch { return stop(400); }
}
