/**
 * OLT vendor provisioning adapter layer.
 *
 * Historically ONU authorization updated our inventory DB but provisioning on
 * the OLT itself was SIMULATED. This layer introduces a vendor-driver
 * interface and concrete CLI command generation for common GPON vendors, plus
 * a transport abstraction.
 *
 * Honest status: command generation is implemented and unit-checkable, but
 * the default transport is DRY_RUN (record what would be sent, change nothing on
 * the OLT). The live transport uses the pure-JS ssh2 library (password auth
 * from the encrypted store, legacy algorithms for OLT SSH servers) with a
 * Telnet fallback for Telnet-only devices (e.g. BDCOM).
 */
import { Client } from 'ssh2';
import net = require('net');
import { decryptSecretValue } from '../security/secret-store';

export type OltVendor = 'SIMULATED' | 'HUAWEI' | 'ZTE' | 'VSOL' | 'BDCOM' | 'CDATA' | 'NOKIA' | 'GENERIC';
export type ProvisionTransport = 'DRY_RUN' | 'SSH' | 'TELNET' | 'AUTO' | 'SIMULATED';

export interface OnuAuthRequest {
  board?: string | number | null;
  port?: string | number | null;
  onuId?: string | number | null;
  serial?: string | null;
  /** ONU MAC (BDCOM bind-onu authorizes by MAC, not serial). */
  mac?: string | null;
  name?: string | null;
  lineProfile?: string | number | null;
  serviceProfile?: string | number | null;
  profile?: string | null;
  vlan?: number | null;
}

export interface OltProvisioningResult {
  ok: boolean;
  vendor: OltVendor;
  transport: ProvisionTransport;
  simulated: boolean;
  applied: boolean;
  commands: string[];
  message: string;
  error?: string;
}

export interface OltVendorDriver {
  vendor: OltVendor;
  /** Vendor CLI commands to authorize/register an ONU. */
  buildAuthorizeOnu(req: OnuAuthRequest): string[];
}

