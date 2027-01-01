# Security incident: public PII/history purge

## What happened
- `summary-hotspot.txt` (real subscriber phone numbers, names, MACs, private IPs, session/traffic, router identity) and `peakhour traffic.pdf` (internal OLT/NMS identifiers) were tracked in the public GitHub repo `sarifulshikder/izandesk`.
- The files were removed from tracking on this branch, but **git history and existing GitHub clones/forks/caches may still contain them** until history is rewritten and caches are purged.

## Immediate containment (done in code)
- Files removed from tracking; `.gitignore` blocks `summary-hotspot.txt`, `peakhour traffic.pdf`, `*.local-export.*`.
- Do **not** re-add operational exports/dumps. Keep backups encrypted/off-host (`BACKUP_ENCRYPTION_PASSPHRASE`, `BACKUP_OFFSITE_DIR`).

## Required manual remediation (owner action)
1. **Rotate/assess exposed data**: treat subscriber phone/MAC/IP/router identifiers as exposed. Rotate any credentials that were ever stored alongside this data (none found in git history, but verify).
2. **Rewrite history** (coordinate; force-push rewrites clones):
   ```bash
   git clone --mirror https://github.com/sarifulshikder/izandesk.git izandesk-mirror.git
   cd izandesk-mirror.git
   git filter-repo --path summary-hotspot.txt --path "peakhour traffic.pdf" --invert-paths
   git push --force --all
   git push --force --tags
   ```
3. **Purge GitHub caches**: contact GitHub Support to purge cached views/refs of the removed sensitive data; review forks.
4. **Verify**:
   ```bash
   git log --all --name-only | grep -E 'summary-hotspot|peakhour traffic' || echo "clean"
   ```
5. **Prevent recurrence**: enable GitHub secret scanning/push protection; add a pre-commit/CI check blocking `*.sql/*.dump/*.csv` exports and known PII report names; review before committing any operational report.

## Related hardening (this audit)
- Disable demo accounts (`DISABLE_DEMO_ACCOUNTS=true`) and provision a real bootstrap SUPER_ADMIN.
- Enable MFA (at least SUPER_ADMIN), require strong `JWT_SECRET`/encryption keys, set `TRUST_PROXY` correctly behind ingress.
