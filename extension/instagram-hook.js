// Runs in instagram.com's own page (world MAIN). Instagram loads hashtag results through its GraphQL calls;
// this copies those answers when they contain posts and hands them to instagram.js. It sends nothing anywhere itself.
(() => {
  const want = (url) => /\/graphql/.test(url);
  const pass = (text) => { if (text.includes('"taken_at"')) window.postMessage({ source: "openiq-ig", text }, location.origin); };
  const realFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await realFetch.apply(this, args);
    try { const u = String((args[0] && args[0].url) || args[0]); if (want(u)) res.clone().text().then(pass, () => {}); } catch {}
    return res;
  };
  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) { this.__oqUrl = String(url); return open.call(this, method, url, ...rest); };
  XMLHttpRequest.prototype.send = function (...rest) {
    if (want(this.__oqUrl || "")) this.addEventListener("load", () => {
      try { if (this.responseType === "" || this.responseType === "text") pass(this.responseText); } catch {}
    });
    return send.apply(this, rest);
  };
})();
