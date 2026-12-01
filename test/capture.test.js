const assert = require('node:assert/strict');
const test = require('node:test');
const { z } = require('zod');
const api = require('whistle/bin/api');
const registerCaptureTools = require('../capture-tools');

function setup(request) {
  const tools = {};
  registerCaptureTools((name, description, shape, handler) => {
    tools[name] = (input) => handler(z.object(shape).parse(input));
  }, request, api);
  return tools;
}

function session(id) {
  return {
    id,
    url: 'https://example.test/resource?token=secret&view=full',
    req: { method: 'GET', headers: { authorization: 'secret' }, base64: 'aGVsbG8=' },
    res: { statusCode: 200, headers: { location: '/next?api_key=secret', 'content-type': 'text/plain' } },
    startTime: 1000,
    endTime: 1010,
    rules: { reqHeaders: { raw: 'header rule' } }
  };
}

test('capture list uses the forward cursor and keeps the lookahead record for the next page', async () => {
  const tools = setup(async (path, { body }) => {
    assert.equal(path, 'sessions');
    assert.equal(body.startId, '1000-000');
    assert.equal(body.latest, false);
    assert.equal(body.count, 2);
    assert.deepEqual(body.reqHeader, { name: 'content-type', subValue: 'json' });
    return [session('1000-001'), session('1000-002')];
  });
  const page = await tools.whistle_capture_list({
    cursor: '1000-000',
    latest: true,
    limit: 1,
    requestHeader: { name: 'Content-Type', subValue: 'json' }
  });
  assert.equal(page.nextCursor, '1000-001');
  assert.equal(page.hasMore, true);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].url, 'https://example.test/resource?token=%5Bredacted%5D&view=full');
  assert.equal(page.items[0].durationMs, 10);
  assert.equal(page.items[0].request, undefined);
  assert.equal(page.items[0].response, undefined);
});

test('capture detail selects an exact ID and previews body only when requested', async () => {
  const id = '1000-003';
  const tools = setup(async (path, { query }) => {
    assert.equal(path, 'get-data');
    assert.equal(query.ids, id);
    return { data: { data: { '1000-002': session('1000-002'), [id]: session(id) } } };
  });
  const detail = await tools.whistle_capture_get({ id });
  assert.equal(detail.id, id);
  assert.equal(detail.request.headers.authorization, '[redacted]');
  assert.equal(detail.response.headers.location, '/next?api_key=%5Bredacted%5D');
  assert.equal(detail.request.body, undefined);
  assert.equal(detail.rawRequest, undefined);
  assert.equal(detail.matchedRules, undefined);
  assert.equal(detail.timings.total, 10);
  assert.deepEqual(detail.matchedRuleTypes, ['reqHeaders']);
  const withBody = await tools.whistle_capture_get({
    id, includeBody: true, maxBodyBytes: 3, includeRawHeaders: true, includeMatchedRules: true
  });
  assert.deepEqual(withBody.request.body, { encoding: 'utf8', data: 'hel', bytes: 3, capturedBytes: 5, truncated: true });
  assert.deepEqual(withBody.matchedRules, ['header rule']);
  assert.match(withBody.rawRequest, /^GET https:\/\/example\.test\/resource\?token=%5Bredacted%5D&view=full HTTP\/1\.1\r\n/);
  assert.match(withBody.rawRequest, /authorization: \[redacted\]/i);
  assert.doesNotMatch(withBody.rawRequest, /secret|hello/);
  assert.match(withBody.rawResponse, /^HTTP\/1\.1 200 OK\r\n/);
});

test('frame lists honor direction and bound requested binary previews', async () => {
  const id = '1000-003';
  const tools = setup(async (path, { body }) => {
    assert.equal(path, 'frames');
    assert.equal(body.reqId, id);
    assert.equal(body.from, 'server');
    assert.equal(body.latest, true);
    return [
      { frameId: '1000-004', length: 3, base64: '/wID' },
      { frameId: '1000-005', length: 4, base64: Buffer.from('a好').toString('base64') }
    ];
  });
  const page = await tools.whistle_capture_frames({ id, from: 'server' });
  assert.equal(page.nextCursor, '1000-005');
  assert.equal(page.items[0].from, 'server');
  assert.equal(page.items[0].payload, undefined);
  const withPayload = await tools.whistle_capture_frames({ id, from: 'server', includePayload: true, maxPayloadBytes: 2 });
  assert.deepEqual(withPayload.items[0].payload, {
    encoding: 'base64', data: '/wI=', bytes: 2, capturedBytes: 3, truncated: true
  });
  assert.deepEqual(withPayload.items[1].payload, {
    encoding: 'utf8', data: 'a', bytes: 2, capturedBytes: 4, truncated: true
  });
});
