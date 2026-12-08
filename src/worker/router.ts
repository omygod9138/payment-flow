/**
 * Web-standard (Request → Response) router for the Cloudflare Worker.
 * It serves the same routes as the NestJS server and uses the same shared logic.
 * Node tests run it directly with an in-memory store.
 */
import {
  adminView,
  type AppDeps,
  asStrings,
  createSubscription,
  processResultCallback,
  processServerCallback,
  simulatedCallback,
  stateView,
} from '../app-core.js';
import { errorBody, HttpError, notFound } from '../http-error.js';
import { checkoutPage } from '../web/checkout-page.js';
import { ADMIN_PAGE } from '../web/admin-page.js';
import { DEMO_PAGE } from '../web/demo-page.js';

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const html = (body: string, extra: Record<string, string> = {}) =>
  new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8', ...extra } });
const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

async function formBody(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get('content-type') ?? '';
  const raw = await req.text();
  if (type.includes('application/json')) return asStrings(raw ? JSON.parse(raw) : {});
  return Object.fromEntries(new URLSearchParams(raw));
}

async function jsonBody<T>(req: Request): Promise<T | undefined> {
  const raw = await req.text();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, 'Body must be JSON');
  }
}

export async function handle(req: Request, deps: AppDeps): Promise<Response> {
  try {
    return await route(req, deps);
  } catch (err) {
    if (err instanceof HttpError) {
      // ECPay callbacks get plain text, everything else gets the NestJS-style JSON body.
      const path = new URL(req.url).pathname;
      return path.startsWith('/ecpay/') ? text(err.message, err.status) : json(errorBody(err.status, err.message), err.status);
    }
    console.error(err);
    return json(errorBody(500, (err as Error).message || 'Internal error'), 500);
  }
}

async function route(req: Request, deps: AppDeps): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();
  const m = (re: RegExp) => path.match(re);
  let match: RegExpMatchArray | null;

  if (method === 'GET' && path === '/') return html(DEMO_PAGE);
  if (method === 'GET' && path === '/admin') return html(ADMIN_PAGE, { 'Cache-Control': 'no-store' });
  if (method === 'GET' && (match = m(/^\/checkout\/([A-Za-z0-9]{1,20})$/))) {
    const { action, fields } = deps.billing.checkoutForm(match[1]);
    return html(checkoutPage(action, fields), { 'Cache-Control': 'no-store' });
  }

  if (method === 'POST' && (path === '/ecpay/first' || path === '/ecpay/period')) {
    processServerCallback(deps, path === '/ecpay/first' ? 'first' : 'period', await formBody(req));
    return text('1|OK');
  }
  if (method === 'POST' && path === '/ecpay/result') {
    const target = processResultCallback(deps, await formBody(req));
    return new Response(null, { status: 303, headers: { Location: target } });
  }

  if (method === 'GET' && path === '/api/state') return json(stateView(deps));
  if (method === 'GET' && path === '/api/admin') return json(adminView(deps));
  if (method === 'POST' && path === '/api/subscriptions') {
    return json(createSubscription(deps, await jsonBody(req)), 201);
  }
  if (method === 'POST' && (match = m(/^\/api\/subscriptions\/([A-Za-z0-9]{1,20})\/(reconcile|cancel)$/))) {
    const result = match[2] === 'reconcile' ? await deps.billing.reconcile(match[1]) : await deps.billing.cancel(match[1]);
    return json(result);
  }
  if (method === 'POST' && path === '/api/reconcile') return json(await deps.billing.reconcileAll());
  if (method === 'POST' && path === '/api/dev/simulate') {
    const { kind, payload } = simulatedCallback(deps, await jsonBody(req));
    // Send it through the real callback route, as ECPay would.
    const res = await handle(
      new Request(new URL(`/ecpay/${kind}`, url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload),
      }),
      deps,
    );
    return json({ httpStatus: res.status, response: await res.text(), sent: payload });
  }

  throw notFound(`Cannot ${method} ${path}`);
}
