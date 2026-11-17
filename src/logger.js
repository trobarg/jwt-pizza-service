const { AsyncLocalStorage } = require('node:async_hooks');
const config = require('./config.js');

// Values of any key matching this are masked before a log leaves the process.
const SENSITIVE_KEY = /password|token|jwt|apikey|secret|authorization/i;
const MASK = '*****';

// Holds the current request so DB and factory logs can name the user without passing req through every call.
const requestContext = new AsyncLocalStorage();

// Loki drops lines whose timestamp and content both match an earlier line, so keep timestamps unique.
let lastTimestamp = 0n;

// Express middleware that logs every response and makes the request visible to the other loggers.
function httpLogger(req, res, next) {
  const send = res.send;
  res.send = (resBody) => {
    log(statusToLogLevel(res.statusCode), 'http', {
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      authorized: !!req.headers.authorization,
      userId: req.user?.id,
      reqBody: JSON.stringify(req.body),
      resBody: typeof resBody === 'string' ? resBody : JSON.stringify(resBody),
    });
    // res.json() and res.send(object) call send again, so restore it to log each response once.
    res.send = send;
    return res.send(resBody);
  };
  requestContext.run(req, next);
}

// Called with every SQL statement. Parameter values are left out since they include password hashes and tokens.
function dbLogger(sql) {
  log('info', 'db', { userId: currentUserId(), sql });
}

// Called once per order sent to the pizza factory.
function factoryLogger(reqBody, res, resBody) {
  log(res.ok ? 'info' : 'error', 'factory', {
    userId: currentUserId(),
    statusCode: res.status,
    reqBody: JSON.stringify(reqBody),
    resBody: JSON.stringify(resBody),
  });
}

// Called for errors that reach Express's default handler and for errors that crash the process.
function exceptionLogger(err) {
  const statusCode = err.statusCode ?? 500;
  return log(statusToLogLevel(statusCode), 'exception', { userId: currentUserId(), statusCode, message: err.message, stack: err.stack });
}

function log(level, type, logData) {
  const labels = { component: config.logging?.source, level, type };
  const values = [nowString(), JSON.stringify(sanitize(logData))];
  return sendLogToGrafana({ streams: [{ stream: labels, values: [values] }] });
}

function currentUserId() {
  return requestContext.getStore()?.user?.id;
}

function statusToLogLevel(statusCode) {
  if (statusCode >= 500) return 'error';
  if (statusCode >= 400) return 'warn';
  return 'info';
}

function nowString() {
  const now = BigInt(Date.now()) * 1000000n;
  lastTimestamp = now > lastTimestamp ? now : lastTimestamp + 1n;
  return lastTimestamp.toString();
}

// Masks sensitive keys at any depth, including inside strings that hold JSON (such as request and response bodies).
function sanitize(value) {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed !== null && typeof parsed === 'object' ? JSON.stringify(sanitize(parsed)) : value;
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) {
    return value.map(sanitize);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, SENSITIVE_KEY.test(key) ? MASK : sanitize(v)]));
  }
  return value;
}

async function sendLogToGrafana(event) {
  const { endpointUrl, accountId, apiKey } = config.logging ?? {};
  if (!endpointUrl) {
    return;
  }
  try {
    const res = await fetch(endpointUrl, {
      method: 'POST',
      body: JSON.stringify(event),
      headers: { Authorization: `Bearer ${accountId}:${apiKey}`, 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      console.error(`Failed to send log to Grafana: HTTP ${res.status}`);
    }
  } catch (error) {
    console.error('Error sending log to Grafana:', error.message);
  }
}

module.exports = { httpLogger, dbLogger, factoryLogger, exceptionLogger, log, sanitize };
