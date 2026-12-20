#!/usr/bin/env bash
set -euo pipefail

IFACE="${WG_INTERFACE:-wg0}"
CONF="/etc/wireguard/${IFACE}.conf"
STATUS="/etc/wireguard/status.json"

write_status() {
  if command -v wg >/dev/null 2>&1; then
    local raw peers json
    raw=$(wg show all dump 2>/dev/null || true)
    # build simple json array of peer lines
    peers="[]"
    if [ -n "$raw" ]; then
      peers=$(printf '%s\n' "$raw" | awk -F'\t' 'NF>=8 {gsub(/\\/,"\\\\"); gsub(/"/,"\\\""); printf("%s{\"interface\":\"%s\",\"public_key\":\"%s\",\"preshared_key\":\"%s\",\"endpoint\":\"%s\",\"allowed_ips\":\"%s\",\"latest_handshake\":%s,\"rx_bytes\":%s,\"tx_bytes\":%s,\"keepalive\":%s}", (c?",":""), $1,$2,$3,$4,$5,($6+0),($7+0),($8+0),(($9=="")?"null":($9+0))); c=1} END{}')
      peers="[${peers}]"
    fi
    printf '{"ts":%s,"peers":%s,"raw":%s}\n' "$(date +%s)" "$peers" "$(printf '%s' "$raw" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))' 2>/dev/null || printf '""')" > "$STATUS.tmp" 2>/dev/null && mv "$STATUS.tmp" "$STATUS" || true
  fi
}



apply_radius_forward() {
  # Forward RADIUS from tunnel hub IP to freeradius container (same docker network).
  # The container IP changes when FreeRADIUS is recreated, so remove DNAT and
  # MASQUERADE rules pointing at any old IP first — otherwise the first-match
  # DNAT keeps sending traffic to the dead address.
  local fr rule
  fr=$(getent hosts izandesk-freeradius 2>/dev/null | awk '{print $1}' | head -1 || true)
  [ -z "$fr" ] && return 0
  while IFS= read -r rule; do
    [ -n "$rule" ] && eval "iptables -t nat ${rule/-A /-D }" 2>/dev/null || true
  done < <(iptables -t nat -S PREROUTING 2>/dev/null | grep -E -- "-d 10\.77\.0\.1/32 -i ${IFACE} -p udp -m udp --dport 181[23] -j DNAT" | grep -v -- "--to-destination ${fr}:" || true)
  while IFS= read -r rule; do
    [ -n "$rule" ] && eval "iptables -t nat ${rule/-A /-D }" 2>/dev/null || true
  done < <(iptables -t nat -S POSTROUTING 2>/dev/null | grep -E -- '-d [0-9.]+/32 -p udp -m multiport --dports 1812,1813 -j MASQUERADE' | grep -v -- "-d ${fr}/32" || true)
  iptables -t nat -C PREROUTING -i "$IFACE" -d 10.77.0.1 -p udp --dport 1812 -j DNAT --to-destination ${fr}:1812 2>/dev/null || iptables -t nat -A PREROUTING -i "$IFACE" -d 10.77.0.1 -p udp --dport 1812 -j DNAT --to-destination ${fr}:1812 || true
  iptables -t nat -C PREROUTING -i "$IFACE" -d 10.77.0.1 -p udp --dport 1813 -j DNAT --to-destination ${fr}:1813 2>/dev/null || iptables -t nat -A PREROUTING -i "$IFACE" -d 10.77.0.1 -p udp --dport 1813 -j DNAT --to-destination ${fr}:1813 || true
  iptables -t nat -C POSTROUTING -d ${fr} -p udp -m multiport --dports 1812,1813 -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -d ${fr} -p udp -m multiport --dports 1812,1813 -j MASQUERADE || true
}

apply_template_forward() {
  # Let the router's /tool/fetch pull the captive-portal hotspot template files
  # from izandesk-web through the tunnel hub: 10.77.0.1:8080 -> izandesk-web:3000.
  # The web container IP changes when it is recreated, so remove stale DNAT /
  # MASQUERADE rules pointing at any old IP first (same pattern as RADIUS).
  local web rule
  web=$(getent hosts izandesk-web 2>/dev/null | awk '{print $1}' | head -1 || true)
  [ -z "$web" ] && return 0
  while IFS= read -r rule; do
    [ -n "$rule" ] && eval "iptables -t nat ${rule/-A /-D }" 2>/dev/null || true
  done < <(iptables -t nat -S PREROUTING 2>/dev/null | grep -E -- "-d 10\.77\.0\.1/32 -i ${IFACE} -p tcp -m tcp --dport 8080 -j DNAT" | grep -v -- "--to-destination ${web}:3000" || true)
  while IFS= read -r rule; do
    [ -n "$rule" ] && eval "iptables -t nat ${rule/-A /-D }" 2>/dev/null || true
  done < <(iptables -t nat -S POSTROUTING 2>/dev/null | grep -E -- '-d [0-9.]+/32 -p tcp -m tcp --dport 3000 -j MASQUERADE' | grep -v -- "-d ${web}/32" || true)
  iptables -t nat -C PREROUTING -i "$IFACE" -d 10.77.0.1 -p tcp --dport 8080 -j DNAT --to-destination ${web}:3000 2>/dev/null || iptables -t nat -A PREROUTING -i "$IFACE" -d 10.77.0.1 -p tcp --dport 8080 -j DNAT --to-destination ${web}:3000 || true
  iptables -t nat -C POSTROUTING -d ${web} -p tcp --dport 3000 -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -d ${web} -p tcp --dport 3000 -j MASQUERADE || true
}

