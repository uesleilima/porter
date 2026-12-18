const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, fakeProps } = require('./load');

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const MIN = 60 * 1000;
const b64url = (text) => Buffer.from(text).toString('base64url');

const message = (id, {
  from = 'Shop <billing@example.com>', subject = 'Invoice', plain = 'Amount due.', html = '',
  age = MIN, labelIds = ['INBOX'], headers = [],
} = {}) => ({
  id,
  threadId: 't_' + id,
  internalDate: String(Date.now() - age),
  labelIds,
  payload: {
    mimeType: 'multipart/alternative',
    headers: [
      { name: 'From', value: from },
      { name: 'Subject', value: subject },
      { name: 'Message-ID', value: `<${id}@mail.example>` },
      ...headers,
    ],
    parts: [
      { mimeType: 'text/plain', body: { data: b64url(plain) } },
      html && { mimeType: 'text/html', body: { data: b64url(html) } },
    ].filter(Boolean),
  },
});

const reply = (code, body = {}) => ({
  getResponseCode: () => code,
  getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/**
 * Fake Gmail REST API plus the Apps Script services run() touches.
 * `pages` maps a page token ('' for the first page) to message ids.
 */
function setup({ messages = [], pages, labels = [], props = {}, send, full, locked = false, ownerEmail = 'main@gmail.com' } = {}) {
  const byId = Object.fromEntries(messages.map((m) => [m.id, m]));
  const pageMap = pages || { '': messages.map((m) => m.id) };
  const store = fakeProps({
    DEST_EMAIL: 'assistant@example.com',
    start: String(Date.now() - 60 * MIN),
    scanned: String(Date.now() - 60 * MIN),
    ...props,
  });
  const gmail = { calls: [], sent: [], labelled: [], labels: [...labels] };
  const triggers = [];

  const fetch = (url, options = {}) => {
    const path = url.slice(API.length);
    const method = (options.method || 'get').toUpperCase();
    gmail.calls.push(`${method} ${path}`);
    let m;
    if (method === 'GET' && (m = path.match(/^\/messages\?maxResults=\d+&q=([^&]+)(?:&pageToken=(.+))?$/))) {
      const token = m[2] ? decodeURIComponent(m[2]) : '';
      if (!(token in pageMap)) return reply(400, 'Invalid pageToken');
      const ids = pageMap[token];
      const tokens = Object.keys(pageMap);
      const next = tokens[tokens.indexOf(token) + 1];
      return reply(200, { messages: ids.map((id) => ({ id })), ...(next ? { nextPageToken: next } : {}) });
    }
    if (method === 'GET' && (m = path.match(/^\/messages\/([^/?]+)\?format=full$/))) {
      if (full) {
        const override = full(m[1]);
        if (override) return override;
      }
      return byId[m[1]] ? reply(200, byId[m[1]]) : reply(404, 'Not Found');
    }
    if (method === 'GET' && (m = path.match(/^\/messages\/([^/?]+)\?format=raw$/))) {
      return reply(200, { raw: b64url(`From: original@example.com\r\nMessage-ID: <${m[1]}@mail.example>\r\n\r\nbody`) });
    }
    if (method === 'GET' && path === '/labels') return reply(200, { labels: gmail.labels });
    if (method === 'POST' && path === '/labels') {
      const label = { id: 'Label_new', ...JSON.parse(options.payload) };
      gmail.labels.push(label);
      return reply(200, label);
    }
    if (method === 'POST' && (m = path.match(/^\/threads\/([^/]+)\/modify$/))) {
      gmail.labelled.push({ threadId: m[1], ...JSON.parse(options.payload) });
      return reply(200);
    }
    if (method === 'POST' && path === '/messages/send') {
      const payload = JSON.parse(options.payload);
      const response = send ? send(payload, gmail.sent.length) : reply(200, { id: 'sent' });
      gmail.sent.push({ ...payload, mime: Buffer.from(payload.raw, 'base64url').toString('utf8'), code: response.getResponseCode() });
      return response;
    }
    throw new Error('Unexpected request ' + method + ' ' + path);
  };

  const code = load({
    UrlFetchApp: { fetch },
    PropertiesService: { getScriptProperties: () => store },
    Session: { getEffectiveUser: () => ({ getEmail: () => ownerEmail }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !locked, releaseLock() {} }) },
    ScriptApp: {
      getOAuthToken: () => 'token',
      getProjectTriggers: () => [...triggers],
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (handler) => ({
        timeBased: () => ({
          everyMinutes: (minutes) => ({
            create: () => {
              const t = { getHandlerFunction: () => handler, minutes };
              triggers.push(t);
              return t;
            },
          }),
        }),
      }),
    },
  });
  return { code, props: store.store, gmail, triggers };
}

const sentOnly = (gmail) => gmail.sent.filter((s) => s.code === 200);

// ---------- configuration ----------

test('configure saves settings and getConfig adds owner and destination to own', () => {
  const { code, props } = setup({ props: { DEST_EMAIL: '' } });
  const cfg = code.configure(' assistant@example.com ', 'Me@Work.example, alias.example', ['boss@example.com', 'partner.test']);
  assert.equal(props.DEST_EMAIL, 'assistant@example.com');
  assert.equal(props.OWN_EMAILS, 'Me@Work.example, alias.example');
  assert.equal(props.ONLY_FROM, 'boss@example.com,partner.test');
  assert.deepEqual([...cfg.own], ['me@work.example', 'alias.example', 'main@gmail.com', 'assistant@example.com']);
  assert.deepEqual([...cfg.onlyFrom], ['boss@example.com', 'partner.test']);
});

test('configure clears optional settings with an empty value and keeps them with null', () => {
  const { code, props } = setup({ props: { OWN_EMAILS: 'a@x.example', ONLY_FROM: 'b@x.example' } });
  code.configure('assistant@example.com', '', null);
  assert.equal(props.OWN_EMAILS, undefined);
  assert.equal(props.ONLY_FROM, 'b@x.example');
  assert.throws(() => code.configure('  '), /destEmail is required/);
});

test('getConfig requires DEST_EMAIL and tolerates a missing owner email', () => {
  assert.throws(() => setup({ props: { DEST_EMAIL: '' } }).code.getConfig(), /Missing DEST_EMAIL/);
  const { code } = setup({ ownerEmail: undefined });
  code.Session.getEffectiveUser = () => { throw new Error('no scope'); };
  assert.deepEqual([...code.getConfig().own], ['assistant@example.com']);
});

// ---------- dry run ----------

test('test() classifies the last 14 days through the Gmail API and sends nothing', () => {
  const { code, props, gmail } = setup({
    messages: [
      message('a', { subject: 'Invoice 42' }),
      message('b', { subject: 'Your login code' }),
      message('own', { from: 'Me <main@gmail.com>' }),
      message('draft', { labelIds: ['DRAFT'] }),
    ],
    pages: { '': ['a', 'b', 'gone', 'own', 'draft'] },
  });
  const before = { ...props };
  const lines = [...code.test()];
  assert.deepEqual(lines, [
    'FORWARD | Shop <billing@example.com> | Invoice 42',
    'BLOCK (subject: login) | Shop <billing@example.com> | Your login code',
  ]);
  assert.match(gmail.calls[0], /^GET \/messages\?maxResults=100&q=newer_than%3A14d$/);
  assert.equal(gmail.sent.length, 0);
  assert.equal(gmail.labelled.length, 0);
  assert.deepEqual(props, before);
});

test('test() falls back to synthetic checks when there is no eligible mail', () => {
  const { code } = setup({ messages: [message('own', { from: 'main@gmail.com' })] });
  const lines = [...code.test()];
  assert.equal(lines[0], 'No eligible emails in the last 14 days (total messages=1, skipped own=1).');
  assert.equal(lines[1], 'Synthetic block test: subject: login');
  assert.equal(lines[2], 'Synthetic forward test: FORWARD');
});

// ---------- triggers ----------

test('install resets the scan state, keeps settings, and creates one 5-minute trigger', () => {
  const { code, props, triggers } = setup({
    props: { page: 'p2', scan_after: '1', scan_began: '1', last: '1', m_old: '1', f_old: '2', label_blocked: 'Label_1', ONLY_FROM: 'x.example' },
  });
  code.install();
  code.install();
  assert.deepEqual(Object.keys(props).sort(), ['DEST_EMAIL', 'ONLY_FROM', 'label_blocked', 'scanned', 'start']);
  assert.equal(props.start, props.scanned);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].getHandlerFunction(), 'run');
  assert.equal(triggers[0].minutes, 5);
});

