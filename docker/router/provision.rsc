# IzanDesk RouterOS container — PILOT provisioning (isolated, no cutover)
# Apply after loading the image tar to /disk1/izan-router.tar.gz.
# Replace every <...> placeholder with a generated secret (alphanumeric only).
# Pilot network: 172.27.0.0/24 (bridge izan-br), container at 172.27.0.2.
# Management access only: hub (10.77.0.1) via WireGuard -> dstnat 18080.

/interface veth add name=veth-izan address=172.27.0.2/24 gateway=172.27.0.1
/interface bridge add name=izan-br
/interface bridge port add bridge=izan-br interface=veth-izan
/ip address add address=172.27.0.1/24 interface=izan-br

/container envs add name=IZAN_ROUTER key=JWT_SECRET value=<GENERATE_48_ALNUM>
/container envs add name=IZAN_ROUTER key=POSTGRES_USER value=izandesk_user
/container envs add name=IZAN_ROUTER key=POSTGRES_PASSWORD value=<GENERATE_ALNUM>
/container envs add name=IZAN_ROUTER key=POSTGRES_DB value=izandesk
/container envs add name=IZAN_ROUTER key=DB_HOST value=127.0.0.1
/container envs add name=IZAN_ROUTER key=DB_PORT value=5432
/container envs add name=IZAN_ROUTER key=DB_USER value=izandesk_user
/container envs add name=IZAN_ROUTER key=DB_NAME value=izandesk
/container envs add name=IZAN_ROUTER key=DB_PASSWORD value=<SAME_AS_POSTGRES_PASSWORD>
/container envs add name=IZAN_ROUTER key=REDIS_HOST value=127.0.0.1
/container envs add name=IZAN_ROUTER key=REDIS_PORT value=6379
/container envs add name=IZAN_ROUTER key=NODE_ENV value=production
/container envs add name=IZAN_ROUTER key=MIGRATE_ON_START value=true
/container envs add name=IZAN_ROUTER key=TZ value=Asia/Dhaka
/container envs add name=IZAN_ROUTER key=PUBLIC_BASE_URL value=http://172.27.0.2
/container envs add name=IZAN_ROUTER key=BOOTSTRAP_ADMIN_EMAIL value=admin@izandesk.local
/container envs add name=IZAN_ROUTER key=BOOTSTRAP_ADMIN_PASSWORD_HASH value=<BCRYPT_HASH>
/container envs add name=IZAN_ROUTER key=SECURITY_STRICT_MODE value=false
# No WireGuard/docker-socket features inside the container version (appliance
# runs router-local; OLT docker-exec fallbacks stay off).
/container envs add name=IZAN_ROUTER key=OLT_ALLOW_DOCKER_EXEC value=false

# Import image tar -> create container (NOT start-on-boot until pilot passes)
/container add file=/disk1/izan-router.tar.gz name=izandesk-router interface=veth-izan envlist=IZAN_ROUTER root-dir=/disk1/izan-router logging=yes start-on-boot=no

# Pilot egress only (container can resolve/fetch if needed). NO management
# DNAT from 10.77.0.1 — that is the live WG hub address on the server side.
/ip firewall nat add chain=srcnat src-address=172.27.0.0/24 action=masquerade comment=IZAN-PILOT-egress

# Do NOT start-on-boot until validated. Start manually for pilot:
# /container start [find name=izandesk-router]
# Verify (router-local):
# /tool/fetch url=http://172.27.0.2/hotspot-login output=user
# /system/resource/print
# /container/print detail
# /log print where topics~"container"
