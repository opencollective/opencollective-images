/**
 * Sentry instrumentation. Must be the very first import of the server so the SDK can
 * instrument the modules loaded afterwards (http, Express...). Errors reaching Express with a 5xx
 * (or no) status are captured automatically by the SDK's Express integration.
 * See https://docs.sentry.io/platforms/javascript/guides/express/
 */
import './env';

import * as Sentry from '@sentry/node';

import { getTracesSampleRate, isSentryEnabled } from './lib/sentry';
import { logger } from './logger';

const enabled = isSentryEnabled();
const environment = process.env.SENTRY_ENVIRONMENT || process.env.OC_ENV;
const tracesSampleRate = getTracesSampleRate();

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  enabled,
  environment,
  // Tracing is off unless SENTRY_TRACES_SAMPLE_RATE is set: a rate of 0 would still create spans and
  // add `sentry-trace`/`baggage` headers to outgoing requests
  tracesSampleRate: tracesSampleRate > 0 ? tracesSampleRate : undefined,
  // Headers and query params that look sensitive (auth, token, secret, key...) are always filtered
  // by the SDK. Images are public, so there's no need for user info (IP) or cookies either.
  dataCollection: { userInfo: false, cookies: false },
});

if (enabled) {
  logger.info(`Sentry initialized (environment: ${environment})`);
}
