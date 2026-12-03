import { describe, expect, it } from "vitest";
import { checkToken, enquirySecret, makeToken, scoreEnquiry, SPAM_DROP, SPAM_FLAG, TOKEN_MAX_AGE_MS, type EnquiryText } from "../enquiry-guard";

const SECRET = "test-secret";
const base: EnquiryText = { name: "Jane Smith", phone: "021 000 0000", email: "jane@example.co.nz", role: "Homeowner", service: "Decks", message: "" };

describe("form token", () => {
  it("accepts a token used after a few seconds", () => {
    const t = makeToken(SECRET, 1_000_000);
    expect(checkToken(SECRET, t, 1_000_000 + 30_000)).toEqual({ ok: true, ageMs: 30_000 });
  });

  it("rejects a missing, forged or wrongly signed token", () => {
    expect(checkToken(SECRET, "")).toEqual({ ok: false, reason: "missing" });
    expect(checkToken(SECRET, "abc")).toEqual({ ok: false, reason: "invalid" });
    expect(checkToken(SECRET, "zz.notasignature")).toEqual({ ok: false, reason: "invalid" });
    const t = makeToken("another-secret", 1_000_000);
    expect(checkToken(SECRET, t, 1_000_000 + 30_000)).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects a token whose time was changed", () => {
    const [, mac] = makeToken(SECRET, 1_000_000).split(".");
    const moved = `${(1_000_000 - 60_000).toString(36)}.${mac}`;
    expect(checkToken(SECRET, moved, 1_000_000 + 30_000)).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects a form sent faster than a person could fill it in", () => {
    const t = makeToken(SECRET, 1_000_000);
    expect(checkToken(SECRET, t, 1_000_000 + 800)).toEqual({ ok: false, reason: "too-fast" });
  });

  it("rejects a token from a page left open for over a day", () => {
    const t = makeToken(SECRET, 1_000_000);
    expect(checkToken(SECRET, t, 1_000_000 + TOKEN_MAX_AGE_MS + 1)).toEqual({ ok: false, reason: "expired" });
  });

  it("derives the key from a server secret, and changes with it", () => {
    const a = enquirySecret({ SUPABASE_SERVICE_ROLE_KEY: "one" });
    expect(a).not.toBe("one");
    expect(a).toBe(enquirySecret({ SUPABASE_SERVICE_ROLE_KEY: "one" }));
    expect(a).not.toBe(enquirySecret({ SUPABASE_SERVICE_ROLE_KEY: "two" }));
    expect(enquirySecret({ ENQUIRY_SECRET: "x", SUPABASE_SERVICE_ROLE_KEY: "one" })).not.toBe(a);
  });
});

describe("spam score", () => {
  const real: Partial<EnquiryText>[] = [
    { message: "Hi, we want to add a 3 x 4 m deck off the lounge, about 1.8 m off the ground at the back. Need drawings and a PS1 for consent. Flat Bush, hoping to start in February." },
    { message: "I'm a builder working on an extension in Howick. The architect's plans are done, just need the beam and footing design. Can I email the PDFs?", role: "Builder", service: "Structural design" },
    { message: "Saw your website, do you do retaining walls? About 1.2 m high with the driveway above it.", phone: "+64 9 123 4567" },
    { message: "Need an engineer to check a crack in our garage slab. Photos are on dropbox.com if that helps.", role: "" },
    { message: "", service: "" },
  ];

  it.each(real)("lets real enquiries through unmarked: %o", (r) => {
    const { score, reasons } = scoreEnquiry({ ...base, ...r });
    expect(score, reasons.join(", ")).toBeLessThan(SPAM_FLAG);
  });

  it("drops a typical SEO pitch", () => {
    const { score } = scoreEnquiry({
      ...base,
      name: "Mark",
      service: "",
      message: "Hi, I noticed your website is not on the first page of Google. We offer affordable SEO services and link building. Reply YES for a free audit.",
    });
    expect(score).toBeGreaterThanOrEqual(SPAM_DROP);
  });

  it("drops link spam", () => {
    const { score } = scoreEnquiry({ ...base, message: "Best deals http://cheap-example.xyz and www.example-shop.top crypto bonus" });
    expect(score).toBeGreaterThanOrEqual(SPAM_DROP);
  });

  it("drops bot-filled fields", () => {
    const { score } = scoreEnquiry({ ...base, name: "visit example.com", phone: "abcdefg", role: "Robot" });
    expect(score).toBeGreaterThanOrEqual(SPAM_DROP);
  });

  it("marks, but still sends, a borderline web design pitch", () => {
    const { score } = scoreEnquiry({ ...base, message: "Dear Sir/Madam, we offer website redesign for engineering firms." });
    expect(score).toBeGreaterThanOrEqual(SPAM_FLAG);
    expect(score).toBeLessThan(SPAM_DROP);
  });

  it("ignores links to our own website", () => {
    const { score } = scoreEnquiry({ ...base, message: "Following up on the deck guide at www.stablestructure.co.nz/guides/deck-consent-nz.html" });
    expect(score).toBeLessThan(SPAM_FLAG);
  });
});