const num = (v: any, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const boardOf = (r: OnuAuthRequest) => num(r.board, 0);
const portOf = (r: OnuAuthRequest) => num(r.port, 0);
const onuOf = (r: OnuAuthRequest) => num(r.onuId, 1);

/**
 * OLT CLIs are line-oriented shells. A serial or profile containing a newline,
 * semicolon or shell metacharacter can append arbitrary vendor commands
 * (`reboot`, VLAN changes) to the batch. Validate to a strict allowlist and
 * throw instead of silently stripping (a stripped serial would target the
 * wrong ONU). Empty serial is allowed — callers use AUTO for discovery auth.
 */
export function sanitizeOltSerial(v: any): string {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (!/^[A-Za-z0-9._:@-]{4,64}$/.test(s)) throw new Error('Invalid ONU serial number');
  return s;
}
export function sanitizeOltProfile(v: any, fallback = 'default'): string {
  const s = String(v ?? '').trim();
  if (!s) return fallback;
  if (!/^[A-Za-z0-9._:/-]{1,64}$/.test(s)) throw new Error('Invalid OLT profile name');
  return s;
}
const serialOf = (r: OnuAuthRequest) => sanitizeOltSerial(r.serial);
const profileOf = (r: OnuAuthRequest) => sanitizeOltProfile(r.profile);
const lineProfileOf = (r: OnuAuthRequest) => sanitizeOltProfile(r.lineProfile, 'default');
const serviceProfileOf = (r: OnuAuthRequest) => sanitizeOltProfile(r.serviceProfile, 'default');
const nameOf = (r: OnuAuthRequest) => (String(r.name || '').replace(/[^\w.-]/g, '_').slice(0, 32) || serialOf(r) || `onu${onuOf(r)}`);

/** Format a MAC for BDCOM CLI: 4c:ae:1c:a8:c8:10 -> 4cae.1ca8.c810 */
export function formatMacDotted(mac: any): string {
  const hex = String(mac || '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (hex.length !== 12) return '';
  return `${hex.slice(0, 4)}.${hex.slice(4, 8)}.${hex.slice(8, 12)}`;
}

/** Parse discovery PON labels like 'EPON0/1', 'EPON0/1:22', '0/1/3', 'GPON0/2:5'. */
export function parsePonPort(pon: any, fallbackBoard?: any, fallbackPort?: any): { board: number; port: number } {
  const str = String(pon || '');
  const m = str.match(/(\d+)\s*\/\s*(\d+)/);
  if (m) return { board: Number(m[1]), port: Number(m[2]) };
  return { board: num(fallbackBoard, 0), port: num(fallbackPort, 0) };
}

/** Huawei MA5800/MA56xx (SmartAX) GPON. */
const huaweiDriver: OltVendorDriver = {
  vendor: 'HUAWEI',
  buildAuthorizeOnu(r) {
    const b = boardOf(r); const p = portOf(r); const o = onuOf(r);
    const serial = serialOf(r) || 'AUTO';
    const line = r.lineProfile == null || r.lineProfile === '' ? 1 : sanitizeOltProfile(r.lineProfile, '1');
    const service = r.serviceProfile == null || r.serviceProfile === '' ? 1 : sanitizeOltProfile(r.serviceProfile, '1');
    return [
      'enable',
      'config',
      `interface gpon ${b}/${p}`,
      `ont add ${p} ${o} sn-auth ${serial} omci ont-lineprofile-id ${line} ont-srvprofile-id ${service} desc ${nameOf(r)}`,
      `ont port native-vlan ${p} ${o} eth 1 vlan ${num(r.vlan, 1)}`,
      'quit',
      `service-port vlan ${num(r.vlan, 1)} gpon ${b}/${p} ont ${o} gemport 1 multi-service user-vlan ${num(r.vlan, 1)}`,
      'save',
    ];
  },
};

/** ZTE C300/C320 (ZXA10) GPON. */
const zteDriver: OltVendorDriver = {
  vendor: 'ZTE',
  buildAuthorizeOnu(r) {
    const b = boardOf(r); const p = portOf(r); const o = onuOf(r);
    const serial = serialOf(r);
    const profile = profileOf(r);
    return [
      'enable',
      'configure terminal',
      `interface gpon-olt_${b}/${p}`,
      `onu ${o} type ${profile} sn ${serial || 'AUTO'}`,
      `onu ${o} profile line ${lineProfileOf(r)}`,
      `onu ${o} profile remote ${serviceProfileOf(r)}`,
      `name ${nameOf(r)}`,
      'exit',
      `interface gpon-onu_${b}/${p}:${o}`,
      `service-port 1 vport 1 user-vlan ${num(r.vlan, 1)} vlan ${num(r.vlan, 1)}`,
      'end',
      'write',
    ];
  },
};

/** V-SOL GPON. */
const vsolDriver: OltVendorDriver = {
  vendor: 'VSOL',
  buildAuthorizeOnu(r) {
    const p = portOf(r); const o = onuOf(r); const serial = serialOf(r);
    return [
      'enable',
      'configure terminal',
      `interface gpon 0/${p}`,
      `onu add ${o} sn ${serial || 'AUTO'} type ${profileOf(r)}`,
      `onu ${o} name ${nameOf(r)}`,
      `onu ${o} service-port 1 eth 1 vlan ${num(r.vlan, 1)}`,
      'end',
      'write',
    ];
  },
};

/** C-Data GPON. */
const cdataDriver: OltVendorDriver = {
  vendor: 'CDATA',
  buildAuthorizeOnu(r) {
    const p = portOf(r); const o = onuOf(r); const serial = serialOf(r);
    return [
      'enable',
      'config',
      `interface gpon 0/${p}`,
      `onu ${o} sn ${serial || 'AUTO'} type ${profileOf(r)}`,
      `onu ${o} name ${nameOf(r)}`,
      `onu ${o} vlan ${num(r.vlan, 1)} eth 1`,
      'exit',
      'write',
    ];
  },
};

/** BDCOM P3310C EPON — verified live 2026-12-10 (Telnet CLI).
 *  In config/interface context: `epon bind-onu mac xxxx.xxxx.xxxx <llid>`.
 *  No ONU reboot command exists in this firmware's epon subtree. */
const bdcomDriver: OltVendorDriver = {
  vendor: 'BDCOM',
  buildAuthorizeOnu(r) {
    const p = portOf(r); const o = onuOf(r);
    const mac = formatMacDotted(r.mac);
    if (!mac) return [`# BDCOM authorize requires a valid ONU MAC (got '${String(r.mac || '')}')`];
    return [
      'enable',
      'terminal length 0',
      'config',
      `interface epon0/${p}`,
      `epon bind-onu mac ${mac} ${o}`,
      'exit',
      'exit',
      'write all',
    ];
  },
};

/** Nokia (Alcatel-Lucent) GPON. */
const nokiaDriver: OltVendorDriver = {
  vendor: 'NOKIA',
  buildAuthorizeOnu(r) {
    const p = portOf(r); const o = onuOf(r); const serial = serialOf(r);
    return [
      'configure',
      `equipment ont interface 1/1/${p}/${o} sernum ${serial || 'AUTO'}`,
      `equipment ont interface 1/1/${p}/${o} admin-state up`,
      `equipment ont interface 1/1/${p}/${o} name ${nameOf(r)}`,
      'exit-all',
      'admin save',
    ];
  },
};

const genericDriver: OltVendorDriver = {
  vendor: 'GENERIC',
  buildAuthorizeOnu(r) {
    return [
      `# Generic OLT authorize ONU serial=${serialOf(r) || 'AUTO'} board=${boardOf(r)} port=${portOf(r)} onu=${onuOf(r)} profile=${profileOf(r)}`,
      '# Vendor-specific CLI not mapped; review before applying.',
    ];
  },
};

const simulatedDriver: OltVendorDriver = { vendor: 'SIMULATED', buildAuthorizeOnu: () => [] };

const DRIVERS: Record<OltVendor, OltVendorDriver> = {
  SIMULATED: simulatedDriver,
  HUAWEI: huaweiDriver,
  ZTE: zteDriver,
  VSOL: vsolDriver,
  BDCOM: bdcomDriver,
  CDATA: cdataDriver,
  NOKIA: nokiaDriver,
  GENERIC: genericDriver,
};

export function normalizeVendor(v: any): OltVendor {
  const s = String(v || '').toUpperCase();
  if (s.includes('ZTE')) return 'ZTE';
  if (s.includes('VSOL')) return 'VSOL';
  if (s.includes('C-DATA') || s.includes('CDATA')) return 'CDATA';
  if (s.includes('NOKIA') || s.includes('ALCATEL')) return 'NOKIA';
  if (s.includes('BDCOM')) return 'BDCOM';
  if (s.includes('HUAWEI')) return 'HUAWEI';
  if (s === 'SIMULATED') return 'SIMULATED';
  return 'GENERIC';
}

export function getOltVendorDriver(vendor: any): OltVendorDriver {
  return DRIVERS[normalizeVendor(vendor)] || genericDriver;
}

/** Build (and never throw on) the authorize commands for a vendor. */
export function buildAuthorizeOnuCommands(vendor: any, req: OnuAuthRequest): { vendor: OltVendor; commands: string[] } {
  const driver = getOltVendorDriver(vendor);
  let commands: string[] = [];
  try { commands = driver.buildAuthorizeOnu(req) || []; } catch { commands = []; }
  return { vendor: driver.vendor, commands };
}

/**
 * Reboot commands per vendor (best-effort CLI generation, same unverified
 * status as authorize; DRY_RUN remains the default transport).
 */
export function buildRebootOnuCommands(vendor: any, req: OnuAuthRequest): { vendor: OltVendor; commands: string[] } {
  const v = normalizeVendor(vendor);
  const b = boardOf(req); const p = portOf(req); const o = onuOf(req);
  switch (v) {
    case 'HUAWEI': return { vendor: v, commands: ['enable', 'config', `interface gpon ${b}/${p}`, `ont reboot ${p} ${o}`, 'quit'] };
    case 'ZTE': return { vendor: v, commands: ['enable', 'configure terminal', `interface gpon-onu_${b}/${p}:${o}`, 'reboot', 'end', 'write'] };
    case 'VSOL': return { vendor: v, commands: ['enable', 'configure terminal', `interface gpon 0/${p}`, `onu ${o} reboot`, 'end', 'write'] };
    case 'CDATA': return { vendor: v, commands: ['enable', 'config', `interface gpon 0/${p}`, `onu ${o} reboot`, 'exit', 'write'] };
    case 'BDCOM': return { vendor: v, commands: [] }; // no reboot command in firmware; rebootOnu reports unsupported
    case 'SIMULATED': return { vendor: v, commands: [] };
    default: return { vendor: v, commands: [`# Generic OLT reboot ONU board=${b} port=${p} onu=${o}`, '# Vendor-specific CLI not mapped; review before applying.'] };
  }
}

/** Deauthorize/delete commands per vendor (best-effort; see reboot note). */
export function buildDeauthorizeOnuCommands(vendor: any, req: OnuAuthRequest): { vendor: OltVendor; commands: string[] } {
  const v = normalizeVendor(vendor);
  const b = boardOf(req); const p = portOf(req); const o = onuOf(req);
  switch (v) {
    case 'HUAWEI': return { vendor: v, commands: ['enable', 'config', `interface gpon ${b}/${p}`, `ont delete ${p} ${o}`, 'quit', 'save'] };
    case 'ZTE': return { vendor: v, commands: ['enable', 'configure terminal', `interface gpon-olt_${b}/${p}`, `no onu ${o}`, 'end', 'write'] };
    case 'VSOL': return { vendor: v, commands: ['enable', 'configure terminal', `interface gpon 0/${p}`, `no onu ${o}`, 'end', 'write'] };
    case 'CDATA': return { vendor: v, commands: ['enable', 'config', `interface gpon 0/${p}`, `no onu ${o}`, 'exit', 'write'] };
    case 'BDCOM': {
      const mac = formatMacDotted(req.mac);
      return { vendor: v, commands: mac
        ? ['enable', 'terminal length 0', 'config', `interface epon0/${p}`, `no epon bind-onu mac ${mac}`, 'exit', 'exit', 'write all']
        : [`# BDCOM deauthorize requires a valid ONU MAC (got '${String(req.mac || '')}')`] };
    }
    case 'SIMULATED': return { vendor: v, commands: [] };
    default: return { vendor: v, commands: [`# Generic OLT deauthorize ONU board=${b} port=${p} onu=${o}`, '# Vendor-specific CLI not mapped; review before applying.'] };
  }
}

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
function stripAnsi(t: string): string { return t.replace(ANSI_RE, ''); }
/** Remove telnet IAC negotiation sequences (3-byte, plus escaped 255). */
function stripTelnetIac(buf: Buffer): string {
  const out: number[] = [];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 255) {
      if (buf[i + 1] === 255) { out.push(255); i++; continue; }
      // IAC + command (+ option byte for WILL/WONT/DO/DONT 251-254)
      if (buf[i + 1] >= 251 && buf[i + 1] <= 254) i += 2; else i += 1;
      continue;
    }
    out.push(buf[i]);
  }
  return Buffer.from(out).toString('utf8');
}