apply_sni_relay_forward() {
  # Steer unauthenticated hotspot tcp/443 (router DNATs it to 10.77.0.1:8443)
  # into the izandesk SNI relay container. Same self-healing pattern as the
  # RADIUS/template forwards: resolve by name, drop stale rules, re-add.
  local relay rule
  relay=$(getent hosts izandesk-hsproxy 2>/dev/null | awk '{print $1}' | head -1 || true)
  [ -z "$relay" ] && return 0
  while IFS= read -r rule; do
    [ -n "$rule" ] && eval "iptables -t nat ${rule/-A /-D }" 2>/dev/null || true
  done < <(iptables -t nat -S PREROUTING 2>/dev/null | grep -E -- "-d 10\.77\.0\.1/32 -i ${IFACE} -p tcp -m tcp --dport 8443 -j DNAT" | grep -v -- "--to-destination ${relay}:8443" || true)
  while IFS= read -r rule; do
    [ -n "$rule" ] && eval "iptables -t nat ${rule/-A /-D }" 2>/dev/null || true
  done < <(iptables -t nat -S POSTROUTING 2>/dev/null | grep -E -- '-d [0-9.]+/32 -p tcp -m tcp --dport 8443 -j MASQUERADE' | grep -v -- "-d ${relay}/32" || true)
  iptables -t nat -C PREROUTING -i "$IFACE" -d 10.77.0.1 -p tcp --dport 8443 -j DNAT --to-destination ${relay}:8443 2>/dev/null || iptables -t nat -A PREROUTING -i "$IFACE" -d 10.77.0.1 -p tcp --dport 8443 -j DNAT --to-destination ${relay}:8443 || true
  iptables -t nat -C POSTROUTING -d ${relay} -p tcp --dport 8443 -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -d ${relay} -p tcp --dport 8443 -j MASQUERADE || true
  # PMTU insurance: relayed TLS sessions carry the CLIENT's negotiated MSS
  # (wifi ~1460) which exceeds the tunnel MTU (wg0 ~1420). Without clamping,
  # DF-marked large segments black-hole at wg0 — and MASQUERADE hides the
  # source so no ICMP frag-needed ever returns. Clamp both SYN directions to
  # 1360 so every segment fits the tunnel regardless of the DF bit.
  iptables -t mangle -C FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1360 2>/dev/null || iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1360 || true
}

apply_tunnel_nat() {
  # Allow other containers (e.g. API) to reach tunnel peers/OLT mgmt subnets via wg-hub
  iptables -t nat -C POSTROUTING -o "$IFACE" -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -o "$IFACE" -j MASQUERADE || true
}

apply_olt_routes() {
  local routes="/etc/wireguard/olt_routes.txt"
  [ -f "$routes" ] || return 0
  while IFS= read -r cidr; do
    cidr="${cidr%%#*}"; cidr="$(echo "$cidr" | xargs || true)"
    [ -z "$cidr" ] && continue
    ip route replace "$cidr" dev "$IFACE" 2>/dev/null || true
  done < "$routes"
}

apply_conf() {
  if [ ! -f "$CONF" ]; then
    echo "[wg-hub] waiting for config: $CONF"
    return 0
  fi
  echo "[wg-hub] applying $CONF"
  if ip link show "$IFACE" >/dev/null 2>&1; then
    wg syncconf "$IFACE" <(wg-quick strip "$IFACE") 2>/dev/null || { wg-quick down "$IFACE" 2>/dev/null || true; wg-quick up "$IFACE"; }
  else
    wg-quick up "$IFACE" || wg-quick up "$CONF" || true
  fi
  apply_olt_routes || true
  apply_radius_forward || true
  apply_template_forward || true
  apply_sni_relay_forward || true
  apply_tunnel_nat || true
}

mkdir -p /etc/wireguard
apply_conf || true
write_status || true

echo "[wg-hub] watching $CONF for changes and publishing status"
while true; do
  inotifywait -e close_write,create,move,attrib -t 10 /etc/wireguard >/dev/null 2>&1 || true
  sleep 1
  apply_conf || echo "[wg-hub] apply failed"
  apply_olt_routes || true
  apply_radius_forward || true
  apply_template_forward || true
  apply_sni_relay_forward || true
  apply_tunnel_nat || true
  write_status || true
done
