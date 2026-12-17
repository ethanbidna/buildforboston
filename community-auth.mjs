const cookieName = "__Host-bfb_session";
const sessionSeconds = 30 * 24 * 60 * 60;
const tokenFormat = /^[a-f0-9]{64}$/;

function toHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function token() {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

async function hash(value) {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function sessionToken(request) {
  const value = request.headers.get("Cookie")?.split(";")
    .map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  return tokenFormat.test(value ?? "") ? value : null;
}

function sessionCookie(value, maxAge) {
  return `${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

export async function currentMember(request, env) {
  const value = sessionToken(request);
  if (!value) return null;
  const member = await env.COMMUNITY_DB.prepare(
    "SELECT members.* FROM sessions JOIN members ON members.id = sessions.member_id WHERE token_hash = ? AND expires_at > ?",
  ).bind(await hash(value), Date.now()).first();
  if (member) {
    member.isAdmin = (env.COMMUNITY_ADMIN_EMAILS ?? "").split(",")
      .some(email => email.trim().toLowerCase() === member.email);
  }
  return member;
}

export async function sendSignInLink(request, env, email) {
  if (!env.PLUNK_SIGN_IN_KEY) return "disabled";
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await env.SIGNUP_LIMIT.limit({ key: `sign-in-ip:${ip}` })).success) return "limited";
  if (!(await env.SIGNUP_LIMIT.limit({ key: `sign-in-email:${await hash(email)}` })).success) return "limited";

  const value = token();
  const tokenHash = await hash(value);
  const now = Date.now();
  const db = env.COMMUNITY_DB;
  await db.batch([
    db.prepare("DELETE FROM sign_in_links WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare("INSERT INTO sign_in_links VALUES (?, ?, ?)").bind(tokenHash, email, now + 15 * 60 * 1000),
  ]);

  const link = new URL("/projects/sign-in/confirm", request.url);
  link.searchParams.set("token", value);
  try {
    const response = await fetch("https://next-api.useplunk.com/v1/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.PLUNK_SIGN_IN_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: email,
        from: { email: "hello@updates.buildforboston.com", name: "Build for Boston" },
        reply: "admin@buildforboston.com",
        subject: "Your Build for Boston Sign-In Link",
        body: `<p><a href="${link.href}">Sign In to Build for Boston</a></p><p>This link expires in 15 minutes. If you didn’t request it, you can ignore this email.</p>`,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) return "sent";
  } catch {
    // A failed or timed-out request is safe to retry with a fresh link.
  }
  await db.prepare("DELETE FROM sign_in_links WHERE token_hash = ?").bind(tokenHash).run();
  return "failed";
}

export function validSignInToken(value) {
  return typeof value === "string" && tokenFormat.test(value);
}

export async function finishSignIn(env, value) {
  if (!validSignInToken(value)) return null;
  const db = env.COMMUNITY_DB;
  const now = Date.now();
  const link = await db.prepare("DELETE FROM sign_in_links WHERE token_hash = ? AND expires_at > ? RETURNING email")
    .bind(await hash(value), now).first();
  if (!link) return null;

  const session = token();
  await db.batch([
    db.prepare("INSERT INTO members (id, email) VALUES (?, ?) ON CONFLICT(email) DO NOTHING")
      .bind(crypto.randomUUID(), link.email),
    db.prepare("INSERT INTO sessions SELECT ?, id, ? FROM members WHERE email = ?")
      .bind(await hash(session), now + sessionSeconds * 1000, link.email),
  ]);
  const member = await db.prepare("SELECT name FROM members WHERE email = ?").bind(link.email).first();
  return { cookie: sessionCookie(session, sessionSeconds), hasProfile: Boolean(member?.name) };
}

export async function signOut(request, env) {
  const value = sessionToken(request);
  if (value) {
    await env.COMMUNITY_DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await hash(value)).run();
  }
  return sessionCookie("", 0);
}