export interface OltCliResult { ok: boolean; output: string; transportUsed: 'SSH' | 'TELNET' | null; error?: string }

function oltPassword(olt: any): string {
  return String(decryptSecretValue(olt?.password) || '');
}

function oltEnablePassword(olt: any): string {
  return String(decryptSecretValue(olt?.enable_password) || '');
}

function executeViaSsh(olt: any, commands: string[], timeoutMs = 45000): Promise<OltCliResult> {
  return new Promise((resolve) => {
    const host = String(olt?.host || '').trim();
    const port = num(olt?.ssh_port, 22) || 22;
    const username = String(olt?.username || 'admin').trim();
    const password = oltPassword(olt);
    const enablePw = oltEnablePassword(olt);
    type Step = { cmd: string; onlyIfPrompt?: RegExp };
    const steps: Step[] = [];
    if (enablePw) { steps.push({ cmd: 'enable' }); steps.push({ cmd: enablePw, onlyIfPrompt: /password/i }); }
    for (const c of commands) steps.push({ cmd: c });
    const conn = new Client();
    let out = '';
    let settled = false;
    const done = (res: OltCliResult) => { if (settled) return; settled = true; try { conn.end(); } catch {} resolve(res); };
    const timer = setTimeout(() => done({ ok: false, output: stripAnsi(out), transportUsed: 'SSH', error: 'timeout' }), timeoutMs);
    const finish = (res: OltCliResult) => { clearTimeout(timer); done(res); };
    conn.on('error', (e: any) => finish({ ok: false, output: stripAnsi(out), transportUsed: 'SSH', error: String(e?.message || e) }));
    conn.on('ready', () => {
      conn.shell({ term: 'vt100' }, (err: any, stream: any) => {
        if (err) return finish({ ok: false, output: stripAnsi(out), transportUsed: 'SSH', error: String(err?.message || err) });
        stream.on('data', (d: any) => { out += d.toString(); });
        stream.on('error', (e: any) => finish({ ok: false, output: stripAnsi(out), transportUsed: 'SSH', error: String(e?.message || e) }));
        stream.on('close', () => finish({ ok: true, output: stripAnsi(out), transportUsed: 'SSH' }));
        let idx = 0;
        let mark = 0;
        const sendStep = () => {
          if (idx >= steps.length) {
            setTimeout(() => { try { stream.end(); } catch {} }, 900);
            setTimeout(() => finish({ ok: true, output: stripAnsi(out), transportUsed: 'SSH' }), 2500);
            return;
          }
          const step = steps[idx++];
          if (step.onlyIfPrompt && !step.onlyIfPrompt.test(stripAnsi(out.slice(mark)))) {
            // Enable needed no password (device went straight to privileged
            // prompt): skip the password line instead of sending it as a command.
            sendStep();
            return;
          }
          mark = out.length;
          try { stream.write(step.cmd + '\n'); } catch { return; }
          setTimeout(sendStep, 300);
        };
        setTimeout(sendStep, 600);
      });
    });
    try {
      conn.connect({
        host, port, username, password: password || undefined,
        tryKeyboard: true,
        readyTimeout: 12000,
        // Legacy OLT SSH servers often require group1/group14-sha1 + ssh-rsa.
        algorithms: {
          kex: ['curve25519-sha256', 'ecdh-sha2-nistp256', 'diffie-hellman-group14-sha256', 'diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1', 'diffie-hellman-group-exchange-sha256', 'diffie-hellman-group-exchange-sha1'],
          serverHostKey: ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-256', 'rsa-sha2-512', 'ssh-rsa', 'ssh-dss'],
          cipher: ['aes128-ctr', 'aes192-ctr', 'aes256-ctr', 'aes128-cbc', 'aes192-cbc', 'aes256-cbc', '3des-cbc'],
          hmac: ['hmac-sha2-256', 'hmac-sha2-512', 'hmac-sha1', 'hmac-md5'],
        },
      } as any);
    } catch (e: any) {
      finish({ ok: false, output: '', transportUsed: 'SSH', error: String(e?.message || e) });
    }
  });
}

