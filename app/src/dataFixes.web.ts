// The hosted build used to skip the repair pass, so a synced budget rendered
// differently in a browser than in the desktop app. The fixes are idempotent and
// recorded in `meta.dataFixes`, so both builds now run the same corrections and a
// budget saved by one reads the same in the other.
//
// The hosted build aliases './dataFixes' to this file, so that specifier here would
// resolve back to this module (a circular re-export). '../src/dataFixes' names the
// same module without matching the alias.
export { applyDataFixes } from '../src/dataFixes';
