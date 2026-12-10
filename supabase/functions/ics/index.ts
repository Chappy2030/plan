// Fetches an iCal (.ics) feed for plan.chappy.fish, which browsers can't fetch directly (no CORS).
// POST the calendar link as the plain-text body. Only the planner's own origin may call it.
// "Verify JWT" stays on: the page sends the project's publishable key. Never logs the link (they are often secret).
const ALLOW = new Set(["https://plan.chappy.fish", "http://localhost:8765"]);
const MAX = 5 * 1024 * 1024;

function blockedHost(h: string) {
  h = h.toLowerCase();
  return !h.includes(".") || h.includes(":") || /^[\d.]+$/.test(h) ||
    /(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(h);
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  if (!ALLOW.has(origin)) return new Response("Forbidden", { status: 403 });
  const h = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
    "Vary": "Origin",
  };
  const fail = (m: string, status = 400) =>
    new Response(m, { status, headers: { ...h, "content-type": "text/plain; charset=utf-8" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return fail("Use POST", 405);

  const raw = (await req.text()).trim().slice(0, 2048).replace(/^webcals?:\/\//i, "https://");
  let url: URL;
  try { url = new URL(raw); } catch { return fail("That isn't a valid link."); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || blockedHost(url.hostname)) {
    return fail("That kind of link isn't allowed.");
  }

  let res: Response | undefined;
  try {
    for (let i = 0; i < 6; i++) {
      res = await fetch(url, {
        redirect: "manual",
        headers: { "accept": "text/calendar, text/plain, */*", "user-agent": "Planner-ICS/1.0" },
        signal: AbortSignal.timeout(20000),
      });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        url = new URL(loc, url);
        if (!/^https?:$/.test(url.protocol) || blockedHost(url.hostname)) return fail("The link redirected somewhere not allowed.");
        continue;
      }
      break;
    }
  } catch {
    return fail("Couldn't reach that calendar.", 502);
  }
  if (!res) return fail("Couldn't reach that calendar.", 502);
  if (res.status >= 300 && res.status < 400) return fail("Too many redirects.", 502);
  if (!res.ok) return fail(`The calendar's server answered ${res.status}. Check the link is still shared.`, 502);

  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX) { await reader.cancel(); return fail("That calendar is too big (over 5 MB).", 413); }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  const text = new TextDecoder().decode(buf);
  if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 4000))) return fail("That link didn't return a calendar (.ics).", 422);

  return new Response(text, {
    headers: { ...h, "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=300" },
  });
});