function executeViaTelnet(olt: any, commands: string[], timeoutMs = 45000): Promise<OltCliResult> {
  return new Promise((resolve) => {
    const host = String(olt?.host || '').trim();
    const port = num(olt?.telnet_port, 23) || 23;
    const username = String(olt?.username || 'admin').trim();
    const password = oltPassword(olt);
    const enablePw = oltEnablePassword(olt);
    const sock = new net.Socket();
    let raw = Buffer.alloc(0);
    let settled = false;
    let phase: 'login' | 'password' | 'enable' | 'commands' | 'done' = 'login';
    let mark = 0;
    let sentCommands = false;
    let idleTimer: NodeJS.Timeout | null = null;
    const text = () => stripAnsi(stripTelnetIac(raw));
    const done = (res: OltCliResult) => {
      if (settled) return; settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      try { sock.destroy(); } catch {}
      resolve(res);
    };
    const overall = setTimeout(() => done({ ok: false, output: text(), transportUsed: 'TELNET', error: 'timeout' }), timeoutMs);
    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { clearTimeout(overall); done({ ok: true, output: text(), transportUsed: 'TELNET' }); }, 1800);
    };
    const sendCommandsOnce = () => {
      if (sentCommands) return;
      sentCommands = true;
      phase = 'done';
      for (const c of commands) sock.write(c + '\n');
      armIdle();
    };
    sock.setTimeout(12000);
    sock.on('timeout', () => done({ ok: false, output: text(), transportUsed: 'TELNET', error: 'connect timeout' }));
    sock.on('error', (e: any) => done({ ok: false, output: text(), transportUsed: 'TELNET', error: String(e?.message || e) }));
    sock.on('data', (d: Buffer) => {
      raw = Buffer.concat([raw, d]);
      const t = text();
      const sinceMark = t.slice(mark);
      if (phase === 'login' && /login|username|user name/i.test(sinceMark)) {
        mark = t.length;
        sock.write(username + '\n');
        phase = 'password';
        return;
      }
      if (phase === 'password' && /password/i.test(sinceMark)) {
        mark = t.length;
        sock.write(password + '\n');
        if (enablePw) {
          sock.write('enable\n');
          mark = t.length;
          phase = 'enable';
        } else {
          phase = 'commands';
          setTimeout(sendCommandsOnce, 700);
        }
        return;
      }
      if (phase === 'enable') {
        if (/password/i.test(sinceMark)) {
          mark = t.length;
          sock.write(enablePw + '\n');
          phase = 'commands';
          setTimeout(sendCommandsOnce, 700);
          return;
        }
        if (sinceMark.includes('#')) { // passwordless enable (e.g. BDCOM)
          phase = 'commands';
          sendCommandsOnce();
          return;
        }
        return;
      }
      if (phase === 'commands') { sendCommandsOnce(); return; }
      if (phase === 'done') armIdle();
    });
    sock.on('close', () => { clearTimeout(overall); done({ ok: text().length > 0, output: text(), transportUsed: 'TELNET' }); });
    try { sock.connect(port, host); } catch (e: any) { done({ ok: false, output: '', transportUsed: 'TELNET', error: String(e?.message || e) }); }
  });
}

