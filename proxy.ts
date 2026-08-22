import { NextRequest, NextResponse } from 'next/server'

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const auth = request.cookies.get('dash_auth')?.value

  if (auth === process.env.DASHBOARD_PASSWORD) return NextResponse.next()

  // Machine access to the API: a bearer token separate from the human
  // dashboard password, for programmatic callers (e.g. Claude Code) that
  // can't do the cookie-based login flow.
  if (pathname.startsWith('/api/')) {
    const authHeader = request.headers.get('authorization')
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
    if (bearer && process.env.METRICS_API_KEY && bearer === process.env.METRICS_API_KEY) {
      return NextResponse.next()
    }
  }

  const isPublic =
    pathname.startsWith('/login') ||
    pathname.startsWith('/api/login') ||
    pathname.startsWith('/api/auth')

  if (isPublic) return NextResponse.next()

  return NextResponse.redirect(new URL('/login', request.url))
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
