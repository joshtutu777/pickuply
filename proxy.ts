import { NextResponse, type NextRequest } from "next/server";
import { hostBlocked, siteLockBlocks } from "@/lib/auth/site-lock";
import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  if (
    hostBlocked({
      allowed: process.env.ALLOWED_HOSTS,
      host: request.headers.get("host") ?? request.nextUrl.host,
      pathname: request.nextUrl.pathname,
    })
  ) {
    return new NextResponse(null, { status: 404 });
  }
  if (
    siteLockBlocks({
      lock: process.env.SITE_LOCK,
      pathname: request.nextUrl.pathname,
      header: request.headers.get("x-pickuply-lock"),
    })
  ) {
    return new NextResponse(null, { status: 404 });
  }
  return updateSession(request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sw\\.js|manifest\\.webmanifest|icons/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest)$).*)",
  ],
};
