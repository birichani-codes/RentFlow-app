// Keep the legacy production deployment working until the Neon cutover is explicitly configured.
if (process.env.RENTFLOW_MODE === 'multi') {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required in multi-user mode');
  const { start } = await import('./multi-server.js');
  await start();
} else {
  await import('./legacy.js');
}
