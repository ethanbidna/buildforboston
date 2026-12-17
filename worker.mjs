function signupResponse(message, status = 200) {
  return new Response(message, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function subscribe(request, env, url) {
  if (request.method !== "POST") {
    return new Response("Method not allowed.", { status: 405, headers: { Allow: "POST" } });
  }
  if (request.headers.get("Origin") !== url.origin) {
    return signupResponse("Please sign up from the Build for Boston homepage.", 403);
  }

  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await env.SIGNUP_LIMIT.limit({ key: ip })).success) {
    return signupResponse("Too many attempts. Please try again in a minute.", 429);
  }

  if (!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")) {
    return signupResponse("Please enter a valid email address.", 400);
  }
  const fields = new URLSearchParams(await request.text());
  const email = fields.get("email")?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return signupResponse("Please enter a valid email address.", 400);
  }

  if (!env.PLUNK_PUBLIC_KEY) {
    return signupResponse("Signup is temporarily unavailable. Please try again later.", 503);
  }

  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email));
  const key = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  try {
    const response = await fetch("https://next-api.useplunk.com/v1/track", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.PLUNK_PUBLIC_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `build-night-updates-${key}`,
      },
      // Leave subscription state unset so existing opt-outs are respected.
      body: JSON.stringify({ email, event: "build-night-signup" }),
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok || response.status === 409) {
      return signupResponse("Thanks for signing up. If you previously unsubscribed, you can rejoin from a past email.");
    }
    if (response.status === 422) {
      return signupResponse("Please enter a valid email address.", 400);
    }
  } catch {
    // Give visitors the same retry message for network failures and timeouts.
  }
  return signupResponse("Could not sign up. Please try again later.", 502);
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.buildforboston.com") {
      url.hostname = "buildforboston.com";
      return Response.redirect(url, request.method === "POST" ? 308 : 301);
    }
    if (url.pathname === "/subscribe") {
      return subscribe(request, env, url);
    }
    return env.ASSETS.fetch(request);
  },
};
