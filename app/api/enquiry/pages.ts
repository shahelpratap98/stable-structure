// Plain HTML pages for visitors whose browser has JavaScript turned off. With
// JavaScript, the contact page sends the form itself and shows the result in
// place; without it, the browser lands on whatever /api/enquiry returns.

const PHONE = "021 148 8984";
const EMAIL = "gajan@stablestructure.co.nz";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en-NZ"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} | Stable Structure Limited</title>
<style>
body{margin:0;background:#FBFAF7;color:#0E1C2B;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:560px;margin:0 auto;padding:40px 20px}
.brand{font-weight:700;color:#0C1E33;text-decoration:none;font-size:18px}
h1{font-size:26px;line-height:1.2;margin:28px 0 10px;color:#0C1E33}
p{margin:0 0 14px}
dl{background:#fff;border:1px solid #E7E4DC;border-radius:12px;padding:14px 18px;margin:18px 0;display:grid;grid-template-columns:auto 1fr;gap:6px 16px}
dt{color:#556577}dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
button,.btn{display:inline-block;background:#1DA9E3;color:#0C1E33;font:600 16px system-ui,sans-serif;border:0;border-radius:10px;padding:14px 22px;text-decoration:none;cursor:pointer;min-height:44px}
.muted{color:#556577;font-size:14px}
a{color:#1576A8}
</style></head>
<body><main><a class="brand" href="/">Stable Structure Limited</a>
${body}
</main></body></html>`;
}

export type ConfirmFields = { name: string; phone: string; email: string; role: string; service: string; message: string };

// The extra step for a no-JavaScript visitor: the page they get carries the
// signed form token the contact page would otherwise have fetched for them.
export function confirmPage(f: ConfirmFields, token: string, note?: string): string {
  const rows: [string, string][] = [
    ["Name", f.name],
    ["Phone", f.phone],
    ["Email", f.email],
    ["I am a", f.role || "Not specified"],
    ["Service", f.service || "Not specified"],
    ["Project details", f.message || "(none given)"],
  ];
  const hidden = (Object.keys(f) as (keyof ConfirmFields)[])
    .map((k) => `<input type="hidden" name="${k}" value="${esc(f[k])}">`)
    .join("");
  return page(
    "Check your enquiry",
    `<h1>Check your enquiry</h1>
<p>${note ? esc(note) : "One last step: check your details, then press Send enquiry."}</p>
<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
<form action="/api/enquiry" method="post">${hidden}<input type="hidden" name="ft" value="${esc(token)}"><button type="submit">Send enquiry</button></form>
<p class="muted" style="margin-top:18px">Need to change something? Use your browser's Back button. Or call ${PHONE} or email <a href="mailto:${EMAIL}">${EMAIL}</a>.</p>`,
  );
}

export function resultPage(ok: boolean, message?: string): string {
  return ok
    ? page(
        "Enquiry sent",
        `<h1>Thanks, your enquiry has been sent</h1>
<p>We usually reply within one business day. Want to talk sooner? Call ${PHONE}.</p>
<p><a class="btn" href="/">Back to the website</a></p>`,
      )
    : page(
        "Enquiry not sent",
        `<h1>Sorry, your enquiry wasn't sent</h1>
<p>${esc(message || "Something went wrong.")}</p>
<p>Use your browser's Back button to try again, or call ${PHONE} or email <a href="mailto:${EMAIL}">${EMAIL}</a>.</p>`,
      );
}