test('install fails before touching triggers when DEST_EMAIL is missing', () => {
  const { code, triggers } = setup({ props: { DEST_EMAIL: '' } });
  assert.throws(() => code.install(), /Missing DEST_EMAIL/);
  assert.equal(triggers.length, 0);
});

test('uninstall removes only run triggers', () => {
  const { code, triggers } = setup();
  code.install();
  triggers.push({ getHandlerFunction: () => 'other' });
  code.uninstall();
  assert.deepEqual(triggers.map((t) => t.getHandlerFunction()), ['other']);
});

// ---------- run ----------

test('run requires install and does nothing without the lock', () => {
  assert.throws(() => setup({ props: { start: '' } }).code.run(), /Run install\(\) first/);
  const { code, gmail } = setup({ locked: true, messages: [message('a')] });
  code.run();
  assert.equal(gmail.calls.length, 0);
});

test('run forwards an approved message into its thread with reply headers and the original attached', () => {
  const { code, props, gmail } = setup({
    messages: [message('a', { html: '<p>Amount <b>due</b></p>', headers: [{ name: 'References', value: '<prev@mail.example>' }] })],
  });
  code.run();
  assert.equal(gmail.sent.length, 1);
  const [sent] = gmail.sent;
  assert.equal(sent.threadId, 't_a');
  assert.match(sent.mime, /^MIME-Version: 1\.0\r\nTo: assistant@example\.com\r\nSubject: Invoice\r\n/);
  assert.match(sent.mime, /\r\nIn-Reply-To: <a@mail\.example>\r\n/);
  assert.match(sent.mime, /\r\nReferences: <prev@mail\.example> <a@mail\.example>\r\n/);
  assert.match(sent.mime, /multipart\/alternative/);
  assert.match(sent.mime, /filename="original\.eml"/);
  assert.ok(props.m_a);
  assert.equal(gmail.labelled.length, 0);
  // The scan finished, so the cursor moves forward and the page state is cleared.
  assert.equal(props.scan_after, undefined);
  assert.equal(props.page, undefined);
  assert.ok(Number(props.scanned) > Date.now() - MIN);
});

