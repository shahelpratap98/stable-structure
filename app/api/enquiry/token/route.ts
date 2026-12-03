import { NextResponse, type NextRequest } from "next/server";
import { enquirySecret, makeToken } from "@/lib/enquiry-guard";
import { hitMemory, ipFrom } from "@/lib/rate-limit-memory";

// The contact form fetches this when the page loads and sends the token back
// with the enquiry (see lib/enquiry-guard.ts). It also says whether the
// Cloudflare Turnstile check is switched on, and with which public site key.

export async function GET(request: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  if (!hitMemory(`enquiry-token:${ipFrom(request.headers)}`, 60, 600).ok) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429, headers });
  }
  const turnstile = process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY ? process.env.TURNSTILE_SITE_KEY : null;
  return NextResponse.json({ token: makeToken(enquirySecret()), turnstile }, { headers });
}
