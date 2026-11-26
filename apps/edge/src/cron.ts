/**
 * Scheduled maintenance (Cron Trigger, nightly):
 *  - Reconciliation: any subscription not synced from Stripe in ~20h is
 *    re-read and re-written, repairing anything a lost webhook missed.
 *  - Cleanup: verification tokens older than 7 days are deleted.
 *
 * Releases do NOT depend on this job — chapter visibility is computed from
 * publish_at at read time.
 */
import type { AppDeps } from "./app";
import { BillingSync } from "./billing/sync";

export interface CronReport {
  reconciled: number;
  failed: number;
  tokensPurged: boolean;
}

export async function runScheduled(deps: AppDeps, limit = 200): Promise<CronReport> {
  const report: CronReport = { reconciled: 0, failed: 0, tokensPurged: false };
  const { repo, billing } = deps;
  if (!repo) return report;
  const now = deps.now().getTime();

  if (billing) {
    const ids = await repo.listSubscriptionsToReconcile(
      billing.livemode, new Date(now - 20 * 60 * 60 * 1000).toISOString(), limit);
    const sync = new BillingSync({ repo, billing, now: deps.now });
    for (const id of ids) {
      try {
        await sync.syncSubscriptionById(id);
        report.reconciled++;
      } catch (e) {
        report.failed++;
        console.error(`reconcile ${id} failed`, e);
      }
    }
  }

  await repo.purgeVerificationTokens(new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString());
  report.tokensPurged = true;
  return report;
}
