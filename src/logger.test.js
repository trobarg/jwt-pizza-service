jest.mock('./config.js', () => ({
  ...jest.requireActual('./config.js'),
  logging: { source: 'jwt-pizza-service-test', endpointUrl: 'https://grafana.test/loki/api/v1/push', accountId: '1234', apiKey: 'glc_test' },
}));

const { app, request, randomName, registerUser, createAdminUser, auth } = require('./testHelpers');
const config = require('./config.js');
const logger = require('./logger.js');

// Every log event sent to Grafana, flattened into its labels plus its parsed log line.
let logs;

beforeEach(() => {
  logs = [];
  jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
    if (url === config.logging.endpointUrl) {
      const { stream, values } = JSON.parse(options.body).streams[0];
      logs.push({ ...stream, timestamp: values[0][0], ...JSON.parse(values[0][1]) });
      return { ok: true };
    }
    return { ok: true, status: 200, json: async () => ({ reportUrl: 'http://factory/report', jwt: 'a.b.c' }) };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

function findLog(type, match) {
  return logs.find((l) => l.type === type && Object.entries(match).every(([key, value]) => (value instanceof RegExp ? value.test(l[key]) : l[key] === value)));
}

test('logs http requests without passwords or tokens', async () => {
  const user = await registerUser();

  const log = findLog('http', { method: 'POST', path: '/api/auth' });
  expect(log).toMatchObject({ component: 'jwt-pizza-service-test', level: 'info', statusCode: 200, authorized: false });
  expect(JSON.parse(log.reqBody)).toEqual({ name: user.name, email: user.email, password: '*****' });
  expect(JSON.parse(log.resBody)).toMatchObject({ user: { id: user.id, email: user.email }, token: '*****' });
  expect(JSON.stringify(logs)).not.toContain(user.token.split('.')[2]);
});

test('logs the authenticated user on http and db requests', async () => {
  const user = await registerUser();
  await request(app).get('/api/order').set(auth(user.token));

  expect(findLog('http', { method: 'GET', path: '/api/order' })).toMatchObject({ authorized: true, userId: user.id, statusCode: 200 });
  expect(findLog('db', { sql: /FROM dinerOrder/ })).toMatchObject({ level: 'info', userId: user.id });
});

test('logs http errors as warnings', async () => {
  await request(app).get('/api/order').set(auth('not.a.token'));
  expect(findLog('http', { path: '/api/order' })).toMatchObject({ level: 'warn', statusCode: 401, authorized: true });
});

test('logs factory requests', async () => {
  const admin = await createAdminUser();
  const diner = await registerUser();
  const item = { title: randomName(), description: 'test pizza', image: 'pizza9.png', price: 0.0001 };
  const menuItem = (await request(app).put('/api/order/menu').set(auth(admin.token)).send(item)).body.find((m) => m.title === item.title);
  const franchise = (await request(app).post('/api/franchise').set(auth(admin.token)).send({ name: randomName(), admins: [] })).body;
  const store = (await request(app).post(`/api/franchise/${franchise.id}/store`).set(auth(admin.token)).send({ name: randomName() })).body;

  const order = { franchiseId: franchise.id, storeId: store.id, items: [{ menuId: menuItem.id, description: menuItem.title, price: menuItem.price }] };
  await request(app).post('/api/order').set(auth(diner.token)).send(order);

  const log = findLog('factory', {});
  expect(log).toMatchObject({ level: 'info', statusCode: 200, userId: diner.id });
  expect(JSON.parse(log.reqBody)).toMatchObject({ diner: { id: diner.id, email: diner.email }, order });
  expect(JSON.parse(log.resBody)).toEqual({ reportUrl: 'http://factory/report', jwt: '*****' });
});

test('logs failed factory requests as errors', () => {
  logger.factoryLogger({ order: {} }, { ok: false, status: 500 }, { message: 'too many pizzas' });
  expect(findLog('factory', {})).toMatchObject({ level: 'error', statusCode: 500 });
});

test('logs unhandled exceptions', async () => {
  const user = await registerUser();
  const res = await request(app).get('/api/order?page=oops').set(auth(user.token));
  expect(res.status).toBe(500);

  const log = findLog('exception', {});
  expect(log).toMatchObject({ level: 'error', statusCode: 500, userId: user.id, message: res.body.message });
  expect(log.stack).toEqual(expect.any(String));
});

test('masks sensitive keys at any depth', () => {
  const sanitized = logger.sanitize({ a: [{ password: 'x', b: '{"apiKey":"y","c":1}' }], Authorization: 'Bearer z', name: 'ok', n: null });
  expect(sanitized).toEqual({ a: [{ password: '*****', b: '{"apiKey":"*****","c":1}' }], Authorization: '*****', name: 'ok', n: null });
});

test('sends logs to grafana with credentials and unique timestamps', async () => {
  await logger.log('info', 'test', { hello: 'world' });
  await logger.log('info', 'test', { hello: 'world' });

  const [url, options] = global.fetch.mock.calls[0];
  expect(url).toBe('https://grafana.test/loki/api/v1/push');
  expect(options.headers.Authorization).toBe('Bearer 1234:glc_test');
  expect(logs[0]).toMatchObject({ component: 'jwt-pizza-service-test', level: 'info', type: 'test', hello: 'world' });
  expect(BigInt(logs[1].timestamp)).toBeGreaterThan(BigInt(logs[0].timestamp));
});

test('reports grafana failures without throwing', async () => {
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
  global.fetch.mockResolvedValueOnce({ ok: false, status: 401 }).mockRejectedValueOnce(new Error('network down'));

  await logger.log('info', 'test', {});
  await logger.log('info', 'test', {});

  expect(errorLog).toHaveBeenCalledWith('Failed to send log to Grafana: HTTP 401');
  expect(errorLog).toHaveBeenCalledWith('Error sending log to Grafana:', 'network down');
});

test('does not send without a logging endpoint', async () => {
  const saved = config.logging;
  config.logging = { source: 'jwt-pizza-service-test' };
  try {
    await logger.log('info', 'test', {});
    expect(global.fetch).not.toHaveBeenCalled();
  } finally {
    config.logging = saved;
  }
});
