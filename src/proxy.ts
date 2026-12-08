import { NextResponse, type NextRequest } from "next/server";

// A convenience redirect for pages only: a device with no session cookie goes to /pair. It is NOT the
// gate. Every API route checks the session against the database itself (src/server/auth.ts), and the
// pages hold no data: they fetch it through those routes.
const COOKIE = "siege_session";

export function proxy(request: NextRequest) {
  if (request.cookies.get(COOKIE)) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = "/pair";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  // Pages only: /pair itself, API routes, Next's files, the PWA shell and icons pass through.
  matcher: ["/((?!pair|api/|_next/|sw.js|manifest.json|icon-|apple-touch-icon|favicon).*)"],
};
