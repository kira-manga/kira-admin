import { NextResponse, type NextRequest } from 'next/server';

import { buildContentSecurityPolicy, generateCspNonce } from './lib/csp';

function allowHttpOrigin(): boolean {
  return process.env.NODE_ENV !== 'production'
    || process.env.KIRA_ADMIN_ALLOW_HTTP === 'true'
    || /^http:\/\//i.test(process.env.KIRA_ADMIN_ORIGIN?.trim() ?? '');
}

export function proxy(request: NextRequest) {
  const nonce = generateCspNonce();
  const csp = buildContentSecurityPolicy(nonce, {
    allowHttp: allowHttpOrigin(),
    isDev: process.env.NODE_ENV === 'development',
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico).*)',
    },
  ],
};
