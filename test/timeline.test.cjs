// TIMELINE_TEST_PORT=27017 node --import tsx --test test/timeline.test.cjs
const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const { ObjectId } = require('mongodb');

const port = process.env.TIMELINE_TEST_PORT;

test('channel history over HTTP', { skip: !port }, async (t) => {
  const database = 'timeline_test_' + new ObjectId();
  process.env.CONFIG_BASE64 = Buffer.from(
    JSON.stringify({
      API: { PORT: 0, GOOGLE_CALLBACK_HOST: 'http://localhost' },
      GOOGLE_OAUTH: { CLIENT_ID: 'test', CLIENT_SECRET: 'test' },
      SERVICES: [],
      JWT: { SECRET: 'test' },
      DB_URI: `mongodb://127.0.0.1:${port}/${database}`,
    }),
  ).toString('base64');
  const { app } = require('../src/app.ts');
  const { connectMongoDriver } = require('../src/mongo.ts');
  const client = await connectMongoDriver();
  const db = client.db(database);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    await db.dropDatabase();
    await client.close();
  });
  await once(server, 'listening');
  await require('../src/migrations/migration_12.ts').up(db);

  async function get(query = {}, status = 200, token = '') {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/v1/timeline?${new URLSearchParams(query)}`,
      { headers: { token } },
    );
    assert.equal(response.status, status);
    return response.json();
  }

  assert.equal((await get()).channel, null);
  await db.collection('channels').insertMany([
    { name: 'main', type: 'PUBLIC' },
    { name: 'archive', type: 'PUBLIC' },
    { name: 'private', type: 'PRIVATE' },
  ]);
  await db.collection('users').insertMany([
    { token: 'admin', isAdmin: true },
    { token: 'member', isAdmin: false },
  ]);
  const location = { city: 'Oslo', country: 'Norway' };
  await db.collection('ips').insertOne({
    ip: '192.0.2.1',
    api: { status: 'success', ...location, lat: 59, lon: 10 },
  });
  const now = new Date();
  const session = {
    channel: 'main',
    app: 'live',
    protocol: 'rtmp',
    server: 'local',
    connectCreated: new Date(now - 60000),
    connectUpdated: now,
    originUpdatedAt: now,
    ip: '192.0.2.1',
    connectId: 'private-value',
  };
  await db.collection('services').insertOne({
    protocol: 'rtmp',
    origin: 'local',
    originUpdatedAt: now,
  });
  for (const name of ['streams', 'subscribers']) {
    await db.collection(name).insertMany([
      { ...session },
      { ...session, channel: 'private' },
      ...Array.from({ length: 65 }, () => ({
        ...session,
        app: 'archive',
        originUpdatedAt: new Date(now - 1),
      })),
    ]);
  }

  const first = await get();
  assert.equal(first.channel, 'main');
  assert.deepEqual(first.channels, ['archive', 'main']);
  assert.equal(first.current.viewers, 1);
  assert.equal(first.current.streams.length, 1);
  assert.equal(first.events.length, 60);
  const member = await get({ channel: 'main' }, 200, 'member');
  assert.ok(member.events.every((e) => !('location' in e)));
  const adminPage = await get(
    { channel: 'main', cursor: first.nextCursor },
    200,
    'admin',
  );
  assert.deepEqual(adminPage.events[0].location, location);
  assert.ok(adminPage.events.some((e) => e.type === 'appStopped'));
  assert.ok(
    adminPage.events
      .filter((e) => e.type === 'appStopped')
      .every((e) => !('location' in e)),
  );
  assert.doesNotMatch(JSON.stringify(adminPage), /192\.0\.2\.1|viewerIp/);
  assert.equal((await get({ channel: 'archive' })).events.length, 0);
  await get({ channel: 'private' }, 404);
  await get({ channel: 'private', cursor: first.nextCursor }, 404);
  await get({ channel: 'main', cursor: 'bad' }, 400);
  const admin = await get({ channel: 'private' }, 200, 'admin');
  assert.deepEqual(
    admin.events.map((e) => e.type),
    ['viewerJoined', 'appStarted'],
  );
  assert.deepEqual(admin.events[0].location, location);
  assert.ok(!('location' in admin.events[1]));
  assert.doesNotMatch(JSON.stringify(admin), /192\.0\.2\.1|viewerIp/);

  const events = [...first.events];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await get({ channel: 'main', cursor });
    assert.ok(page.events.length && page.events.length <= 60);
    assert.notEqual(page.nextCursor, cursor);
    events.push(...page.events);
    cursor = page.nextCursor;
  }
  assert.equal(events.length, 262);
  assert.equal(new Set(events.map((e) => e.type + e.id)).size, events.length);
  assert.equal(events.filter((e) => e.type === 'viewerLeft').length, 65);
  assert.equal(events.filter((e) => e.type === 'appStopped').length, 65);
  assert.ok(events.every((e, i) => !i || e.time <= events[i - 1].time));
  assert.doesNotMatch(JSON.stringify(events), /192\.0\.2\.1|private-value/);
  assert.ok(events.every((e) => !('location' in e)));

  await db.collection('ips').deleteMany({});
  await db.collection('services').deleteMany({});
  const offline = await get();
  assert.equal(offline.current.viewers, 0);
  assert.deepEqual(offline.current.streams, []);
  const missing = await get({ channel: 'private' }, 200, 'admin');
  assert.equal(missing.events.length, 4);
  assert.equal(missing.events[0].location, null);
});
