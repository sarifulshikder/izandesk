#!/usr/bin/env node
/**
 * Generate an OpenAPI 3.0 document from the Express route declarations.
 *
 * This is an *endpoint inventory*, not a hand-curated contract: paths,
 * methods and path parameters are real (parsed from the source), while
 * request/response bodies are intentionally generic because the routes
 * validate bodies ad hoc rather than through shared schemas.
 *
 * Outputs:
 *   - docs/openapi.json
 *   - apps/api/src/openapi.generated.ts  (served at /api/docs/openapi.json)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ROUTES_DIR = path.join(ROOT, 'apps/api/src/routes');
const MAIN = path.join(ROOT, 'apps/api/src/main.ts');

const MOUNTS = {
  branding: '/api/branding', portal: '/api/portal', captive: '/api/captive', system: '/api/system',
  settings: '/api/settings', acs: '/api/acs', staff: '/api/staff', subscribers: '/api/subscribers',
  migration: '/api/migration',
  kyc: '/api/kyc', compliance: '/api/compliance', topology: '/api/topology', geo: '/api/geo',
  inventory: '/api/inventory', gis: '/api/gis', ai: '/api/ai', mcp: '/api/mcp', network: '/api/network',
  ipam: '/api/ipam', olt: '/api/olt', radius: '/api/radius', wireguard: '/api/wireguard',
  billing: '/api/billing', resellers: '/api/resellers', tickets: '/api/tickets', messaging: '/api/messaging',
  leads: '/api/leads', 'installation-orders': '/api/installation-orders',
  'subscriber-equipment': '/api/subscriber-equipment', 'subscriber-communications': '/api/subscriber-communications',
  finance: '/api/finance', hr: '/api/hr', procurement: '/api/procurement', hotspot: '/api/hotspot',
  reports: '/api/reports', bw: '/api/bw', audit: '/api/audit', docs: '/api/docs',
  'auth-security': '/api/auth',
};

const FILE_TAGS = {
  subscribers: 'Subscribers', migration: 'Data Migration', billing: 'Billing', network: 'Network & Routers', ipam: 'IPAM', olt: 'FTTH & OLT', radius: 'RADIUS / AAA', portal: 'Customer Portal', captive: 'Captive Portal',
  tickets: 'Tickets', messaging: 'Messaging', resellers: 'Resellers', finance: 'Finance', hr: 'HR',
  procurement: 'Procurement', hotspot: 'Hotspot', reports: 'Reports', bw: 'BW & Upstream',
  audit: 'Audit', gis: 'GIS', topology: 'Topology', inventory: 'Inventory', ai: 'AI Copilot',
  mcp: 'MCP', acs: 'ACS / TR-069', wireguard: 'WireGuard', settings: 'Settings', staff: 'Staff',
  kyc: 'KYC', compliance: 'Compliance', geo: 'Geo', leads: 'Leads', 'installation-orders': 'Installation',
  'subscriber-equipment': 'Subscriber Equipment', 'subscriber-communications': 'Subscriber Communications',
  system: 'System', branding: 'Branding', docs: 'API Docs', 'auth-security': 'Auth',
};

const ROUTE_RE = /\b(?:router|app)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;
const PUBLIC_PREFIXES = ['/api/branding', '/api/captive', '/api/docs', '/api/auth/login', '/api/auth/roles', '/api/branding'];
const PORTAL_PREFIX = '/api/portal';

function toOpenApiPath(p) {
  return p.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}
function pathParams(p) {
  return [...p.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]);
}
function joinPath(prefix, routePath) {
  if (!prefix) return routePath;
  if (routePath === '/' || routePath === '') return prefix;
  return `${prefix.replace(/\/$/, '')}/${routePath.replace(/^\//, '')}`;
}

const operations = new Map(); // key `${method} ${path}` -> op
let routeCount = 0;

for (const file of fs.readdirSync(ROUTES_DIR).filter((f) => f.endsWith('.ts') && f !== 'helpers.ts' && f !== 'probes.ts')) {
  const mod = file.replace(/\.ts$/, '');
  const prefix = MOUNTS[mod] ?? '';
  const tag = FILE_TAGS[mod] || mod;
  const src = fs.readFileSync(path.join(ROUTES_DIR, file), 'utf8');
  let m;
  ROUTE_RE.lastIndex = 0;
  while ((m = ROUTE_RE.exec(src))) {
    const method = m[1];
    const full = toOpenApiPath(joinPath(prefix, m[2]));
    const key = `${method} ${full}`;
    if (operations.has(key)) continue;
    routeCount++;
    const params = pathParams(full).map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } }));
    const isPublic = PUBLIC_PREFIXES.some((p) => full === p || full.startsWith(`${p}/`)) || (full === '/api/system/probes' || full.startsWith('/api/system/probes/'));
    const isPortal = full === PORTAL_PREFIX || full.startsWith(`${PORTAL_PREFIX}/`);
    const op = {
      tags: [tag],
      summary: `${method.toUpperCase()} ${full}`,
      operationId: `${method}_${full.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      ...(params.length ? { parameters: params } : {}),
      ...(isPublic ? {} : { security: [isPortal ? { portalBearer: [] } : { bearerAuth: [] }] }),
      ...(['post', 'put', 'patch'].includes(method) ? {
        requestBody: {
          required: false,
          content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } },
        },
      } : {}),
      responses: {
        '200': { description: 'Successful response' },
        ...(['post'].includes(method) ? { '201': { description: 'Created' } } : {}),
        '400': { description: 'Validation error' },
        '401': { description: 'Missing or invalid credentials' },
        '403': { description: 'Insufficient permissions' },
        '404': { description: 'Not found' },
        '500': { description: 'Internal error' },
      },
      'x-izandesk-source': `apps/api/src/routes/${file}`,
    };
    operations.set(key, op);
  }
}

// Routes declared directly in main.ts (auth, plugins, telegram webhook).
{
  const src = fs.readFileSync(MAIN, 'utf8');
  const mainTags = { '/api/auth': 'Auth', '/api/plugins': 'Plugins', '/api/messaging': 'Messaging' };
  let m;
  ROUTE_RE.lastIndex = 0;
  while ((m = ROUTE_RE.exec(src))) {
    const method = m[1];
    const full = toOpenApiPath(m[2]);
    const key = `${method} ${full}`;
    if (operations.has(key)) continue;
    routeCount++;
    const tag = Object.entries(mainTags).find(([p]) => full.startsWith(p))?.[1] || 'System';
    const params = pathParams(full).map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } }));
    operations.set(key, {
      tags: [tag],
      summary: `${method.toUpperCase()} ${full}`,
      operationId: `${method}_${full.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      ...(params.length ? { parameters: params } : {}),
      ...(PUBLIC_PREFIXES.some((p) => full === p || full.startsWith(`${p}/`)) ? {} : { security: [{ bearerAuth: [] }] }),
      responses: { '200': { description: 'Successful response' }, '400': { description: 'Validation error' }, '401': { description: 'Unauthorized' }, '403': { description: 'Forbidden' }, '500': { description: 'Internal error' } },
      'x-izandesk-source': 'apps/api/src/main.ts',
    });
  }
}

// Fill in `options` on path items (required by OpenAPI for shared path params).
const paths = {};
for (const [key, op] of [...operations.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const [method, full] = key.split(' ');
  if (!paths[full]) paths[full] = {};
  paths[full][method] = op;
}

const tags = [...new Set([...operations.values()].flatMap((o) => o.tags))].sort();

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'IzanDesk API',
    version: '1.0.0',
    description: `ISP BSS/OSS API endpoint inventory (${routeCount} route declarations). Paths, methods and path parameters are generated from the Express source in apps/api/src; request/response bodies are validated ad hoc by each route, so body schemas are deliberately generic. Regenerate with: pnpm docs:openapi`,
  },
  servers: [{ url: '/', description: 'Same origin (web proxies /api to the API)' }],
  tags: tags.map((name) => ({ name })),
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Staff session JWT from POST /api/auth/login' },
      portalBearer: { type: 'http', scheme: 'bearer', description: 'Customer portal session token from POST /api/portal/login' },
    },
  },
  paths,
};

const json = JSON.stringify(spec, null, 2);
fs.writeFileSync(path.join(ROOT, 'docs/openapi.json'), json + '\n');
fs.writeFileSync(path.join(ROOT, 'apps/api/src/openapi.generated.ts'),
  `/* AUTO-GENERATED by scripts/generate-openapi.mjs — do not edit by hand. */\nexport const openapiSpec: any = ${json};\n`);
console.log(`OpenAPI: ${routeCount} routes, ${Object.keys(paths).length} paths -> docs/openapi.json + apps/api/src/openapi.generated.ts`);
