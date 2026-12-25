import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const MAX_REDIRECTS = 4;
const MAX_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

export class ImageProxyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ImageProxyError";
  }
}

const blocked = new net.BlockList();
for (const [range, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(range, prefix, "ipv4");
}
for (const [range, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) {
  blocked.addSubnet(range, prefix, "ipv6");
}

/** True for every address that is not on the public internet. */
export function isBlockedAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 0) return true;
  // BlockList matches IPv4-mapped IPv6 (::ffff:10.0.0.1) against the IPv4 rules.
  return blocked.check(ip, family === 6 ? "ipv6" : "ipv4");
}

interface Options {
  allowAddress?: (ip: string) => boolean;
  allowPort?: (port: string) => boolean;
  maxBytes?: number;
}

export interface RemoteImage {
  body: Buffer;
  contentType: string;
}

/**
 * Fetches an image a mail refers to. The address is checked when the socket
 * connects, on every redirect, so a public name that points inside our network
 * (or changes between check and use) is refused.
 */
export async function fetchRemoteImage(target: string, options: Options = {}): Promise<RemoteImage> {
  const allowAddress = options.allowAddress ?? ((ip: string) => !isBlockedAddress(ip));
  const allowPort = options.allowPort ?? ((port: string) => ["", "80", "443"].includes(port));
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const deadline = AbortSignal.timeout(TIMEOUT_MS);

  let next = target;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!URL.canParse(next)) throw new ImageProxyError(400, "Invalid URL");
    const url = new URL(next);
    if (!["http:", "https:"].includes(url.protocol)) throw new ImageProxyError(400, "Invalid protocol");
    if (!allowPort(url.port)) throw new ImageProxyError(400, "Port not allowed");
    // A literal address never reaches the lookup below.
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(literal) && !allowAddress(literal)) throw new ImageProxyError(403, "Forbidden target address");

    const result = await request(url, { allowAddress, maxBytes, signal: deadline });
    if ("location" in result) {
      if (!URL.canParse(result.location, url)) throw new ImageProxyError(502, "Invalid redirect");
      next = new URL(result.location, url).toString();
      continue;
    }
    return result;
  }
  throw new ImageProxyError(502, "Too many redirects");
}

function request(
  url: URL,
  { allowAddress, maxBytes, signal }: { allowAddress: (ip: string) => boolean; maxBytes: number; signal: AbortSignal },
): Promise<RemoteImage | { location: string }> {
  const { promise, resolve, reject } = Promise.withResolvers<RemoteImage | { location: string }>();
  const lookup: net.LookupFunction = (hostname, opts, callback) => {
    dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 0);
      const allowed = addresses.filter((a) => allowAddress(a.address));
      const first = allowed[0];
      if (!first) return callback(new ImageProxyError(403, "Forbidden target address"), "", 0);
      if (opts.all) return callback(null, allowed);
      callback(null, first.address, first.family);
    });
  };
  const req = (url.protocol === "https:" ? https : http).get(
    url,
    { lookup, signal, headers: { "User-Agent": "OmniMail-ImageProxy/1.0", Accept: "image/*" } },
    (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return resolve({ location: res.headers.location });
      }
      if (status !== 200) {
        res.resume();
        return reject(new ImageProxyError(502, "Failed to fetch image"));
      }
      const contentType = (res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (!/^image\/[a-z0-9.+-]+$/.test(contentType)) {
        res.destroy();
        return reject(new ImageProxyError(415, "Not an image"));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(new ImageProxyError(413, "Image too large"));
          return void res.destroy();
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({ body: Buffer.concat(chunks), contentType }));
      res.on("error", () => reject(new ImageProxyError(502, "Failed to fetch image")));
    },
  );
  req.on("error", (err) =>
    reject(err instanceof ImageProxyError ? err : new ImageProxyError(502, "Failed to fetch image")),
  );
  return promise;
}