test('run queries from the install time, with a 10-minute overlap after a finished scan', () => {
  const start = Date.now() - 60 * MIN;
  const first = setup({ props: { start: String(start), scanned: String(start) } });
  first.code.run();
  assert.match(first.gmail.calls[0], new RegExp(`q=after%3A${Math.floor(start / 1000)}$`));

  const scanned = Date.now() - 20 * MIN;
  const later = setup({ props: { start: String(start), scanned: String(scanned) } });
  later.code.run();
  assert.match(later.gmail.calls[0], new RegExp(`q=after%3A${Math.floor((scanned - 10 * MIN) / 1000)}$`));
});

test('run labels a blocked message instead of forwarding it and caches the label', () => {
  const { code, props, gmail } = setup({
    messages: [message('a', { subject: 'Your login code' }), message('b', { plain: 'Use code 482910 to sign in' })],
  });
  code.run();
  assert.equal(gmail.sent.length, 0);
  assert.deepEqual(gmail.labelled.map((l) => [l.threadId, l.addLabelIds[0]]), [['t_a', 'Label_new'], ['t_b', 'Label_new']]);
  assert.equal(props.label_blocked, 'Label_new');
  assert.equal(gmail.calls.filter((c) => c === 'POST /labels').length, 1);
  assert.ok(props.m_a && props.m_b);
});

