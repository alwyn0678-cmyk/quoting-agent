import { createServer, request, type Server } from "node:http";
import { connect } from "node:net";

/**
 * The trial's front door for the dashboard: http://127.0.0.1:<public> → next dev on 127.0.0.1:<target>.
 *
 * Why: local auth (supabase/config.toml site_url http://127.0.0.1:3000) accepts a magic-link redirect to
 * 127.0.0.1 on any port but not to localhost, while Next.js normalises 127.0.0.1 to localhost in a route
 * handler's request.url — so the dashboard's /auth/callback sets the session cookie on 127.0.0.1 and then
 * redirects to localhost, where the browser has no session. The proxy rewrites such absolute redirects back
 * to the public 127.0.0.1 address; everything else (cookies, server actions, the dev websocket) passes as is.
 */

const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)(?=[/?#]|$)/;

/** A Location pointing at either local port of the dashboard, re-pointed at the public 127.0.0.1 one. */
export function rewriteLocation(location: string, publicPort: number, targetPort: number): string {
  const m = LOOPBACK.exec(location);
  if (!m || ![publicPort, targetPort].includes(Number(m[1]))) return location;
  return `http://127.0.0.1:${publicPort}${location.slice(m[0].length)}`;
}

export function startProxy(publicPort: number, targetPort: number): Promise<Server> {
  const server = createServer((req, res) => {
    const upstream = request(
      { host: "127.0.0.1", port: targetPort, method: req.method, path: req.url, headers: req.headers },
      (up) => {
        const headers = { ...up.headers };
        if (typeof headers.location === "string") headers.location = rewriteLocation(headers.location, publicPort, targetPort);
        res.writeHead(up.statusCode ?? 502, up.statusMessage, headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("the dashboard (next dev) is not answering yet — reload in a moment");
    });
    req.pipe(upstream);
  });
  // next dev's hot-reload websocket: a raw pipe once the upgrade request is replayed upstream
  server.on("upgrade", (req, socket, head) => {
    const up = connect(targetPort, "127.0.0.1", () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(publicPort, "127.0.0.1", () => resolve(server));
  });
}
