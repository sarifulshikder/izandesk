import { execFileSync } from 'child_process';

/** Direct DB purge for throwaway fixtures whose payment history makes the
 *  normal subscriber DELETE API keep the row. The script only accepts
 *  SC-E2E-* / SC-WH-* codes. */
export function purgeDisposableSubscriber(code: string): void {
  execFileSync('bash', ['scripts/cleanup-e2e-fixtures.sh', code], { stdio: 'pipe' });
}
