/**
 * OLT vendor provisioning adapter layer.
 *
 * Historically ONU authorization updated our inventory DB but provisioning on
 * the OLT itself was SIMULATED. This layer introduces a vendor-driver
 * interface and concrete CLI command generation for common GPON vendors, plus
 * a transport abstraction.
 *
 * Honest status: command generation is implemented and unit-checkable, but
 * real execution against physical OLT hardware is NOT verified here. The
 * default transport is DRY_RUN (record what would be sent, change nothing on
 * the OLT). SSH transport requires key-based auth + a working `ssh` binary;
 * password SSH is not supported (no sshpass). Vendors default to SIMULATED.
 */
import { spawn } from 'child_process';

export type OltVendor = 'SIMULATED' | 'HUAWEI' | 'ZTE' | 'VSOL' | 'CDATA' | 'NOKIA' | 'GENERIC';
export type ProvisionTransport = 'DRY_RUN' | 'SSH' | 'SIMULATED';

export interface OnuAuthRequest {
  board?: string | number | null;
  port?: string | number | null;
  onuId?: string | number | null;
  serial?: string | null;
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
const serialOf = (r: OnuAuthRequest) => String(r.serial || '').trim();
const nameOf = (r: OnuAuthRequest) => (String(r.name || '').replace(/[^\w.-]/g, '_').slice(0, 32) || serialOf(r) || `onu${onuOf(r)}`);

/** Huawei MA5800/MA56xx (SmartAX) GPON. */
const huaweiDriver: OltVendorDriver = {
  vendor: 'HUAWEI',
  buildAuthorizeOnu(r) {
    const b = boardOf(r); const p = portOf(r); const o = onuOf(r);
    const serial = serialOf(r) || 'AUTO';
    const line = r.lineProfile ?? 1; const service = r.serviceProfile ?? 1;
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
    const profile = r.profile || 'default';
    return [
      'enable',
      'configure terminal',
      `interface gpon-olt_${b}/${p}`,
      `onu ${o} type ${profile} sn ${serial || 'AUTO'}`,
      `onu ${o} profile line ${r.lineProfile ?? 'default'}`,
      `onu ${o} profile remote ${r.serviceProfile ?? 'default'}`,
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
      `onu add ${o} sn ${serial || 'AUTO'} type ${r.profile || 'default'}`,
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
      `onu ${o} sn ${serial || 'AUTO'} type ${r.profile || 'default'}`,
      `onu ${o} name ${nameOf(r)}`,
      `onu ${o} vlan ${num(r.vlan, 1)} eth 1`,
      'exit',
      'write',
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
      `# Generic OLT authorize ONU serial=${serialOf(r) || 'AUTO'} board=${boardOf(r)} port=${portOf(r)} onu=${onuOf(r)} profile=${r.profile || 'default'}`,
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
    case 'SIMULATED': return { vendor: v, commands: [] };
    default: return { vendor: v, commands: [`# Generic OLT deauthorize ONU board=${b} port=${p} onu=${o}`, '# Vendor-specific CLI not mapped; review before applying.'] };
  }
}

/** Run a single shell command, resolving (never rejecting). */
function runSsh(host: string, user: string, port: number, command: string, timeoutMs = 15000): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'ConnectTimeout=8', '-p', String(port), `${user}@${host}`, command];
    let out = '';
    try {
      const child = spawn('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve({ ok: false, output: out + '\n[timeout]' }); }, timeoutMs);
      child.stdout.on('data', d => { out += d.toString(); });
      child.stderr.on('data', d => { out += d.toString(); });
      child.on('error', (e) => { clearTimeout(t); resolve({ ok: false, output: out + String(e?.message || e) }); });
      child.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, output: out }); });
    } catch (e: any) {
      resolve({ ok: false, output: String(e?.message || e) });
    }
  });
}

async function runProvisioning(olt: any, commands: string[], transport: ProvisionTransport, action: string): Promise<OltProvisioningResult> {
  const vendor = normalizeVendor(olt?.vendor);
  if (vendor === 'SIMULATED' || transport === 'SIMULATED') {
    return { ok: true, vendor, transport: 'SIMULATED', simulated: true, applied: false, commands: [], message: 'Simulated OLT provisioning; no OLT changes made.' };
  }
  if (transport === 'DRY_RUN') {
    return { ok: true, vendor, transport: 'DRY_RUN', simulated: false, applied: false, commands, message: `Dry run: ${commands.length} command(s) generated to ${action} for ${vendor}; nothing applied. Review and apply on the OLT or enable SSH transport.` };
  }
  // SSH transport (key-based auth; NOT verified against real hardware).
  const host = String(olt?.host || '').trim();
  const user = String(olt?.username || 'admin').trim();
  const port = num(olt?.ssh_port, 23) || 23;
  if (!host) return { ok: false, vendor, transport: 'SSH', simulated: false, applied: false, commands, message: 'OLT host is required for SSH provisioning', error: 'missing host' };
  if (!commands.length) return { ok: true, vendor, transport: 'SSH', simulated: false, applied: false, commands, message: 'No commands to apply.' };

  const script = commands.join('\n');
  const res = await runSsh(host, user, port, script);
  return {
    ok: res.ok, vendor, transport: 'SSH', simulated: false, applied: res.ok, commands,
    message: res.ok ? `Applied ${commands.length} command(s) to ${vendor} OLT at ${host} (${action}).` : `SSH provisioning failed: ${res.output.slice(0, 300)}`,
    ...(res.ok ? {} : { error: res.output.slice(0, 500) }),
  };
}

/**
 * Provision (authorize) an ONU on the OLT.
 * @param transport DRY_RUN (default; no changes), SSH (key-based; untested vs hardware), SIMULATED.
 */
export async function provisionOnu(olt: any, req: OnuAuthRequest, transport: ProvisionTransport = 'DRY_RUN'): Promise<OltProvisioningResult> {
  const { commands } = buildAuthorizeOnuCommands(normalizeVendor(olt?.vendor), req);
  return runProvisioning(olt, commands, transport, 'authorize ONU');
}

/** Reboot an ONU via the OLT (DRY_RUN default). */
export async function rebootOnu(olt: any, req: OnuAuthRequest, transport: ProvisionTransport = 'DRY_RUN'): Promise<OltProvisioningResult> {
  const { commands } = buildRebootOnuCommands(normalizeVendor(olt?.vendor), req);
  return runProvisioning(olt, commands, transport, 'reboot ONU');
}

/** Deauthorize/remove an ONU on the OLT (DRY_RUN default). */
export async function deauthorizeOnu(olt: any, req: OnuAuthRequest, transport: ProvisionTransport = 'DRY_RUN'): Promise<OltProvisioningResult> {
  const { commands } = buildDeauthorizeOnuCommands(normalizeVendor(olt?.vendor), req);
  return runProvisioning(olt, commands, transport, 'deauthorize ONU');
}
