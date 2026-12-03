import { NextResponse, type NextRequest } from "next/server";
import { sendEmail } from "@/lib/email";
import { ipFrom } from "@/lib/rate-limit-memory";
import { rateLimit } from "@/lib/rate-limit";
import { checkToken, enquirySecret, makeToken, scoreEnquiry, SPAM_DROP, SPAM_FLAG } from "@/lib/enquiry-guard";
import { confirmPage, resultPage } from "./pages";

// The website's "Make an enquiry" form (contact page) posts here. The enquiry
// is emailed to the office through Resend, with Reply-To set to the visitor so
// a reply in Outlook goes straight back to them.
//
// main.js submits with fetch and gets JSON back. Without JavaScript the form
// still posts here as a normal form, and the visitor gets a plain page back
// (pages.ts): first a "check your enquiry" step, then the result.
//
// Spam: a hidden honeypot field, a per-connection limit shared across servers,
// a signed form token the page fetches on load, a content score, and (only
// when TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set) Cloudflare
// Turnstile. See lib/enquiry-guard.ts.

const TO = process.env.ENQUIRY_TO || "gajan@stablestructure.co.nz";
const LIMITS = { name: 120, phone: 40, email: 200, role: 60, service: 120, message: 5000 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Fields = Record<keyof typeof LIMITS | "website" | "ft" | "turnstile", string>;

async function readFields(request: NextRequest): Promise<{ fields: Fields; json: boolean }> {
  const json = (request.headers.get("content-type") ?? "").includes("application/json");
  let raw: Record<string, unknown> = {};
  try {
    raw = json ? await request.json() : Object.fromEntries(await request.formData());
  } catch {
    // empty or malformed body: validation below rejects it
  }
  const get = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string).trim() : "");
  return {
    json,
    fields: {
      name: get("name"),
      phone: get("phone"),
      email: get("email"),
      role: get("role"), // homeowner, builder, architect...
      service: get("service"),
      message: get("message"),
      website: get("website"), // honeypot: hidden from people, filled in by bots
      ft: get("ft"), // form token from /api/enquiry/token
      turnstile: get("cf-turnstile-response"),
    },
  };
}

const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

// JavaScript submissions get JSON; a browser without JavaScript gets a page.
function reply(json: boolean, status: number, error?: string) {
  if (json) return NextResponse.json(error ? { ok: false, error } : { ok: true }, { status, headers: { "Cache-Control": "no-store" } });
  return new NextResponse(resultPage(!error, error), { status, headers: HTML_HEADERS });
}

function confirm(f: Fields, token: string, note?: string) {
  const { name, phone, email, role, service, message } = f;
  return new NextResponse(confirmPage({ name, phone, email, role, service, message }, token, note), { status: 200, headers: HTML_HEADERS });
}

export async function POST(request: NextRequest) {
  const { fields: f, json } = await readFields(request);

  const ip = ipFrom(request.headers);

  // A few genuine enquiries an hour per connection is plenty.
  if (!(await rateLimit("enquiry", ip)).ok) {
    return reply(json, 429, "Too many enquiries from this connection.");
  }

  // Bots fill the hidden field. Pretend it worked so they don't adapt.
  if (f.website) return reply(json, 200);

  if (!f.name || !f.phone || !f.email) return reply(json, 400, "Please fill in your name, phone and email.");
  if (!EMAIL_RE.test(f.email)) return reply(json, 400, "Please check your email address.");
  for (const [k, max] of Object.entries(LIMITS)) {
    if (f[k as keyof typeof LIMITS].length > max) return reply(json, 400, "That enquiry is too long. Please shorten it.");
  }

  // Form token: bots that post here directly never loaded the page.
  const secret = enquirySecret();
  const token = checkToken(secret, f.ft);
  if (!token.ok && !json && token.reason !== "invalid") {
    // A browser without JavaScript couldn't fetch a token, so it gets a
    // "check your enquiry" page that carries one, and sends from there. Bots
    // posting here directly don't press the button on it.
    if (token.reason === "too-fast") return confirm(f, f.ft, "Please press Send enquiry again.");
    return confirm(f, makeToken(secret));
  }
  if (!token.ok) {
    if (token.reason === "expired") return reply(json, 400, "This page has been open a long time. Please refresh it and send again.");
    console.info("[enquiry] blocked:", token.reason);
    return reply(json, 200); // pretend it worked so bots don't adapt
  }

  // Turnstile needs JavaScript, so it only applies to JavaScript submissions;
  // the no-JavaScript route is covered by the step above.
  if (json && process.env.TURNSTILE_SECRET_KEY && !(await turnstileOk(f.turnstile, ip))) {
    return reply(json, 400, "Please complete the security check and send again.");
  }

  const spam = scoreEnquiry(f);
  if (spam.score >= SPAM_DROP) {
    console.info(`[enquiry] dropped as spam (score ${spam.score}): ${spam.reasons.join(", ")}`);
    return reply(json, 200);
  }
  const flagged = spam.score >= SPAM_FLAG;

  const sent = await sendEmail({
    to: TO,
    replyTo: f.email,
    subject: `${flagged ? "[Possible spam] " : ""}Website enquiry: ${f.service || "General"} - ${f.name}`.replace(/[\r\n]+/g, " "),
    paragraphs: [
      `New enquiry from the website contact form.`,
      `Name: ${f.name}`,
      `Phone: ${f.phone}`,
      `Email: ${f.email}`,
      `I am a: ${f.role || "Not specified"}`,
      `Service: ${f.service || "Not specified"}`,
      `Project details: ${f.message || "(none given)"}`,
      `Reply to this email to answer ${f.name} directly.`,
      ...(flagged ? [`Marked as possible spam because of: ${spam.reasons.join(", ")}. If it is a real enquiry, just reply as normal.`] : []),
    ],
    footer: "Sent from the enquiry form on stablestructure.co.nz",
  });

  if (!sent.ok) {
    console.error("[enquiry] not sent:", sent.error);
    return reply(json, 502, "Sorry, your enquiry couldn't be sent just now.");
  }
  return reply(json, 200);
}

// Cloudflare Turnstile, only used when its keys are set. If Cloudflare can't be
// reached the enquiry goes through: the other checks still apply, and a real
// customer is never turned away because of an outage.
async function turnstileOk(response: string, ip: string): Promise<boolean> {
  if (!response) return false;
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY ?? "", response, remoteip: ip }),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json()) as { success?: boolean };
    return body.success === true;
  } catch (err) {
    console.error("[enquiry] Turnstile unreachable, letting the enquiry through:", err);
    return true;
  }
}