/**
 * Execute CLI commands on an OLT (SSH preferred, Telnet fallback), resolving
 * never rejecting. Used by provisioning operations and read-only diagnostics.
 */
export async function executeOltCli(olt: any, commands: string[], opts: { transport?: ProvisionTransport } = {}): Promise<OltCliResult> {
  const host = String(olt?.host || '').trim();
  if (!host) return { ok: false, output: '', transportUsed: null, error: 'missing host' };
  if (!commands.length) return { ok: true, output: '', transportUsed: null };
  const prefer = opts.transport === 'TELNET' ? 'TELNET' : 'SSH';
  const attempts: Array<() => Promise<OltCliResult>> = prefer === 'TELNET'
    ? [() => executeViaTelnet(olt, commands)]
    : [() => executeViaSsh(olt, commands), () => executeViaTelnet(olt, commands)];
  let last: OltCliResult = { ok: false, output: '', transportUsed: null, error: 'no transport attempted' };
  for (const attempt of attempts) {
    last = await attempt();
    if (last.ok) return last;
  }
  return last;
}

const CLI_ERROR_RE = /(%.*(invalid|error|unknown|incomplete|ambiguous)|syntax error|unknown command|incomplete command|too many parameters|ambiguous command|bad command|unrecognized command)/i;

async function runProvisioning(olt: any, commands: string[], transport: ProvisionTransport, action: string): Promise<OltProvisioningResult> {
  const vendor = normalizeVendor(olt?.vendor);
  if (vendor === 'SIMULATED' || transport === 'SIMULATED') {
    return { ok: true, vendor, transport: 'SIMULATED', simulated: true, applied: false, commands: [], message: 'Simulated OLT provisioning; no OLT changes made.' };
  }
  if (transport === 'DRY_RUN') {
    return { ok: true, vendor, transport: 'DRY_RUN', simulated: false, applied: false, commands, message: `Dry run: ${commands.length} command(s) generated to ${action} for ${vendor}; nothing applied. Review and apply on the OLT or enable SSH transport.` };
  }
  const host = String(olt?.host || '').trim();
  if (!host) return { ok: false, vendor, transport, simulated: false, applied: false, commands, message: 'OLT host is required for provisioning', error: 'missing host' };
  if (!commands.length) return { ok: true, vendor, transport, simulated: false, applied: false, commands, message: 'No commands to apply.' };

  const res = await executeOltCli(olt, commands, { transport });
  const cliError = res.ok && CLI_ERROR_RE.test(res.output);
  const ok = res.ok && !cliError;
  return {
    ok, vendor, transport: res.transportUsed || transport, simulated: false, applied: ok, commands,
    message: ok
      ? `Applied ${commands.length} command(s) to ${vendor} OLT at ${host} via ${res.transportUsed} (${action}).`
      : `${res.transportUsed || 'CLI'} provisioning failed (${res.error || 'device rejected commands'}): ${res.output.slice(-300)}`,
    ...(ok ? {} : { error: (res.error || res.output.slice(-500)) }),
  };
}

