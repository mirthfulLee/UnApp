import {
  createReadStream,
  existsSync,
  statSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { privateBridge } from "./preview.ts";
import { closeHosts } from "./host.ts";

const DEFAULT_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; connect-src 'self' http: https:; img-src 'self' data: blob: https://tile.openstreetmap.de; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

type MiddlewareFn = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (err?: unknown) => void,
) => void;

type MiddlewareChain = ((req: IncomingMessage, res: ServerResponse) => void) & {
  use: (fn: MiddlewareFn) => void;
};

function createStaticHandler(staticDir: string): MiddlewareFn {
  const absStaticDir = resolve(staticDir);
  const indexHtmlPath = join(absStaticDir, "index.html");

  const applyDefaultHeaders = (res: ServerResponse) => {
    for (const [k, v] of Object.entries(DEFAULT_HEADERS)) {
      if (!res.hasHeader(k)) res.setHeader(k, v);
    }
  };

  const serveFile = (
    req: IncomingMessage,
    res: ServerResponse,
    filePath: string,
    isImmutableAsset: boolean,
  ) => {
    const ext = extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    applyDefaultHeaders(res);
    res.setHeader("Content-Type", contentType);
    res.setHeader(
      "Cache-Control",
      isImmutableAsset ? "public, max-age=31536000, immutable" : "no-cache",
    );
    const st = statSync(filePath);
    res.setHeader("Content-Length", String(st.size));
    res.statusCode = 200;
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    });
    stream.pipe(res);
  };

  return (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }
    const rawUrl = req.url || "/";
    const rawPathname = rawUrl.split("?")[0] || "/";
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    if (decodedPath.includes("\0")) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    const relPath = decodedPath.replace(/^\/+/, "");
    const candidate = resolve(absStaticDir, normalize(relPath || "index.html"));
    const isInside =
      candidate === absStaticDir ||
      candidate.startsWith(absStaticDir + (absStaticDir.endsWith("/") || absStaticDir.endsWith("\\") ? "" : process.platform === "win32" ? "\\" : "/"));

    if (!isInside) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        const isImmutableAsset = relPath.startsWith("assets/");
        serveFile(req, res, candidate, isImmutableAsset);
        return;
      }
    } catch {
      /* fall through to SPA check */
    }

    // Never SPA-fallback for missing API routes or explicit static assets
    if (
      rawPathname.startsWith("/api/") ||
      rawPathname.startsWith("/assets/") ||
      extname(rawPathname) !== ""
    ) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    if (existsSync(indexHtmlPath)) {
      serveFile(req, res, indexHtmlPath, false);
      return;
    }

    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("UnApp frontend bundle missing.");
  };
}

function createMiddlewareChain(fallback: MiddlewareFn): MiddlewareChain {
  const stack: MiddlewareFn[] = [];
  const dispatch = (req: IncomingMessage, res: ServerResponse) => {
    let idx = 0;
    const next = (err?: unknown) => {
      if (err) {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "internal_error" }));
        } else if (!res.writableEnded) {
          res.end();
        }
        return;
      }
      if (res.writableEnded || res.destroyed) return;
      const layer = stack[idx++];
      if (layer) {
        try {
          layer(req, res, next);
        } catch (layerErr) {
          next(layerErr);
        }
      } else {
        fallback(req, res, () => {});
      }
    };
    next();
  };
  dispatch.use = (fn: MiddlewareFn) => {
    stack.push(fn);
  };
  return dispatch;
}

export type DesktopServerOptions = {
  host?: string;
  port?: number;
  staticDir?: string;
  bundleDir?: string;
};

export type DesktopServerHandle = {
  server: Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
};

export async function startDesktopServer(
  options: DesktopServerOptions = {},
): Promise<DesktopServerHandle> {
  const selfDir = dirname(fileURLToPath(import.meta.url));
  const bundleDir =
    options.bundleDir ??
    process.env.UNAPP_BUNDLE_DIR?.trim() ??
    selfDir;
  if (!process.env.UNAPP_BUNDLE_DIR) {
    process.env.UNAPP_BUNDLE_DIR = bundleDir;
  }

  const candidateDist = join(bundleDir, "dist");
  const staticDir = resolve(
    options.staticDir ??
      process.env.UNAPP_STATIC_DIR?.trim() ??
      (existsSync(candidateDist) ? candidateDist : resolve("dist")),
  );

  const host = options.host ?? (process.env.UNAPP_BIND_HOST?.trim() || "127.0.0.1");
  const rawPort = options.port ?? Number(process.env.UNAPP_PORT || 4217);
  const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 4217;

  const staticHandler = createStaticHandler(staticDir);
  const middlewares = createMiddlewareChain(staticHandler);

  const sockets = new Set<Socket>();
  const httpServer = createServer((req, res) => {
    middlewares(req, res);
  });
  httpServer.on("connection", (sock: Socket) => {
    sockets.add(sock);
    sock.once("close", () => sockets.delete(sock));
  });

  // Mount the exact same UnApp bridge plugin used by Vite preview
  const configurePreview =
    typeof privateBridge.configurePreviewServer === "function"
      ? privateBridge.configurePreviewServer
      : privateBridge.configurePreviewServer?.handler;

  if (!configurePreview) {
    throw new Error("privateBridge.configurePreviewServer is unavailable");
  }

  const fakePreviewServer = {
    httpServer,
    middlewares,
    config: {
      root: dirname(staticDir),
      build: { outDir: staticDir },
      preview: {
        host,
        port,
        headers: DEFAULT_HEADERS,
      },
    },
  };

  await configurePreview.call(
    {} as never,
    fakePreviewServer as never,
  );

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error) => {
      httpServer.off("listening", onListening);
      rejectListen(err);
    };
    const onListening = () => {
      httpServer.off("error", onError);
      resolveListen();
    };
    httpServer.once("error", onError);
    httpServer.once("listening", onListening);
    httpServer.listen(port, host);
  });

  const addr = httpServer.address() as AddressInfo | null;
  const boundPort = addr?.port ?? port;
  const url = `http://${host}:${boundPort}`;

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      closeHosts();
    } catch {
      /* ignore */
    }
    for (const sock of sockets) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    sockets.clear();
    try {
      (httpServer as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
    } catch {
      /* ignore */
    }
    await new Promise<void>((done) => {
      const t = setTimeout(done, 1500);
      t.unref?.();
      try {
        httpServer.close(() => {
          clearTimeout(t);
          done();
        });
      } catch {
        clearTimeout(t);
        done();
      }
    });
  };

  return { server: httpServer, host, port: boundPort, url, close };
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  startDesktopServer()
    .then((handle) => {
      process.stdout.write(
        `[unapp:desktop-server] listening ${handle.url}\n`,
      );
      const shutdown = async () => {
        await handle.close();
        process.exit(0);
      };
      process.once("SIGINT", () => {
        void shutdown();
      });
      process.once("SIGTERM", () => {
        void shutdown();
      });
      process.once("disconnect", () => {
        void shutdown();
      });
    })
    .catch((err) => {
      process.stderr.write(
        `[unapp:desktop-server] startup failed: ${
          err instanceof Error ? err.message : String(err)
        }\n`,
      );
      process.exit(1);
    });
}