test('run reuses an existing agent/blocked label', () => {
  const { code, props, gmail } = setup({
    messages: [message('a', { subject: 'Password reset' })],
    labels: [{ id: 'Label_7', name: 'agent/blocked' }],
  });
  code.run();
  assert.equal(gmail.labelled[0].addLabelIds[0], 'Label_7');
  assert.equal(props.label_blocked, 'Label_7');
  assert.ok(!gmail.calls.includes('POST /labels'));
});

test('run forgets a cached label that no longer exists', () => {
  const { code, props, gmail } = setup({
    messages: [message('a', { subject: 'Password reset' })],
    props: { label_blocked: 'Label_gone' },
  });
  const fetch = code.UrlFetchApp.fetch;
  code.UrlFetchApp.fetch = (url, options) => (url.endsWith('/threads/t_a/modify') && options.payload.includes('Label_gone')
    ? reply(404, 'Label not found')
    : fetch(url, options));
  code.run();
  assert.equal(props.label_blocked, undefined);
  assert.equal(props.f_a, '1');
  code.run();
  assert.equal(gmail.labelled[0].addLabelIds[0], 'Label_new');
  assert.ok(props.m_a);
});

test('run ignores own mail, drafts, and mail older than the cursor without sending', () => {
  const { code, props, gmail } = setup({
    messages: [
      message('own', { from: 'Me <main@gmail.com>' }),
      message('dest', { from: 'assistant@example.com' }),
      message('draft', { labelIds: ['DRAFT'] }),
      message('old', { age: 2 * 60 * MIN }),
    ],
  });
  code.run();
  assert.equal(gmail.sent.length, 0);
  assert.equal(gmail.labelled.length, 0);
  ['own', 'dest', 'draft', 'old'].forEach((id) => assert.ok(props['m_' + id], id));
});

test('run respects ONLY_FROM and OWN_EMAILS from Script Properties', () => {
  const { code, gmail } = setup({
    props: { ONLY_FROM: 'example.com', OWN_EMAILS: 'work.example' },
    messages: [message('a'), message('b', { from: 'news@other.test' }), message('c', { from: 'me@work.example' })],
  });
  code.run();
  assert.equal(gmail.sent.length, 1);
  assert.equal(gmail.sent[0].threadId, 't_a');
  assert.deepEqual(gmail.labelled.map((l) => l.threadId), ['t_b']);
});

test('run skips messages it already handled and marks deleted ones', () => {
  const { code, props, gmail } = setup({
    messages: [message('a')],
    pages: { '': ['done', 'gone', 'a'] },
    props: { m_done: String(Date.now()) },
  });
  code.run();
  assert.ok(!gmail.calls.some((c) => c.startsWith('GET /messages/done')));
  assert.ok(props.m_gone);
  assert.equal(gmail.sent.length, 1);
});

test('run retries a failed send up to 5 times, then gives up on that message', () => {
  const { code, props, gmail } = setup({
    messages: [message('a'), message('b')],
    send: () => reply(502, 'Bad Gateway'),
  });
  for (let attempt = 1; attempt <= 4; attempt++) {
    code.run();
    assert.equal(props.f_a, String(attempt));
    assert.equal(props.m_a, undefined);
    // A failure stops the page so the message is retried before anything newer.
    assert.ok(!gmail.calls.includes('GET /messages/b?format=full'));
    assert.ok(props.scan_after);
  }
  code.run();
  assert.ok(props.m_a);
  assert.equal(props.f_a, undefined);
  assert.equal(gmail.sent.filter((s) => s.threadId === 't_a').length, 5);
});

