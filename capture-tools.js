const { z } = require('zod');

const readOnly = { readOnlyHint: true, openWorldHint: false };
const captureId = z.string().min(1).max(128).regex(/^[\w.-]+$/)
  .refine((id) => !Object.hasOwn(Object.prototype, id), 'Invalid capture ID.');
const pagination = {
  cursor: captureId.optional().describe('Start after this ID. Forward pagination uses nextCursor from the previous result.'),
  startTime: z.number().int().positive().optional().describe('Start at this Unix time in milliseconds.'),
  limit: z.number().int().min(1).max(50).default(20),
  latest: z.boolean().optional().describe('Choose the newest matching entries without a cursor. Defaults to true when startTime is absent.')
};
const headerFilter = z.object({
  name: z.string().trim().min(1).max(128),
  subValue: z.string().max(256).optional()
});
const statusCode = z.number().int().min(100).max(599);
const method = z.string().trim().min(1).max(32);
const previewBytes = z.number().int().min(1).max(16384).default(4096);
const SECRET_NAME = /authorization|cookie|token|secret|password|passwd|api[-_]?key|credential|session[-_]?id|^x-(?:auth|csrf|xsrf)/i;
const REDACTED = '[redacted]';

function redactUrl(value) {
  if (typeof value !== 'string') {
    return value;
  }
  let url;
  try {
    url = new URL(value, 'http://whistle.invalid');
  } catch {
    return value.slice(0, 4096);
  }
  let changed = Boolean(url.username || url.password);
  url.username = url.password = '';
  for (const name of new Set(url.searchParams.keys())) {
    if (SECRET_NAME.test(name)) {
      url.searchParams.set(name, REDACTED);
      changed = true;
    }
  }
  if (!changed) {
    return value.slice(0, 4096);
  }
  if (value.startsWith('//')) {
    return url.href.slice(url.protocol.length, 4096 + url.protocol.length);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    return url.href.slice(0, 4096);
  }
  return (value.split(/[?#]/, 1)[0] + url.search + url.hash).slice(0, 4096);
}

function redactHeaders(headers) {
  return Object.fromEntries(Object.entries(headers || {}).map(([name, value]) => {
    if (SECRET_NAME.test(name)) {
      return [name, REDACTED];
    }
    return [name, /^(location|referer)$/i.test(name) ? redactUrl(value) : value];
  }));
}

function normalizeHeader(filter) {
  return filter && { name: filter.name.toLowerCase(), subValue: filter.subValue };
}

async function getPage(request, path, options, filters, idKey, format) {
  const { cursor, startTime, limit, latest } = options;
  const newest = !cursor && (latest ?? !startTime);
  const rows = await request(path, { body: {
    ...filters,
    startId: cursor,
    startTime,
    latest: newest,
    count: newest ? limit : limit + 1
  } });
  const displayed = rows.slice(0, limit);
  return {
    items: displayed.map(format),
    nextCursor: displayed.at(-1)?.[idKey] ?? cursor ?? null,
    hasMore: !newest && rows.length > limit
  };
}

function summarizeSession(session) {
  const req = session.req || {};
  const res = session.res || {};
  return {
    id: session.id,
    url: redactUrl(session.url),
    method: req.method,
    statusCode: res.statusCode,
    startTime: session.startTime,
    durationMs: session.endTime ? session.endTime - session.startTime : undefined,
    finished: Boolean(session.endTime),
    error: Boolean(session.reqError || session.resError || session.captureError),
    responseBytes: res.size,
    responseType: res.headers?.['content-type']
  };
}

function preview(data, maxBytes, expectedBytes, getText) {
  const bytes = data.subarray(0, maxBytes);
  const truncated = Math.max(data.length, expectedBytes || 0) > bytes.length;
  let encoding = 'utf8';
  let content;
  try {
    const validText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(bytes, { stream: truncated });
    content = getText(bytes.subarray(0, Buffer.byteLength(validText)), 'utf8');
  } catch {
    encoding = 'base64';
    content = bytes.toString('base64');
  }
  return {
    encoding,
    data: content,
    bytes: bytes.length,
    capturedBytes: data.length,
    truncated
  };
}

function describeMessage(part, includeBody, maxBodyBytes, getText) {
  part = part || {};
  const result = {
    headers: redactHeaders(part.headers),
    bytes: part.size
  };
  if (includeBody) {
    const data = part.base64 ? Buffer.from(part.base64, 'base64') : Buffer.from(part.body || '');
    const expected = part.unzipSize ?? (part.headers?.['content-encoding'] ? undefined : part.size);
    result.body = preview(data, maxBodyBytes, expected, getText);
  }
  return result;
}

function describeFrame(frame, includePayload, maxPayloadBytes, getText) {
  return {
    id: frame.frameId,
    from: frame.isClient ? 'client' : 'server',
    opcode: frame.opcode,
    bytes: frame.length,
    closed: frame.closed,
    error: frame.err,
    ignored: frame.ignore,
    payload: includePayload ? preview(Buffer.from(frame.base64 || '', 'base64'),
      maxPayloadBytes, frame.unzipLen ?? frame.length, getText) : undefined
  };
}

module.exports = function registerCaptureTools(register, request, { utils }) {
  register('whistle_capture_list', 'List summaries of cached HTTP, WebSocket, and tunnel sessions. Filter by URL, headers, method, status, or resource type.', {
    ...pagination,
    url: z.string().trim().min(1).max(2048).optional().describe('Case-insensitive substring of the URL.'),
    method: z.union([method, z.array(method).min(1).max(16)]).optional(),
    statusCode: z.union([statusCode, z.array(statusCode).min(1).max(16)]).optional(),
    type: z.enum(['json', 'html', 'css', 'js', 'font', 'img', 'media', 'ws', 'sse', 'tunnel', 'wasm',
      'mock', 'rules', 'import', 'composer', 'error', 'captureError']).optional(),
    requestHeader: headerFilter.optional(),
    responseHeader: headerFilter.optional()
  }, (options) => getPage(request, 'sessions', options, {
    subUrl: options.url,
    method: options.method,
    statusCode: options.statusCode,
    type: options.type,
    reqHeader: normalizeHeader(options.requestHeader),
    resHeader: normalizeHeader(options.responseHeader)
  }, 'id', summarizeSession), readOnly);

  register('whistle_capture_get', 'Read headers, timing durations, and matched rule types for one cached session.', {
    id: captureId,
    includeBody: z.boolean().default(false).describe('Include bounded previews of the request and response bodies.'),
    maxBodyBytes: previewBytes,
    includeRawHeaders: z.boolean().default(false).describe('Include HTTP start lines and redacted headers formatted as text.'),
    includeMatchedRules: z.boolean().default(false).describe('Include the text of matching Whistle rules, which may contain sensitive values.')
  }, async ({ id, includeBody, maxBodyBytes, includeRawHeaders, includeMatchedRules }) => {
    const { data } = await request('get-data', { query: { ids: id, startTime: '-1', startSvrLogTime: '-3' } });
    const session = data?.data && Object.hasOwn(data.data, id) && data.data[id];
    if (!session) {
      throw new Error('Capture session was not found in the Whistle cache.');
    }
    const requestInfo = describeMessage(session.req, includeBody, maxBodyBytes, utils.getText);
    const responseInfo = describeMessage(session.res, includeBody, maxBodyBytes, utils.getText);
    const result = {
      ...summarizeSession(session),
      httpVersion: session.req?.httpVersion,
      timings: utils.getTimings(session),
      matchedRuleTypes: Object.keys(session.rules || {}),
      request: requestInfo,
      response: responseInfo
    };
    if (includeMatchedRules) {
      result.matchedRules = utils.getRules({ rules: session.rules || {} });
    }
    if (includeRawHeaders) {
      const redacted = {
        url: result.url,
        req: { method: result.method, httpVersion: result.httpVersion, headers: requestInfo.headers },
        res: { statusCode: result.statusCode, statusMessage: session.res?.statusMessage, headers: responseInfo.headers }
      };
      result.rawRequest = utils.getRawReq(redacted);
      result.rawResponse = utils.getRawRes(redacted);
    }
    return result;
  }, readOnly);

  register('whistle_capture_frames', 'List cached WebSocket or TCP frames for a session. Payload previews require an explicit request.', {
    id: captureId,
    ...pagination,
    from: z.enum(['client', 'server']).optional(),
    includePayload: z.boolean().default(false),
    maxPayloadBytes: previewBytes
  }, (options) => getPage(request, 'frames', options, { reqId: options.id, from: options.from }, 'frameId',
    (frame) => describeFrame(frame, options.includePayload, options.maxPayloadBytes, utils.getText)), readOnly);
};
