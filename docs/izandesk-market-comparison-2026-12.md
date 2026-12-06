# IzanDesk vs. the ISP Software Market

**Research & competitive comparison — December 2026**

This document combines (a) public research on ISP billing/OSS/BSS products available in 2026 with (b) a code-level inspection of this repository. It separates what IzanDesk **actually ships today** from what its README, feature catalog, and marketing screens claim.

---

## 1. TL;DR

IzanDesk is a **broad, modern, self-hosted ISP BSS/OSS** with unusually deep network automation for its size. Its strongest differentiators are:

- self-hosted economics (no per-subscriber SaaS fee),
- real FreeRADIUS AAA + CoA/PoD + MikroTik API/REST/RADIUS provisioning,
- WireGuard hub-and-spoke for CGNAT sites,
- OLT/ONU discovery, optical telemetry, auto-linking and inventory import,
- per-subscriber live diagnostics (SNMP, latency/jitter/loss, optical, CPE),
- a bilingual AI Copilot and a role-scoped, confirmation-gated MCP server,
- a modern Next.js UI with GIS, field ops, inventory, finance, HR and procurement in one product.

It is **not yet a mature replacement for Splynx or Sonar** at scale, and it is **not yet at ISPbills parity** for Bangladesh-focused breadth (OLT vendors, mobile apps, Zabbix/DDoS, bilingual staff UI, API docs). Its biggest gaps are not feature count; they are **production proof, migration tooling, support/ecosystem, and finishing half-built modules**.

**Best fit today:** a small-to-mid ISP or FTTH operator (roughly 50–3,000 subscribers), especially in Bangladesh/South Asia, running MikroTik + VSOL/BDCOM EPON, with an in-house technical team that can self-host and tolerate some rough edges.

**Not yet a fit for:** 5,000+ subscriber operators, multi-vendor FTTH fleets, 24/7 vendor-supported environments, multi-tenant SaaS resellers, or buyers who need SOC 2/pen-test evidence and mature accounting integrations.

---

## 2. Research scope and sources

Public sources reviewed in December 2026:

