import { createHmac, timingSafeEqual } from "node:crypto";

// Spam checks for the website enquiry form (app/api/enquiry). Pure functions,
// so they can be tested without a server.
//
// 1. Form token. The contact page fetches a signed, timestamped token when it
//    loads (app/api/enquiry/token) and sends it with the enquiry. Bots that
//    post straight to /api/enquiry never load the page, so they have no token;
//    bots that submit within a few seconds of loading it are too fast to be a
//    person filling in five fields.
// 2. Content score. Common signs of sales pitches and bot text. A high score is
//    dropped; a middling one still reaches the office, marked as possible spam,
//    so a real enquiry is never lost on a guess.

// The signing key, derived from a server secret the deployment already has, so
// there is nothing new to configure. ENQUIRY_SECRET overrides it if ever needed.
export function enquirySecret(env: Record<string, string | undefined> = process.env): string {
  const base = env.ENQUIRY_SECRET || env.SUPABASE_SERVICE_ROLE_KEY || env.CRON_SECRET;
  if (base) return createHmac("sha256", base).update("stable-structure enquiry form").digest("hex");
  if (env.NODE_ENV === "production") console.error("[enquiry] no server secret set: form tokens are not secure");
  return "local-development-only";
}

export const TOKEN_MIN_AGE_MS = 3_000;
export const TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const sign = (secret: string, ts: string) => createHmac("sha256", secret).update(`enquiry:${ts}`).digest("base64url").slice(0, 32);

export function makeToken(secret: string, now = Date.now()): string {
  const ts = now.toString(36);
  return `${ts}.${sign(secret, ts)}`;
}

export type TokenCheck = { ok: true; ageMs: number } | { ok: false; reason: "missing" | "invalid" | "too-fast" | "expired" };

export function checkToken(secret: string, token: string, now = Date.now()): TokenCheck {
  if (!token) return { ok: false, reason: "missing" };
  const [ts, mac] = token.split(".");
  if (!ts || !mac || !/^[0-9a-z]{1,12}$/.test(ts)) return { ok: false, reason: "invalid" };
  const want = Buffer.from(sign(secret, ts));
  const got = Buffer.from(mac);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, reason: "invalid" };
  const ageMs = now - parseInt(ts, 36);
  if (ageMs < TOKEN_MIN_AGE_MS) return { ok: false, reason: "too-fast" };
  if (ageMs > TOKEN_MAX_AGE_MS) return { ok: false, reason: "expired" };
  return { ok: true, ageMs };
}

// The "I am a…" options on the form. Anything else was not chosen by a person.
export const ROLES = ["Homeowner", "Builder", "Architect or designer", "Developer", "Other"];

export const SPAM_DROP = 8; // dropped, never emailed
export const SPAM_FLAG = 4; // emailed with "[Possible spam]" in the subject

export type EnquiryText = { name: string; phone: string; email: string; role: string; service: string; message: string };

// [pattern, points, label]
const PHRASES: [RegExp, number, string][] = [
  [/\bseo\b/i, 2, "SEO"],
  [/\bback ?links?\b|\blink[- ]building\b/i, 2, "backlinks"],
  [/\bguest[- ]post/i, 2, "guest post"],
  [/\b(first|1st|top) page (of|on) google\b|\brank(ing)? (higher )?(on|in) google\b|\bgoogle (ranking|search results)\b/i, 2, "Google ranking"],
  [/\b(website|web|organic) traffic\b|\bincrease (your )?(traffic|sales|leads|revenue)\b/i, 2, "traffic"],
  [/\bdigital marketing\b|\bmarketing (agency|services)\b|\blead generation\b|\bsocial media (marketing|management)\b/i, 2, "marketing"],
  [/\bweb ?(site )?design(ing)? (services|company|agency)\b|\b(mobile )?app development\b|\bwebsite (redesign|revamp)\b/i, 2, "web design pitch"],
  [/\boutsourc|\bvirtual assistant\b|\bwhite[- ]?label\b|\boffshore team\b/i, 2, "outsourcing"],
  [/\b(business|working capital|merchant) (loans?|funding|cash advance)\b|\bloan offer\b/i, 2, "finance offer"],
  [/\bcrypto|\bbitcoin\b|\bforex\b|\bcasino\b|\bviagra\b|\bcialis\b|\bporn|\bescort/i, 4, "crypto/adult"],
  [/\bunsubscribe\b|\bopt[- ]out\b|\breply (with )?["“']?(yes|stop|interested)\b/i, 2, "bulk mail wording"],
  [/\bdear (sir|madam|sir\/madam|business owner|website owner)\b/i, 1, "dear sir/madam"],
  [/\b(i|we) (came across|noticed|found|checked|visited) your (website|site)\b/i, 1, "noticed your website"],
  [/\bwe (offer|provide|specialise|specialize)\b|\bour (services|agency|team of experts)\b/i, 1, "selling services"],
];

const LINK = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|org|ru|cn|info|xyz|top|io|biz|online|site|shop|store|click|live|pro)\b/gi;
const NON_LATIN = /[Ѐ-ӿ؀-ۿ฀-๿぀-ヿ一-鿿가-힯]/;

function links(text: string): number {
  return (text.replace(/(https?:\/\/)?(www\.)?stablestructure\.co\.nz\S*/gi, "").match(LINK) ?? []).length;
}

export function scoreEnquiry(f: EnquiryText): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, why: string) => {
    score += points;
    reasons.push(why);
  };

  const inMessage = links(f.message);
  if (inMessage >= 2) add(4, `${inMessage} links in message`);
  else if (inMessage === 1) add(2, "link in message");
  if (links(f.name) || /@/.test(f.name)) add(6, "link or email in name");
  if (links(f.phone) || links(f.service)) add(6, "link in phone or service");

  if (NON_LATIN.test(f.message)) add(3, "non-Latin text in message");
  if (NON_LATIN.test(f.name)) add(2, "non-Latin text in name");

  const digits = f.phone.replace(/\D/g, "");
  if (/[a-z]/i.test(f.phone)) add(3, "letters in phone");
  else if (digits.length < 7 || digits.length > 15) add(3, "phone number too short or long");
  else if (/^(\d)\1+$/.test(digits)) add(3, "phone is one repeated digit");
  if ((f.name.match(/\d/g) ?? []).length > 2) add(2, "digits in name");

  if (f.role && !ROLES.includes(f.role)) add(3, "role not on the form");

  let phrasePoints = 0;
  const text = `${f.message} ${f.service}`;
  for (const [re, points, label] of PHRASES) {
    if (re.test(text) && phrasePoints < 8) {
      phrasePoints += points;
      add(points, label);
    }
  }

  return { score, reasons };
}
