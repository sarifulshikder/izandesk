/**
 * OLT vendor profiles: detection (vendor field / model / sysDescr) and an
 * honest statement of which discovery/enrichment path IzanDesk actually has
 * for that vendor. Only VSOL and BDCOM have verified vendor-MIB enrichment
 * (live-validated); every EPON OLT that exposes standard IF-MIB ONU
 * interfaces is discovered generically. Vendors without a verified parser
 * are labelled as such — no telemetry is ever fabricated for them.
 */
export interface OltVendorProfile {
  key: string;
  label: string;
  /** Upper-case substrings matched against vendor+model+sysDescr. */
  match: string[];
  ponType: 'EPON' | 'GPON' | 'UNKNOWN';
  /** Which enrichment IzanDesk performs today. */
  enrichment: 'VSOL_MIB' | 'BDCOM_MIB' | 'IF-MIB' | 'NONE';
  note: string;
}

export const OLT_VENDOR_PROFILES: OltVendorProfile[] = [
  {
    key: 'VSOL', label: 'VSOL', match: ['VSOL', 'V1600', 'V3620', 'EPON-OLT'],
    ponType: 'EPON', enrichment: 'VSOL_MIB',
    note: 'IF-MIB discovery with VSOL optical/MAC/distance/DDM enrichment (verified live on V1600D).',
  },
  {
    key: 'BDCOM', label: 'BDCOM', match: ['BDCOM', 'P3310', 'P3300'],
    ponType: 'EPON', enrichment: 'BDCOM_MIB',
    note: 'IF-MIB discovery with BDCOM MAC/RX/TX/distance/DDM/name enrichment (verified live on P3310C).',
  },
  {
    key: 'CDATA', label: 'CDATA', match: ['CDATA', 'C-DATA', 'FD16', 'FD11'],
    ponType: 'EPON', enrichment: 'IF-MIB',
    note: 'Generic IF-MIB EPON discovery (EPON0/x:y interfaces, BDCOM-style naming). Vendor-MIB optical enrichment not yet verified.',
  },
  {
    key: 'HSGQ', label: 'HSGQ', match: ['HSGQ'],
    ponType: 'EPON', enrichment: 'IF-MIB',
    note: 'Generic IF-MIB EPON discovery where the OLT exposes standard ONU interfaces. Vendor-MIB enrichment not yet verified.',
  },
  {
    key: 'HUAWEI', label: 'Huawei', match: ['HUAWEI', 'MA5680', 'MA5683', 'MA5800', 'EA5800'],
    ponType: 'GPON', enrichment: 'NONE',
    note: 'GPON OLT: no verified IF-MIB GPON ONU-interface parser yet. SNMP test/sysDescr works; ONU discovery requires the Huawei MIB parser (roadmap).',
  },
  {
    key: 'ZTE', label: 'ZTE', match: ['ZTE', 'C300', 'C320', 'C600'],
    ponType: 'GPON', enrichment: 'NONE',
    note: 'GPON OLT: no verified IF-MIB GPON ONU-interface parser yet. SNMP test/sysDescr works; ONU discovery requires the ZTE MIB parser (roadmap).',
  },
  {
    key: 'FIBERHOME', label: 'Fiberhome', match: ['FIBERHOME', 'AN6000', 'AN5516'],
    ponType: 'GPON', enrichment: 'NONE',
    note: 'GPON/EPON OLT: generic EPON IF-MIB interfaces are discovered when exposed; vendor-MIB enrichment not yet verified.',
  },
  {
    key: 'RAISCOM', label: 'Raisecom', match: ['RAISCOM', 'ISCOM'],
    ponType: 'UNKNOWN', enrichment: 'IF-MIB',
    note: 'Generic IF-MIB discovery where standard ONU interfaces are exposed.',
  },
  {
    key: 'GENERIC_EPON', label: 'Generic EPON', match: ['EPON'],
    ponType: 'EPON', enrichment: 'IF-MIB',
    note: 'Generic IF-MIB EPON ONU-interface discovery.',
  },
  {
    key: 'OTHER', label: 'Other', match: [],
    ponType: 'UNKNOWN', enrichment: 'IF-MIB',
    note: 'Generic IF-MIB discovery attempt; no vendor-specific enrichment.',
  },
];

export function detectOltVendor(input: { vendor?: string | null; model?: string | null; sysDescr?: string | null }): OltVendorProfile {
  const hay = `${input.vendor || ''} ${input.model || ''} ${input.sysDescr || ''}`.toUpperCase();
  for (const p of OLT_VENDOR_PROFILES) {
    if (p.match.length && p.match.some((m) => hay.includes(m))) return p;
  }
  return OLT_VENDOR_PROFILES[OLT_VENDOR_PROFILES.length - 1];
}
