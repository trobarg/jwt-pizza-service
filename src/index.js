const app = require('./service.js');
const metrics = require('./metrics.js');
const logger = require('./logger.js');

const port = process.argv[2] || 3000;
app.listen(port, () => {
  console.log(`Server started on port ${port}`);
});

metrics.sendMetricsPeriodically(10000);

// Errors outside a request never reach Express's error handler, so log them before the process exits.
process.on('uncaughtException', async (err) => {
  console.error(err);
  await logger.exceptionLogger(err);
  process.exit(1);
});
