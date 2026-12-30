
import { config } from "./config.js";
import { connectDb } from "./db.js";
import { createApp } from "./app.js";
import { backfillMockQuestionSources, backfillSeen, backfillStemKeys, backfillWesternDigits, startDailyMockScheduler } from "./jobs.js";
import { failStaleJobs } from "./pyq/discovery.js";
import { startCurrentAffairsScheduler } from "./current-affairs.js";

const app = createApp();

await connectDb();
startDailyMockScheduler();
startCurrentAffairsScheduler();
void backfillStemKeys()
  .then((count) => count && console.log(`Backfilled stemKey on ${count} questions.`))
  .catch((error) => console.warn(`stemKey backfill failed: ${error?.message || error}`));
void backfillWesternDigits()
  .then((count) => count && console.log(`Changed Tamil digits to 0-9 in ${count} questions.`))
  .catch((error) => console.warn(`Digit backfill failed: ${error?.message || error}`));
// Discovery jobs cannot survive a restart: close any left "running".
void failStaleJobs(true)
  .then((count) => count && console.log(`Marked ${count} interrupted PYQ discovery job(s) as failed.`))
  .catch((error) => console.warn(`PYQ job cleanup failed: ${error?.message || error}`));
void backfillSeen()
  .then((count) => count && console.log(`Recorded ${count} previously shown questions so the shared pool never repeats them.`))
  .catch((error) => console.warn(`Seen backfill failed: ${error?.message || error}`));
void backfillMockQuestionSources()
  .then((count) => count && console.log(`Marked ${count} questions as daily-mock questions.`))
  .catch((error) => console.warn(`Mock question source backfill failed: ${error?.message || error}`));

app.listen(config.port, "0.0.0.0", () => {
  console.log(`ArivuVazhi API listening on port ${config.port}`);
});

// Render's free plan sleeps after 15 minutes without outside requests; the first request after
// that waits ~50 s. A ping to our own public URL comes back in through Render, so it stays awake.
if (config.keepAwake && config.publicApiUrl.startsWith("https://")) {
  const url = `${config.publicApiUrl}/api/v1/health`;
  setInterval(() => {
    fetch(url, { signal: AbortSignal.timeout(20_000) }).catch((error) => console.warn(`Keep-awake ping failed: ${error?.message || error}`));
  }, 10 * 60 * 1000).unref();
  console.log("Keep-awake ping every 10 minutes is on.");
}
