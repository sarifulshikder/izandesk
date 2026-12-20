#!/usr/bin/env node
/**
 * izandesk hotspot SNI relay.
 *
 * Unauthenticated hotspot clients may only reach the payment gateway through
 * izandesk: the router DNATs unauth tcp/443 to this relay (via the WireGuard
 * hub). The relay reads the TLS ClientHello's SNI and splices through ONLY
 * allow-listed domains (bKash checkout/validation + the portal callback);
 * everything else is reset. TLS stays end-to-end (client <-> gateway), so
 * certificates remain valid — the relay only routes.
 *
 * Why SNI and not IP allow-lists: CloudFront returns different edge IPs per
 * resolver path (the phone's DNS and the izandesk server resolve
 * payment.bkash.com to completely different ranges), so an IP list can never
 * match what the client actually dials. SNI is the domain itself.
 *
 * Env: HS_RELAY_PORT (8443), HS_RELAY_TARGET_PORT (443),
 *      HS_RELAY_ALLOW (comma-separated suffixes, leading dot = subdomains)
 */
'use strict';
const net = require('net');
const dns = require('dns').promises;

const PORT = Number(process.env.HS_RELAY_PORT || 8443);
const TARGET_PORT = Number(process.env.HS_RELAY_TARGET_PORT || 443);
const ALLOW = String(process.env.HS_RELAY_ALLOW ||
  '.bkash.com,.bkash.net,.bka.sh,.bka.net,izandesk.duckdns.org,wifi.izan.zone,izan.zone')
  .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const MAX_SNI_WAIT_MS = 5000;
const MAX_HEAD_BYTES = 8192;
const IDLE_MS = 300000;

function allowed(host) {
  if (!host) return false;
  const h = String(host).toLowerCase();
  return ALLOW.some((a) => h === a.replace(/^\./, '') || h.endsWith(a));
}

/**
 * Parse the SNI from a (possibly partial) TLS ClientHello buffer.
 * Returns { sni } | { needMore } | { error }.
 */
function parseSNI(buf) {
  if (buf.length < 5) return { needMore: true };
  if (buf[0] !== 0x16) return { error: 'not-tls' };               // TLS handshake record
  const recLen = buf.readUInt16BE(3);
  if (buf.length < 5 + recLen) return { needMore: true };
  if (buf[5] !== 0x01) return { error: 'not-clienthello' };       // handshake type
  const hsLen = (buf[6] << 16) | (buf[7] << 8) | buf[8];
  if (buf.length < 9 + hsLen) return { needMore: true };
  let o = 9;
  o += 2 + 32;                                                     // version + random
  if (o + 1 > buf.length) return { needMore: true };
  const sidLen = buf[o]; o += 1 + sidLen;                          // session id
  if (o + 2 > buf.length) return { needMore: true };
  const csLen = buf.readUInt16BE(o); o += 2 + csLen;               // cipher suites
  if (o + 1 > buf.length) return { needMore: true };
  const compLen = buf[o]; o += 1 + compLen;                        // compression
  if (o + 2 > buf.length) return { needMore: true };
  const extListLen = buf.readUInt16BE(o);
  const extEnd = Math.min(o + 2 + extListLen, buf.length);
  o += 2;
  while (o + 4 <= extEnd) {
    const type = buf.readUInt16BE(o);
    const len = buf.readUInt16BE(o + 2);
    o += 4;
    if (o + len > buf.length) return { needMore: true };
    if (type === 0x0000) {                                         // server_name
      let q = o + 2;                                               // skip list length
      const listEnd = Math.min(o + 2 + buf.readUInt16BE(o), buf.length);
      while (q + 3 <= listEnd) {
        const nt = buf[q];
        const nl = buf.readUInt16BE(q + 1);
        if (nt === 0x00) {
          if (q + 3 + nl > buf.length) return { needMore: true };
          return { sni: buf.toString('ascii', q + 3, q + 3 + nl) };
        }
        q += 3 + nl;
      }
      return { sni: null };                                        // ext present, no host_name
    }
    o += len;
  }
  return { sni: null };                                            // no SNI extension
}

