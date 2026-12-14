import { NextRequest, NextResponse } from "next/server";
import {
  constantTimeTokenEqual,
  DESKTOP_TOKEN_COOKIE,
  DESKTOP_TOKEN_HEADER,
  getConfiguredDesktopToken,
  isDesktopTokenAuthorized,
} from "@/lib/auth/desktop-guard";

function isExemptApiPath(pathname: string): boolean {
  if (pathname === "/api/health" || pathname === "/api/health/") {
    return true;
  }
  if (pathname === "/api/files" || pathname.startsWith("/api/files/")) {
    return true;
  }
  return false;
}

export function middleware(req: NextRequest) {
  const expectedToken = getConfiguredDesktopToken();
  if (!expectedToken) {
    return NextResponse.next();
  }

  const { pathname } = req.nextUrl;
  const headerToken = req.headers.get(DESKTOP_TOKEN_HEADER);
  const cookieToken = req.cookies.get(DESKTOP_TOKEN_COOKIE)?.value;

  if (pathname.startsWith("/api/")) {
    if (isExemptApiPath(pathname)) {
      return NextResponse.next();
    }
    if (!isDesktopTokenAuthorized(headerToken, cookieToken, expectedToken)) {
      return NextResponse.json(
        { error: "Unauthorized desktop session." },
        { status: 401 }
      );
    }
    return NextResponse.next();
  }

  const res = NextResponse.next();
  if (
    constantTimeTokenEqual(headerToken, expectedToken) &&
    !constantTimeTokenEqual(cookieToken, expectedToken)
  ) {
    res.cookies.set(DESKTOP_TOKEN_COOKIE, expectedToken, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
    });
  }
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