/**
 * Provision (authorize) an ONU on the OLT.
 * @param transport DRY_RUN (default; no changes), SSH/TELNET/AUTO (live CLI), SIMULATED.
 */
export async function provisionOnu(olt: any, req: OnuAuthRequest, transport: ProvisionTransport = 'DRY_RUN'): Promise<OltProvisioningResult> {
  const { commands } = buildAuthorizeOnuCommands(normalizeVendor(olt?.vendor), req);
  return runProvisioning(olt, commands, transport, 'authorize ONU');
}

/** Reboot an ONU via the OLT (DRY_RUN default). */
export async function rebootOnu(olt: any, req: OnuAuthRequest, transport: ProvisionTransport = 'DRY_RUN'): Promise<OltProvisioningResult> {
  if (normalizeVendor(olt?.vendor) === 'BDCOM') {
    return { ok: false, vendor: 'BDCOM', transport, simulated: false, applied: false, commands: [], message: 'BDCOM P3310C firmware exposes no ONU reboot CLI command (verified on device 2026-12-10); power-cycle the ONU instead.', error: 'unsupported' };
  }
  const { commands } = buildRebootOnuCommands(normalizeVendor(olt?.vendor), req);
  return runProvisioning(olt, commands, transport, 'reboot ONU');
}

/** Deauthorize/remove an ONU on the OLT (DRY_RUN default). */
export async function deauthorizeOnu(olt: any, req: OnuAuthRequest, transport: ProvisionTransport = 'DRY_RUN'): Promise<OltProvisioningResult> {
  const { commands } = buildDeauthorizeOnuCommands(normalizeVendor(olt?.vendor), req);
  return runProvisioning(olt, commands, transport, 'deauthorize ONU');
}
