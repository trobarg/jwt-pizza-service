const { app, request } = require('./testHelpers');
const version = require('./version.json');

test('root', async () => {
  const res = await request(app).get('/');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ message: 'welcome to JWT Pizza', version: version.version });
});

test('docs', async () => {
  const res = await request(app).get('/api/docs');
  expect(res.status).toBe(200);
  expect(res.body.version).toBe(version.version);
  expect(res.body.endpoints.length).toBeGreaterThan(0);
  // The DB host must not be exposed in the public docs response.
  expect(res.body.config).toEqual({ factory: expect.any(String) });
  expect(res.body.config.db).toBeUndefined();
});

test('unknown endpoint', async () => {
  const res = await request(app).get('/api/nope');
  expect(res.status).toBe(404);
  expect(res.body.message).toBe('unknown endpoint');
});

test('cors reflects an allowed origin', async () => {
  const res = await request(app).get('/').set('Origin', 'https://pizza.trobarg329.click');
  expect(res.headers['access-control-allow-origin']).toBe('https://pizza.trobarg329.click');
  expect(res.headers['access-control-allow-credentials']).toBe('true');
});

test('cors does not reflect a disallowed origin', async () => {
  const res = await request(app).get('/').set('Origin', 'http://evil.example.com');
  expect(res.headers['access-control-allow-origin']).toBeUndefined();
  expect(res.headers['access-control-allow-credentials']).toBeUndefined();
});