| Source | What it was used for |
|---|---|
| [Splynx — features](https://splynx.com/features/) and [pricing](https://splynx.com/pricing/) | Global mid-market benchmark, pricing bands, add-ons |
| [Sonar — platform](https://sonar.software/) and [pricing](https://sonar.software/pricing) | Enterprise/WISP benchmark, pricing, positioning |
| [ISPbills — features](https://docs.ispbills.com/docs/en/features) and [pricing](https://ispbills.com/pricing/) | Closest Bangladesh-focused competitor |
| [SmartPay Radius](https://smartpayradius.com/) | Africa-focused cloud billing benchmark |
| [ISPbox comparison](https://ispbox.net/blog/best-isp-billing-software) | 2026 price spread and buyer criteria (vendor-authored, treated as directional) |
| [daloRADIUS](https://github.com/lirantal/daloradius) | Open-source RADIUS-management baseline |
| Internal `docs/cisbd-demo-vs-izandesk-comparison.md` | Hands-on CIS demo comparison |
| Internal `docs/izandesk_500_plus_feature_catalog.md`, `README.md`, `docs/*` | Claimed scope |
| This repository (`apps/api`, `apps/web`, `plugins`, migrations, tests) | Actual shipped behaviour |

> Caveat: public pricing and feature pages change. Prices below are published list prices observed in December 2026, before taxes/discounts. “n/v” means not verified in the public source reviewed.

---

## 3. The 2026 ISP software market

### 3.1 Market segments

| Segment | Representative products | Commercial model | What they win on | Where they are weak |
|---|---|---|---|---|
| Global mid-market SaaS | **Splynx, Sonar, Powercode, VISP, Azotel, BillMax** | Per active subscriber, monthly minimum, add-ons | Mature billing, support, integrations, scale, accounting, mobile apps | Cost at small scale; add-on pricing; less local payment depth |
| Regional South Asia / BD | **CIS Complete ISP Solution, ISPbills, XIMS, SmartPay Radius (Africa)** | Licence/quote, usage-based, or % of revenue | Local payments (bKash/Nagad/M-Pesa), local workflows, OLT vendors, Bangla support | Legacy UX, limited international scale, varying transparency |
| Hardware ecosystem | **Ubiquiti UISP** | Free CRM, hardware-led | Free, tight Ubiquiti integration, network tooling | Basic billing; vendor lock-in; outgrown by growing ISPs |
| Open-source building blocks | **FreeRADIUS, daloRADIUS, RADIUSdesk** | Free/self-supported | Full RADIUS control, no licence fee | Not a complete billing/CRM/OSS product |
| Enterprise BSS | **Amdocs, Netcracker, Ericsson, Aria, NetSuite-style stacks** | Multi-year enterprise contracts | Carrier scale, catalog-driven charging, compliance | Cost, implementation time, overkill for small ISPs |
| AI-native challengers | **ISPbox, Netxol, newer SaaS** | Low monthly subscription | Transparent pricing, importers, AI/MCP, fast onboarding | Short track record, smaller ecosystems |

### 3.2 Published pricing (December 2026)

| Product | Entry price | Per-subscriber pricing | Notes |
|---|---:|---|---|
| **UISP CRM** | Free | Free | Basic CRM/invoicing; Ubiquiti-centric |
| **ISPbox** | from **$25/month** | Included | Full stack, importers, AI/MCP; small/mid focus |
| **ISPbills** | Free up to **100 active subscribers** | Usage-based paid plans; setup tiers | Bangladesh-focused; quote for larger deployments |
| **Splynx** | **$255/month** up to 400 subs | **$0.55** first 1,000; **$0.44** 1,001–5,000; **$0.33** 5,001–10,000; **$0.165** above 10,000 | Maintenance **$35–$1,000/mo**; ACS/OLT/accounting add-ons |
| **Sonar** | **$500/month** minimum | **$1.25** 1–5,000; **$1.00** 5,001–10,000; **$0.75** 10,001–50,000; custom above | Annual contract; premium features à la carte |
| **SmartPay Radius** | KES 500 installation | **KES 15 / active PPPoE user / month**; **1.9% of hotspot revenue** | Kenya/Africa; M-Pesa, Paybill, Till, bank |
| **CIS Complete ISP Solution** | Quote | Quote | Bangladesh; LAMP-style deployment |
| **IzanDesk** | **$0 software licence** | **$0** | You pay infrastructure + ops/support; no LICENSE file yet |

**2,000-subscriber monthly software cost (published list prices):**

| Product | Approx. monthly | Basis |
|---|---:|---|
| Splynx | **~$1,130** | 1,000 × $0.55 + 1,000 × $0.44 + $140 maintenance (vendor example) |
| Sonar | **~$2,500** | 2,000 × $1.25 (annual contract) |
| SmartPay Radius | **KES 30,000** | 2,000 × KES 15 |
| ISPbills | Quote | Free ≤100; usage-based above |
| IzanDesk | **$0 licence** | Infra + staff time only |
| UISP | **$0** | Basic CRM |

This price gap is IzanDesk’s single clearest commercial advantage. It is also why self-hosting quality, upgrades, backups, and support matter more than feature count.

### 3.3 What buyers expect in 2026

1. **Billing-driven provisioning** — an unpaid invoice must suspend service at RADIUS/router level, and payment must restore it, ideally via CoA, without a human.
2. **Real-time visibility** — live sessions, per-subscriber throughput, optical signal, latency/jitter/loss, router health.
3. **Multi-vendor OSS** — MikroTik, OLT/ONU, TR-069 ACS, IPAM, SNMP monitoring, sometimes DDoS protection.
4. **Customer self-care** — invoices, payments, usage, package changes, Wi-Fi management, tickets, announcements.
5. **Local payments** — bKash/Nagad/Rocket in Bangladesh, M-Pesa in Kenya, cards/Stripe/PayPal internationally.
6. **Reseller/white-label hierarchy** — wallets, wholesale pricing, sub-resellers, branded portals.
7. **AI and open APIs** — copilots, MCP, REST/GraphQL, webhooks, importers.
8. **Security and compliance** — MFA, RBAC, audit trails, encryption, data residency, SOC 2/pen-test evidence.
9. **Migration and support** — real importers with dry-run/rollback, onboarding, SLA-backed support.
10. **Mobile field operations** — native apps or high-quality PWAs for technicians and customers.

---

## 4. What IzanDesk actually is

### 4.1 Stack and scale (code-verified)

| Dimension | Value |
|---|---|
| Frontend | Next.js **16.4.6**, React **19.3.1**, Tailwind CSS **4.3.5**, MapLibre GL |
| Backend | Express **5.3.0**, TypeScript, Node 24 (dev) / Node 22 (published images) |
| Data | PostgreSQL 16 + PostGIS 3.4, Redis 7, **96 tables**, 9 versioned migrations |
| Network | FreeRADIUS 3.2 SQL AAA, RFC 3576 CoA/PoD, MikroTik API/REST, SNMP, GenieACS, WireGuard |
| Jobs | BullMQ 6.7.8 queues + in-process schedulers with DB locks (README still says “BullMQ planned”; code is ahead of docs) |
| API surface | **511 route declarations** across **38 route modules** |
| Code size | ~**30,400** API LOC + ~**22,000** web LOC, 230 source files, 33 web components |
| Tests | 15 API test files; latest run: **445 passed, 1 failed** (stale usage-regression assertion) |
| Plugins | 7 folders: 5 payment, 1 SMS, 1 OLT |
| Deployment | Docker Compose; multi-arch `amd64`, `arm64`, `arm/v7`; all-in-one RouterOS/armv7 image |

### 4.2 Module coverage

| Domain | Shipped modules |
|---|---|
| **Subscribers / BSS** | Subscriber CRUD + wizard, KYC documents/review/retention, status lifecycle, PPPoE/static/hotspot, areas/zones/distribution boxes, leads, installation orders |
| **Billing** | Batch invoicing, proration, advance credit, tax percent per subscriber, due policies, grace, isolation, walled garden, FUP, suspension logs, PDF/HTML invoices, signed share links |
| **Payments** | bKash tokenized path, portal checkout, webhook handling, MFS SMS ingest, sandbox checkout, saved payment methods (scaffold), reseller wallet funding |
| **Resellers** | Multi-tier records, parent/child, wallet, recharge, margin-based renewal, white-label branding, reseller portal tabs |
| **CRM / field** | SLA tickets, comments, assignment, GPS links, technician mobile views, subscriber communications, equipment |
| **Messaging** | GreenWeb, Twilio, WhatsApp Cloud, Telegram, SMTP; templates, logs, gateway tester |
| **Finance / ops** | Journal/ledger, accounts, vouchers, procurement, assets, HR/attendance/leave/payroll, reports, audit CSV, compliance submissions |
| **Network / OSS** | MikroTik API/REST/RADIUS per router, PPP secrets/profiles/queues, FreeRADIUS SQL sync, CoA/PoD, NAS sync, live sessions (SSE/WS), SNMP per-subscriber rates, diagnostics, router quality sweeps |
| **FTTH** | OLT CRUD/test, SNMP ONU discovery, optical Rx/Tx/DDM/distance, ONU auto-link by name/MAC/FDB, ONU→inventory auto-import; real vendor coverage is VSOL/BDCOM + generic EPON/GPON (the bundled Huawei plugin is a hardcoded stub and is not wired into the OLT engine) |
| **ACS / VPN** | GenieACS device list/params/tasks/diagnostics, Wi-Fi changes; WireGuard hub/spoke with MikroTik bootstrap |
| **GIS** | PostGIS map, subscriber pins, boxes, fiber routes, trace, audit/trash, GeoJSON export |
| **Platform** | JWT sessions with `jti`, TOTP MFA + recovery codes, step-up, lockout, password policy, IP allowlist, maintenance mode, audit, schema-driven settings, plugin kernel |
| **AI / API** | Bilingual local Copilot (~20 topics), optional NVIDIA/Gemini/OpenAI, closed action allowlist, MCP server with read-only keys and `confirm:true` writes |

### 4.3 Genuine differentiators

1. **Self-hosted, no per-subscriber fee.** The only recurring cost is infrastructure and staff time.
2. **Deep MikroTik + RADIUS + CoA + WireGuard combination.** Most competitors have MikroTik and RADIUS; few combine per-router API/REST/RADIUS modes, NAS auto-sync, RFC 3576 CoA/PoD, and CGNAT WireGuard onboarding in one product.
3. **Per-subscriber diagnostics.** Measured rate vs plan, interface errors/discards, NAS→subscriber/upstream latency/jitter/loss, ONU optical, CPE clients, top talkers, 1-second focused SNMP sampling, evidence card + one-click ticket. This is stronger than most mid-market billing products.
4. **OLT → inventory automation.** ONU discovery, name/MAC/FDB auto-linking, and automatic serial/equipment records. Competitors usually stop at monitoring or require manual inventory work.
5. **Bilingual AI Copilot + MCP.** Role-scoped, audited, confirmation-gated writes. Splynx has MCP and ISPbills has iPilot, so this is competitive rather than unique, but it is ahead of CIS and many regional products.
6. **GIS + field ops + inventory + finance + HR in one.** Broader ERP scope than most ISP billing tools.
7. **Multi-arch deployment, including arm/v7.** The all-in-one image can target MikroTik RouterOS arm devices — a genuinely unusual deployment option.
8. **Plugin kernel.** Hot-reloadable payment/SMS/OLT drivers are a good extensibility story, even though few drivers are production-complete today.

### 4.4 README vs. code reality

This is the most important section for an honest comparison.

| Claim / implication | Code reality (December 2026) |
|---|---|
| “565+ built-in capabilities” | The 565 is a **requirements catalog**, not a shipped-feature count. README itself says “not every catalog entry is implemented.” |
| “All 14 API test files pass (445 tests, 0 failed)” | Now **15 files; 445 passed, 1 failed**. The failure is `usage: fallback retains the radacct error for the UI`; the code comment says the error is intentionally dropped on a successful fallback. It looks like a stale test, but the README is out of date. |
| “BullMQ worker tier is planned, not shipped” | **BullMQ queues are implemented** (`billing`, `network`, `messaging`, `ops`) with in-process fallback when Redis is unavailable. Docs lag code. |
| “1-click ONU authorize” | Discovery/telemetry is real, but `POST /api/olt/onus/:id/authorize` only updates the DB and returns “simulated OLT provisioning.” No vendor CLI/VLAN/profile/reboot push is implemented. |
| Huawei OLT driver | `plugins/olt-huawei/index.js` returns hardcoded optical values and is not referenced by the OLT engine. Treat vendor support as **VSOL/BDCOM + generic EPON/GPON only** until real drivers ship. |
| “bKash, Nagad, Rocket, Stripe, PayPal” | **bKash has a real tokenized checkout path** when credentials are configured. Nagad, Rocket, Stripe and PayPal currently return **simulated** checkout sessions with no external redirect. |
| “Multi-language UI” | The **customer portal** is fully English/Bengali. The **staff UI** translates only the shell/navigation; page content remains English. |
| “TR-069 / GenieACS” | Real integration, but GenieACS must be configured; automatic serial→subscriber enrollment is explicitly **not implemented** (SRS says planned). |
| “Carrier-grade AAA” | FreeRADIUS SQL sync, `radacct`, CoA/PoD and NAS sync are real and tested. This claim holds. |
| “MCP server” | Real, role-scoped, read-only keys, confirmation-gated writes, audited. This claim holds. |
| “Plugin kernel” | Real hot-reload kernel, but several bundled drivers are placeholders/simulated. The kernel is more mature than the driver ecosystem. |
| “Open API” | 511 endpoints exist, but there is **no OpenAPI/Swagger spec or public API documentation** in the repo. Only the feature catalog mentions it. |

---

## 5. Head-to-head comparison

Legend: **Strong** = shipped and competitive; **Good** = shipped, narrower; **Partial** = exists but incomplete/scaffolded; **Gap** = not shipped/verified; **n/v** = not verified publicly.

### 5.1 Commercial and deployment

| Dimension | **IzanDesk** | **CIS** | **ISPbills** | **Splynx** | **Sonar** |
|---|---|---|---|---|---|
| Deployment | Self-hosted Docker, multi-arch | LAMP-style, manual | Cloud SaaS | Cloud or on-prem | Cloud SaaS |
| Licence | No LICENSE file; $0 software fee | Quote | Free ≤100; usage-based | $255+/mo | $500+/mo |
| Per-subscriber fee | **No** | Quote | Yes above free tier | Yes | Yes |
| Multi-tenant SaaS | **No** (single operator per deployment) | No | Yes (operator/reseller hierarchy) | Yes | Yes |
| Native mobile apps | **No** (PWA only) | No | iAdmin, iCustomer, iPartner, iPay | Customer + field apps | Field tech app |
| Support model | Self/community; no formal SLA found | Vendor | Vendor | 24/5 + paid onboarding | In-house North America |
| Compliance evidence | MFA, audit, KYC, encryption; **no SOC 2/pen-test evidence** | n/v | 2FA/WebAuthn, audit | Mature | **SOC 2 Type II** |
| Migration tooling | XLSX/CSV + MikroTik import; **no competitor importers** | n/a | n/v | Migration assistance | Guided migration |
| Staff localisation | Portal BN/EN; staff shell only | BN/EN | **BN/EN** | Multi-language | English |
| Track record | Early / small | Legacy BD installs | Commercial BD installs | **1,000+ ISPs** | **385+ providers since 2015** |

### 5.2 BSS / billing

| Capability | **IzanDesk** | **CIS** | **ISPbills** | **Splynx** | **Sonar** |
|---|---|---|---|---|---|
| Recurring billing + proration | Strong | Strong | Strong | Strong | Strong |
| Prepaid / postpaid / free per client | **Gap** (single cycle-day model) | Strong | Strong | Strong | Strong |
| Dedicated bandwidth / upstream billing | **Gap** | **Strong** (BW clients, IIG/NTTN) | Partial | Partial | Partial |
| VAT / tax profiles | Partial (per-subscriber `tax_percent`; no VAT profile UI) | Strong | **Strong** (VAT profiles) | Strong | Strong |
| Payment gateways | Partial (bKash real; others simulated) | Strong local MFS | **Strong** (bKash, Nagad, Stripe, SSLCommerz, ShurjoPay, Aamarpay, M-Pesa, Razorpay) | Strong global | Strong + sonarPay |
| Auto-reactivation + CoA | **Strong** | Basic enable/disable | Strong | Strong | Strong |
| Walled garden / captive | **Strong** | Gap | Strong | Strong | Partial |
| FUP / data caps | Strong | n/v | Strong | Strong | Strong |
| Reseller hierarchy | Good (2-level, global margin %) | **Strong** (per-package price book) | **Strong** (group/operator/sub-operator) | Strong | Partial |
| Customer portal | Strong (15 tabs, BN/EN) | Good (10 screens) | Strong | Strong | Strong |
| Accounting integrations | **Gap** | Gap | n/v | **Xero/QuickBooks/Sage** | Strong |
| HR / payroll | Good | Strong | n/v | Gap | Gap |
| Inventory / serials | **Strong** (ONU auto-import) | Gap | Good | Strong | Strong |

### 5.3 OSS / network

| Capability | **IzanDesk** | **CIS** | **ISPbills** | **Splynx** | **Sonar** |
|---|---|---|---|---|---|
| MikroTik API/REST provisioning | **Strong** (API/REST/RADIUS per router) | Strong (API) | Strong | Strong | Strong |
| RADIUS AAA / accounting / CoA | **Strong** | **Gap** | Strong | Strong | Strong |
| OLT vendor breadth | Partial (VSOL, BDCOM, generic EPON/GPON; Huawei plugin is a hardcoded stub) | **Strong** (~40 Telnet templates) | **Strong** (VSOL, DBC, Huawei, ZTE, BDCOM) | Partial (Huawei add-on) | Good (partner integrations) |
| ONU provisioning (authorize/reboot/VLAN) | **Partial** (authorize is DB-only; no reboot/VLAN/profile push) | Strong (Telnet templates) | Strong | Partial | Good |
| TR-069 / ACS | Good (GenieACS, requires setup) | Gap | n/v | **Add-on** | n/v |
| WireGuard / VPN overlay | **Strong** (hub/spoke + MikroTik bootstrap) | Gap | **Strong** (WireGuard/OpenVPN/PPTP/SSTP) | Gap | Gap |
| IPAM (IPv4/IPv6 pools, conflicts) | **Gap** | Partial | **Strong** | **Strong** | **Strong** |
| Monitoring / Zabbix / DDoS | **Gap** | Gap | **Strong** (Zabbix, Ubiquiti, Cambium, DDoS, RRD) | Strong | Strong |
| Live sessions / streaming | **Strong** (SSE + WebSocket) | Polling | Strong | Strong | Strong |
| GIS / fiber topology | **Strong** (PostGIS, boxes, routes, trace) | Gap | Strong | Maps | Good |
| Per-subscriber diagnostics | **Strong** (SNMP + latency/jitter/loss + optical + CPE) | Gap | Partial | Partial | Good |

### 5.4 Platform / ecosystem

| Capability | **IzanDesk** | **CIS** | **ISPbills** | **Splynx** | **Sonar** |
|---|---|---|---|---|---|
| AI copilot | **Strong** (bilingual local; optional external) | Gap | **Strong** (iPilot) | Strong (Splynx AI) | Strong |
| MCP server | **Strong** (scoped, confirm-gated) | Gap | n/v | **Yes** | n/v |
| Public API | Good (511 endpoints; **no OpenAPI docs**) | Partial (integration tokens) | **Strong** (REST v1/v2 + webhooks) | **Strong** (documented API) | **Strong** (GraphQL) |
| Plugin / integration ecosystem | Good (kernel; few real drivers) | Gap | Strong (integrations) | **Strong** | **Strong** |
| Security features | Strong (MFA, step-up, lockout, IP allowlist, audit) | Basic | **Strong** (2FA, WebAuthn, RBAC, audit) | Strong | **SOC 2** |
| Multi-language | Partial | BN/EN | **BN/EN** | Multi | English |
| Deployment flexibility | **Strong** (self-host, arm/v7) | Manual | SaaS only | Cloud/on-prem | SaaS only |
| Scale proof | **Unproven** | Legacy | Commercial | **1,000+ ISPs** | **385+ providers** |
| Licensing clarity | **No LICENSE file** | Proprietary | Proprietary | Proprietary | Proprietary |

### 5.5 Directional scorecard

Scores are 1–5 and intentionally coarse. They reflect **current shipped capability + maturity**, not marketing claims.

| Dimension | IzanDesk | CIS | ISPbills | Splynx | Sonar |
|---|---:|---:|---:|---:|---:|
| Billing & collections | 4 | 4 | 5 | 5 | 5 |
| Network / AAA | 5 | 2 | 4 | 5 | 4 |
| FTTH / OLT | 3 | 4 | 5 | 4 | 4 |
| Portal / self-care | 4 | 3 | 4 | 5 | 5 |
| Reseller ecosystem | 3 | 5 | 5 | 4 | 3 |
| CRM / field ops | 4 | 3 | 4 | 5 | 5 |
| Finance / HR / procurement | 4 | 4 | 3 | 3 | 4 |
| AI / API / extensibility | 5 | 1 | 4 | 4 | 5 |
| Self-host / deployment | 5 | 2 | 1 | 3 | 1 |
| Maturity / support / ecosystem | 2 | 4 | 4 | 5 | 5 |
| **Total** | **39** | **32** | **39** | **43** | **41** |

**Interpretation:** IzanDesk already scores like a credible mid-market product on capability, but its maturity/support score is the anchor dragging it down. Splynx and Sonar win on trust and ecosystem, not on having more checkboxes.

---

## 6. Where IzanDesk wins, matches, and lags

### 6.1 Wins

- **Cost:** zero per-subscriber licence; at 2,000 subs the difference vs Splynx/Sonar is roughly $13k–$30k per year in software fees alone.
- **Network depth:** RADIUS + CoA + MikroTik dual-mode + WireGuard + SNMP diagnostics is a stronger self-hosted network stack than CIS, and broader than many billing-first products.
- **FTTH automation:** ONU auto-link + inventory import is a real operational differentiator.
- **AI/MCP:** bilingual, role-scoped, audited, confirmation-gated. Competitive with Splynx MCP and ISPbills iPilot, ahead of CIS.
- **ERP breadth:** finance, HR, payroll, procurement, inventory, leads, installation orders, tickets, messaging, GIS in one product.
- **Deployment:** Docker Compose and multi-arch images, including arm/v7.
- **UI:** modern, responsive, dark/light, command palette, PWA portal. Visibly ahead of CIS’s Blade/Tabler UI.

### 6.2 At parity

- Subscriber lifecycle, KYC, invoicing, proration, due policies, walled garden.
- Tickets, SLA, technician assignment, messaging channels.
- Reseller wallets, white-label branding, customer portal.
- RBAC, audit, MFA, settings, backups.
- MikroTik provisioning, FreeRADIUS AAA, live sessions.
- GIS and inventory.

### 6.3 Lags

| Gap | Why it matters | Closest competitor strength |
|---|---|---|
| **Production proof / scale testing** | Buyers need evidence at 1k–10k subs, failover, backup/restore, upgrade paths | Splynx/Sonar have years of production references |
| **Migration tooling** | Switching cost is the #1 blocker; no dry-run importer from CIS/Splynx/UISP | ISPbox advertises importers with dry-run/rollback; Splynx/Sonar offer migration assistance |
| **OLT vendor breadth + real provisioning** | Multi-vendor FTTH operators need Huawei/ZTE/CDATA/HSGQ/Fiberhome, VLAN/profile/reboot | CIS ~40 templates; ISPbills 5+ vendors |
| **Dedicated BW + upstream/IIG billing** | Corporate/leased-line and transit margin are core BD ISP workflows | CIS is strong here |
| **Per-package reseller price book** | Resellers need package-level wholesale prices, not one global margin | CIS is strong here |
| **MFS reconciliation inbox** | bKash/Nagad/Rocket manual payments need unmatched/pending/rematch workflow | CIS has a “Personal Pay” inbox |
| **Staff client scope** | Large operators need area/client-scoped staff accounts | CIS has a super-admin scope screen |
| **IPAM + Zabbix/DDoS/Ubiquiti/Cambium** | NOC teams expect these integrations | ISPbills/Splynx/Sonar |
| **Native mobile apps** | Field techs need offline tickets, GPS, optical, speed tests | ISPbills/Splynx/Sonar |
| **Full Bangla staff UI** | Adoption in BD operations teams | ISPbills/CIS |
| **Accounting/tax integrations** | Finance teams need Xero/QuickBooks/Sage, VAT profiles, e-invoicing | Splynx/Sonar/ISPbills |
| **Public API docs / OpenAPI** | Integrators cannot build confidently against 511 undocumented endpoints | Splynx/Sonar/ISPbills |
| **Licence clarity** | No LICENSE file means “self-hosted” is not the same as “open source”; adopters need legal clarity | Commercial competitors are explicit |
| **Support/SLA** | Self-hosted savings are offset by operational risk | Splynx/Sonar/ISPbills offer vendor support |

---

## 7. Competitive positioning by buyer profile

| Buyer profile | Best fit today | Why |
|---|---|---|
| **50–500 subs, MikroTik + EPON, Bangladesh, in-house ops** | **IzanDesk** (pilot), ISPbills (safe SaaS), CIS (familiar legacy) | IzanDesk is cheapest and deepest on network; ISPbills is more complete/supported; CIS is familiar but legacy |
| **500–3,000 subs, mixed MikroTik/OLT, cost-sensitive** | **IzanDesk** if the team can self-host; otherwise Splynx | IzanDesk wins on cost and network depth; Splynx wins on maturity and accounting |
| **3,000–10,000 subs, multi-vendor FTTH, 24/7 NOC** | **Splynx or Sonar** | OLT breadth, IPAM, monitoring, support, scale proof |
| **10,000+ subs / enterprise / M&A / BEAD** | **Sonar or enterprise BSS** | Compliance, reporting, migration experience, SOC 2, support |
| **Hotspot-only / public Wi-Fi** | SmartPay Radius, ISPbox, Powerlynx | Specialised captive portal/voucher/payment flows |
| **Ubiquiti-only WISP, simple billing** | UISP CRM (+ billing add-on) | Free, native Ubiquiti integration |
| **Open-source RADIUS tinkerer** | FreeRADIUS + daloRADIUS/RADIUSdesk | Full control, no licence fee, but no full BSS |

---

## 8. What IzanDesk should build next

### P0 — next 0–3 months (trust + parity blockers)

1. **Release hygiene:** fix or remove the stale usage test; update README test counts; add `LICENSE`, `CHANGELOG`, version tags; publish a support policy.
2. **Production proof:** integration tests against real Postgres/Redis/FreeRADIUS/MikroTik CHR; load test at 1k–5k subs; backup/restore and upgrade drill; status page.
3. **Migration:** importers for CIS, Splynx, UISP and generic CSV with dry-run preview and rollback. This is the single biggest commercial unlock.
4. **Bangladesh parity:** dedicated BW client vertical + IIG/NTTN upstream billing; per-package reseller price book; MFS reconciliation inbox; staff client scope; complete Bangla staff UI.
5. **OLT finish line:** real vendor provisioning (authorize/reboot/VLAN/profile) for Huawei, ZTE, VSOL, BDCOM, CDATA, HSGQ; broaden discovery beyond VSOL/BDCOM.
6. **Payments truthfulness:** finish Nagad/Rocket/Stripe/PayPal or label them sandbox-only in the UI; add SSLCommerz/ShurjoPay/Aamarpay; real tokenized autopay.
7. **IPAM + monitoring:** IPv4/IPv6 pools, conflict detection, Zabbix/SNMP, DDoS, Ubiquiti/Cambium.
8. **API ecosystem:** OpenAPI/Swagger, API keys, signed webhooks, sandbox, docs.
9. **Mobile field app:** offline tickets, GPS, optical readings, speed test, photo upload.

### P1 — 3–9 months

- Accounting sync (Xero/QuickBooks/Sage), VAT profiles, e-invoicing.
- Bulk SMS campaigns + queue/retry UI; more event templates.
- VoIP/CDR billing, leased-line/CIR, multi-currency.
- HA/queue workers, TimescaleDB, read replicas, S3-compatible storage.
- Multi-tenant SaaS control plane + white-label reseller domains.
- SOC 2 readiness, external pen test, DPA, data residency.
- Marketplace/partner integrations.

### P2 — 9–18 months

- DDoS mitigation, Preseem-style QoS, Calix/Adtran/Cambium integrations, BEAD reporting.
- IPv6/CGNAT depth, VoIP/UC, IPTV.
- Agentic AI workflows (diagnose → ticket → dispatch → fix), MCP marketplace.
- Multi-region cloud, usage-based billing for SaaS.

---

## 9. Verdict

**IzanDesk is technically impressive and unusually broad for its stage.** It is not a “thin billing UI”; it has a real AAA/provisioning core, real OLT telemetry, real diagnostics, a real portal, and a credible AI/MCP layer. For a small or mid-sized ISP with an in-house ops team, it can already replace a legacy CIS deployment and undercut Splynx/Sonar on licence cost by an order of magnitude.

**But it is a promising product, not yet a proven platform.** The gap to Splynx/Sonar is not feature checkboxes; it is production evidence, migration tooling, support, accounting integrations, mobile apps, vendor breadth, and finishing modules that are currently scaffolded or simulated. The README also oversells in places (565 features, “all tests pass,” payment plugins, ONU authorize), which is dangerous for trust-heavy infrastructure buyers.

**Bottom line:**

- **Against CIS:** IzanDesk is the modern replacement, but must close BW/upstream, reseller price book, MFS inbox, OLT breadth and staff scope before CIS operators will migrate.
- **Against ISPbills:** closest head-to-head. ISPbills is safer and broader today (OLT vendors, mobile apps, Zabbix/DDoS, API docs, bilingual staff UI, free tier); IzanDesk is stronger on self-hosting economics, RADIUS/CoA depth, WireGuard, ACS, diagnostics, AI/MCP and deployment flexibility.
- **Against Splynx/Sonar:** IzanDesk is cheaper and more locally specialised, but far behind on maturity, scale proof, support, accounting and ecosystem. It should not be positioned as an enterprise replacement yet.
- **Against UISP/open source:** IzanDesk is a full BSS/OSS, not a network tool or RADIUS GUI. It is the more complete product, but it carries the operational burden of self-hosting.

**Recommended positioning:** “The self-hosted, network-native ISP ERP for small and mid-sized MikroTik/FTTH operators in South Asia — no per-subscriber fee, real AAA/CoA, OLT-to-inventory automation, and an AI/MCP control plane.” Then close the P0 gaps before claiming enterprise parity.

---

## Appendix A — Evidence notes

Code-level checks performed on this repository (December 2026):

- `grep -c "CREATE TABLE IF NOT EXISTS" apps/api/src/db/index.ts` → **96** tables.
- `grep -rhoE "router\.(get|post|put|patch|delete)\('[^']+'" apps/api/src/routes | wc -l` → **511** route declarations.
- `find apps/api/src -name '*.ts' -exec cat {} + | wc -l` → **30,448** lines.
- `find apps/web/src -name '*.ts' -o -name '*.tsx' ...` → **22,012** lines.
- `pnpm --filter api test` → **445 passed, 1 failed** (`usage: fallback retains the radacct error for the UI`).
- `plugins/payment-*` → only bKash calls the real tokenized API when credentials are configured; Nagad/Rocket/Stripe/PayPal return `simulated: true`.
- `apps/api/src/routes/olt.ts` → ONU authorize updates the DB and returns “simulated OLT provisioning.”
- `plugins/olt-huawei/index.js` → hardcoded optical values; not imported by the OLT engine.
- No `LICENSE` file in the repository root.
- No OpenAPI/Swagger spec or public API reference in `apps/api`; only the feature catalog mentions it.
- No `tenant`/`organization_id` column in the core schema; one operator per deployment.
- No IPAM tables or routes; IPAM appears only in design docs.
- No staff/client scope tables or routes; only role-based RBAC.
- No Xero/QuickBooks/Sage integration code; only catalog mentions.

## Appendix B — Public sources

- Splynx features: <https://splynx.com/features/>
- Splynx pricing: <https://splynx.com/pricing/>
- Sonar platform: <https://sonar.software/>
- Sonar pricing: <https://sonar.software/pricing>
- ISPbills features: <https://docs.ispbills.com/docs/en/features>
- ISPbills pricing: <https://ispbills.com/pricing/>
- SmartPay Radius: <https://smartpayradius.com/>
- ISPbox 2026 buyer comparison: <https://ispbox.net/blog/best-isp-billing-software>
- daloRADIUS: <https://github.com/lirantal/daloradius>
- UISP: <https://uisp.ui.com/>
- Internal CIS comparison: `docs/cisbd-demo-vs-izandesk-comparison.md`
- Internal feature catalog: `docs/izandesk_500_plus_feature_catalog.md`

---

*Prepared for internal product/strategy use. Public pricing and competitor capabilities should be re-verified before commercial commitments.*

---

## 10. Addendum (6 December 2026) — status update after the parity build

This addendum supersedes the matching rows above. It was verified against the code in this repository, not against marketing pages.

**Closed since the original report:**

| Former gap | Where it now lives |
|---|---|
| Dedicated BW clients + per-source costing + BW invoices/payments | `apps/api/migrations/010_bd_parity.sql`, `apps/api/src/routes/bw.ts`, `/bw` |
| Upstream / IIG-NTTN transit billing and margin | Same migration and router (`upstream_providers`, `upstream_bills`, `upstream_payments`) |
| Reseller per-package price book | `reseller_package_prices` + `resellers.ts` + reseller parity UI |
| MFS reconciliation inbox | `/billing/mfs` + match/ignore/reopen endpoints in `billing.ts` |
| Staff client scope (area / zone / reseller) | `staff_users.scope_type/scope_id`, `subscriber-scope.ts`, Settings → Staff |
| Direct subscriber renew / recharge | Renew modal in `/subscribers` (amount, method, extend days, no-charge) |
| Per-client billing overrides | `subscriber_billing_settings` (migration `011`): PREPAID/POSTPAID/FREE, permanent discount, invoice due day, grace override, tax profile, auto-renew |
| Reusable VAT/tax profiles | `tax_profiles` + `/api/billing/tax-profiles` + `/billing/tax-profiles` |
| IPAM | `ip_pools` / `ip_addresses`, `/api/ipam`, `/ipam` (allocation syncs `subscribers.ip_address`, conflict report) |
| PPPoE router-vs-app audit | `GET/POST /api/network/routers/:id/ppp-audit[/fix]` + router 360 page |
| OpenAPI / public API reference | `docs/openapi.json` (461 paths / 571 route declarations), served at `/api/docs` and `/api/docs/openapi.json`; regenerate with `pnpm docs:openapi` |
| OLT provisioning beyond DB-only authorize | `integrations/olt-provisioning.ts` wired into authorize — **dry-run by default**, must be enabled per deployment |

**Still open (not closable by a code change alone, or deliberately deferred):**

- **Production proof:** load tests at 1k–10k subscribers, HA/failover, backup-restore and upgrade drills.
- **Migration tooling:** no competitor-specific importers (CIS/Splynx/UISP/Sonar) with dry-run and rollback.
- **OLT vendor breadth:** real Huawei/ZTE/CDATA/HSGQ/Fiberhome drivers and non-dry-run provisioning need hardware to verify.
- **Native mobile apps** for field techs and customers (the portal remains a PWA).
- **Accounting integrations** (Xero/QuickBooks/Sage/Tally) and e-invoicing.
- **Multi-tenancy / SaaS control plane** (one operator per deployment by design).
- **Support/SLA and compliance evidence** (SOC 2, external pen test), plus a **LICENSE file** (a legal/business decision).
- **Full Bangla staff UI:** the customer portal is fully EN/BN; staff pages are still mostly English (the shell/navigation is translated).
- **Long-tail integrations:** Zabbix, DDoS mitigation, Ubiquiti/Cambium, VoIP/CDR, IPTV.