let active = 0;
const server = net.createServer((sock) => {
  active++;
  let closed = false;
  let head = Buffer.alloc(0);
  let settled = false;
  const timer = setTimeout(() => finish(false, null), MAX_SNI_WAIT_MS);

  function finish(allow, sni) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    sock.removeListener('data', ondata);
    if (!allow) {
      if (typeof sock.resetAndDestroy === 'function') sock.resetAndDestroy();
      else sock.destroy();
      return;
    }
    dns.lookup(sni, { family: 4 }).then(({ address }) => {
      const up = net.connect(TARGET_PORT, address, () => {
        console.log(`[hsrelay] ALLOW sni=${sni} -> ${address}:${TARGET_PORT} from=${sock.remoteAddress}`);
        sock.setTimeout(IDLE_MS);
        up.setTimeout(IDLE_MS);
        up.write(head);            // forward the buffered ClientHello first!
        let upBytes = 0, clientBytes = 0, logged = false;
        const done = () => { if (!logged) { logged = true; console.log(`[hsrelay] CLOSE sni=${sni} up=${upBytes}B client=${clientBytes}B`); } };
        // Explicit backpressure-aware forwarding. stream.pipe() combined with
        // extra 'data' listeners hits a flowing-mode/pause race that DROPS
        // chunks (observed: ~60% of a TLS certificate flight lost — the client
        // handshake stalls on the partial flight). One consumer per direction,
        // pause on backpressure, resume on drain.
        const forward = (src, dst, count) => {
          let ended = false;
          src.on('data', (c) => { count(c.length); if (!dst.write(c)) src.pause(); });
          dst.on('drain', () => { if (!ended) src.resume(); });
          src.on('end', () => { ended = true; try { dst.end(); } catch { } });
          src.on('error', () => { try { dst.destroy(); } catch { } });
          src.on('close', () => { if (!ended) { try { dst.destroy(); } catch { } } done(); });
        };
        forward(up, sock, (n) => { upBytes += n; });
        forward(sock, up, (n) => { clientBytes += n; });
        sock.on('error', () => { try { up.destroy(); } catch { } });
        sock.setTimeout(IDLE_MS);
        up.setTimeout(IDLE_MS);
        sock.on('timeout', () => sock.destroy());
        up.on('timeout', () => up.destroy());
      });
      up.on('error', (e) => { console.log(`[hsrelay] connect error ${sni}: ${e.code || e.message}`); sock.destroy(); });
    }).catch((e) => {
      console.log(`[hsrelay] DNS fail ${sni}: ${e.code || e.message}`);
      sock.destroy();
    });
  }

  function ondata(chunk) {
    if (settled) return;
    head = Buffer.concat([head, chunk]);
    if (head.length > MAX_HEAD_BYTES) { finish(false, null); return; }
    let parsed;
    try { parsed = parseSNI(head); } catch { parsed = { error: 'parse' }; }
    if (parsed.needMore) return;
    if (parsed.error || !parsed.sni || !allowed(parsed.sni)) {
      console.log(`[hsrelay] DENY sni=${parsed.sni || parsed.error || 'none'} from=${sock.remoteAddress}`);
      finish(false, null);
      return;
    }
    finish(true, parsed.sni);
  }

  sock.on('data', ondata);
  const onClose = () => { if (!closed) { closed = true; settled = true; clearTimeout(timer); active--; } };
  sock.on('close', onClose);
  sock.on('error', onClose);
});

server.on('error', (e) => { console.error('[hsrelay] server error', e.message); process.exit(1); });
server.listen(PORT, () => {
  console.log(`[hsrelay] SNI relay listening on :${PORT} -> :${TARGET_PORT}`);
  console.log(`[hsrelay] allow: ${ALLOW.join(' ')}`);
});
