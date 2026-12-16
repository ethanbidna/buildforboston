export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.buildforboston.com") {
      url.hostname = "buildforboston.com";
      return Response.redirect(url, 301);
    }
    return env.ASSETS.fetch(request);
  },
};