test('run clears the retry counter once a message succeeds', () => {
  const { code, props, gmail } = setup({
    messages: [message('a')],
    send: (_, n) => (n === 0 ? reply(502, 'Bad Gateway') : reply(200)),
  });
  code.run();
  assert.equal(props.f_a, '1');
  code.run();
  assert.equal(props.f_a, undefined);
  assert.ok(props.m_a);
  assert.equal(sentOnly(gmail).length, 1);
});

for (const [label, response] of [
  ['quota', reply(429, 'User-rate limit exceeded')],
  ['auth', reply(401, 'Invalid Credentials')],
]) {
  test(`run stops on a ${label} error without counting it against the message`, () => {
    const { code, props } = setup({ messages: [message('a')], send: () => response });
    assert.throws(() => code.run(), /Gmail send failed/);
    assert.equal(props.f_a, undefined);
    assert.equal(props.m_a, undefined);
  });
}

test('run stops when reading a message hits a quota error', () => {
  const { code, props } = setup({ messages: [message('a')], full: () => reply(429, 'Too many requests') });
  assert.throws(() => code.run(), /Gmail API 429/);
  assert.equal(props.m_a, undefined);
  assert.equal(props.f_a, undefined);
});

test('run resends without the thread when Gmail rejects the thread id', () => {
  const { code, props, gmail } = setup({
    messages: [message('a')],
    send: (payload) => (payload.threadId ? reply(400, 'Invalid thread_id value') : reply(200)),
  });
  code.run();
  assert.deepEqual(gmail.sent.map((s) => [s.threadId, s.code]), [['t_a', 400], [undefined, 200]]);
  assert.match(gmail.sent[1].mime, /In-Reply-To: <a@mail\.example>/);
  assert.ok(props.m_a);
});

test('run sends a message without Message-ID or subject outside any thread', () => {
  const msg = message('a', { subject: '' });
  msg.payload.headers = msg.payload.headers.filter((h) => h.name !== 'Message-ID');
  const { code, gmail } = setup({ messages: [msg] });
  code.run();
  assert.equal(gmail.sent[0].threadId, undefined);
  assert.match(gmail.sent[0].mime, /Subject: \(no subject\)/);
  assert.doesNotMatch(gmail.sent[0].mime, /In-Reply-To/);
});

test('run continues on the next page in a later run', () => {
  const { code, props, gmail } = setup({
    messages: [message('a'), message('b')],
    pages: { '': ['a'], p2: ['b'] },
  });
  code.run();
  assert.equal(props.page, 'p2');
  assert.ok(props.scan_after);
  code.run();
  assert.ok(gmail.calls.some((c) => c.endsWith('&pageToken=p2')));
  assert.equal(gmail.sent.length, 2);
  assert.equal(props.page, undefined);
  assert.equal(props.scan_after, undefined);
});

test('run restarts the scan when the saved page token expired', () => {
  const { code, props, gmail } = setup({
    messages: [message('a')],
    props: { page: 'stale', scan_after: String(Date.now() - 60 * MIN), scan_began: String(Date.now()) },
  });
  code.run();
  assert.equal(gmail.sent.length, 0);
  assert.equal(props.page, undefined);
  assert.equal(props.scan_after, undefined);
  code.run();
  assert.equal(gmail.sent.length, 1);
});

test('run handles at most 12 messages per run and resumes on the same page', () => {
  const messages = Array.from({ length: 15 }, (_, i) => message('m' + i));
  const { code, props, gmail } = setup({ messages });
  code.run();
  assert.equal(gmail.sent.length, 12);
  assert.ok(props.scan_after);
  code.run();
  assert.equal(gmail.sent.length, 15);
  assert.equal(props.scan_after, undefined);
});

test('run prunes handled-message marks older than 3 days', () => {
  const { code, props } = setup({
    pages: { '': [] },
    props: { m_old: String(Date.now() - 4 * 864e5), m_recent: String(Date.now() - 864e5), f_x: '2' },
  });
  code.run();
  assert.equal(props.m_old, undefined);
  assert.ok(props.m_recent);
  assert.equal(props.f_x, '2');
});
