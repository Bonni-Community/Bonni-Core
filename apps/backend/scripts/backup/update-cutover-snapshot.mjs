#!/usr/bin/env node
// Old single-database dump/drop/recreate must never bypass the host cohort
// coordinator. UpdateRunner dispatches the same request/workflow IDs through
// the fixed restore-helper under its existing private lock.
console.error('CUTOVER_COHORT_HELPER_REQUIRED: Mit dem vorhandenen Update-Runner fortsetzen; kein direkter Ein-Datenbank-Restore.');
process.exitCode=64;
