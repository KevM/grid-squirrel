import './bootstrap-env';

async function main() {
    const args = process.argv.slice(2);
    const batchArg = args.find(arg => arg.startsWith('--batch-size='));
    const batchSize = batchArg ? Number(batchArg.split('=')[1]) : 100;
    if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error('--batch-size must be a positive integer');
    const { pool } = await import('../src/lib/db');
    const { backfillTrmnlTokens } = await import('../src/features/trmnl/server/trmnl-token-backfill');
    try {
        console.log(await backfillTrmnlTokens(pool, { batchSize, dryRun: args.includes('--dry-run') }));
    } finally { await pool.end(); }
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
