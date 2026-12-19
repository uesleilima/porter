const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, fakeProps } = require('./load');

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const MIN = 60 * 1000;
const b64url = (text) => Buffer.from(text).toString('base64url');

const message = (id, {
  from = 'Shop <billing@example.com>', subject = 'Invoice', plain = 'Amount due.', html = '',
  labelIds = ['INBOX'], headers = [], threadId = 't_' + id, sizeEstimate = 2000,
} = {}) => ({
  id,
  threadId,
  labelIds,
  sizeEstimate,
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

// History records as Gmail returns them.
const added = (m) => ({ messagesAdded: [{ message: { id: m.id, threadId: m.threadId, labelIds: m.labelIds } }] });
const labelled = (m, labelIds) => ({ labelsAdded: [{ message: { id: m.id, threadId: m.threadId }, labelIds }] });

const reply = (code, body = {}) => ({
  getResponseCode: () => code,
  getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/**
 * Fake Gmail REST API plus the Apps Script services run() touches.
 * `history` maps a page token ('' for the first page) to history records, or is 404 for an expired id.
 * `pages` maps a search page token to message ids, for test() and resync.
 */
function setup({
  messages = [], history, pages, labels = [], props = {}, send, remove, full, locked = false,
  ownerEmail = 'main@gmail.com', historyId = '200',
} = {}) {
  const byId = Object.fromEntries(messages.map((m) => [m.id, m]));
  const historyMap = history || { '': messages.map(added) };
  const pageMap = pages || { '': messages.map((m) => m.id) };
  const store = fakeProps({
    DEST_EMAIL: 'assistant@example.com',
    history_id: '100',
    synced: String(Date.now() - 5 * MIN),
    ...props,
  });
  const gmail = { calls: [], sent: [], deleted: [], modified: [], threadsModified: [], labels: [...labels] };
  const triggers = [];
  const nextToken = (map, token) => {
    const tokens = Object.keys(map);
    return tokens[tokens.indexOf(token) + 1];
  };

  const fetch = (url, options = {}) => {
    const path = url.slice(API.length);
    const method = (options.method || 'get').toUpperCase();
    gmail.calls.push(`${method} ${path}`);
    let m;
    if (method === 'GET' && path === '/profile') return reply(200, { historyId });
    if (method === 'GET' && (m = path.match(/^\/history\?startHistoryId=([^&]+)&historyTypes=messageAdded&historyTypes=labelAdded&maxResults=500(?:&pageToken=(.+))?$/))) {
      if (historyMap === 404) return reply(404, 'Requested entity was not found.');
      const token = m[2] ? decodeURIComponent(m[2]) : '';
      if (!(token in historyMap)) return reply(400, 'Invalid pageToken');
      const next = nextToken(historyMap, token);
      return reply(200, { history: historyMap[token], historyId, ...(next ? { nextPageToken: next } : {}) });
    }
    if (method === 'GET' && (m = path.match(/^\/messages\?maxResults=\d+&q=([^&]+)(?:&pageToken=(.+))?$/))) {
      const token = m[2] ? decodeURIComponent(m[2]) : '';
      if (!(token in pageMap)) return reply(400, 'Invalid pageToken');
      const next = nextToken(pageMap, token);
      return reply(200, { messages: pageMap[token].map((id) => ({ id })), ...(next ? { nextPageToken: next } : {}) });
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
    if (method === 'GET' && (m = path.match(/^\/threads\/([^/?]+)\?format=minimal$/))) {
      const inThread = messages.filter((msg) => msg.threadId === m[1]);
      if (!inThread.length) return reply(404, 'Not Found');
      return reply(200, { id: m[1], messages: inThread.map(({ id, labelIds }) => ({ id, labelIds })) });
    }
    if (method === 'GET' && path === '/labels') return reply(200, { labels: gmail.labels });
    if (method === 'POST' && path === '/labels') {
      const body = JSON.parse(options.payload);
      const label = { id: 'Label_' + body.name.split('/').pop(), ...body };
      gmail.labels.push(label);
      return reply(200, label);
    }
    if (method === 'POST' && (m = path.match(/^\/messages\/([^/]+)\/modify$/))) {
      gmail.modified.push({ id: m[1], ...JSON.parse(options.payload) });
      return reply(200);
    }
    if (method === 'POST' && (m = path.match(/^\/threads\/([^/]+)\/modify$/))) {
      gmail.threadsModified.push({ threadId: m[1], ...JSON.parse(options.payload) });
      return reply(200);
    }
    if (method === 'POST' && path === '/messages/send') {
      const payload = JSON.parse(options.payload);
      const response = send ? send(payload, gmail.sent.length) : reply(200, { id: 'sent' });
      gmail.sent.push({ ...payload, mime: Buffer.from(payload.raw, 'base64url').toString('utf8'), code: response.getResponseCode() });
      return response;
    }
    if (method === 'DELETE' && (m = path.match(/^\/messages\/([^/?]+)$/))) {
      const response = remove ? remove(m[1]) : reply(204, '');
      gmail.deleted.push(m[1]);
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

const isDone = (props, id) => JSON.parse(props.done || '[]').includes(id);
const sentOnly = (gmail) => gmail.sent.filter((s) => s.code === 200);
// The id of the message a forward was made from, read from its In-Reply-To header.
const forwardOf = (s) => (s.mime.match(/\r\nIn-Reply-To: <([^@>]+)@/) || [])[1];
const fetched = (gmail, id) => gmail.calls.includes(`GET /messages/${id}?format=full`);
const textOf = (mime, type) => {
  const match = mime.match(new RegExp(`Content-Type: ${type}[^\\r]*\\r\\n(?:[^\\r]+\\r\\n)*\\r\\n([A-Za-z0-9+/=\\r\\n]+?)\\r\\n--`));
  return match ? Buffer.from(match[1].replace(/\r\n/g, ''), 'base64').toString('utf8') : null;
};

// ---------- configuration ----------

test('configure saves settings and getConfig adds owner and destination to own', () => {
  const { code, props } = setup({ props: { DEST_EMAIL: '' } });
  const cfg = code.configure(' assistant@example.com ', 'Me@Work.example, alias.example', ['boss@example.com', 'partner.test']);
  assert.equal(props.DEST_EMAIL, 'assistant@example.com');
  assert.equal(props.OWN_EMAILS, 'Me@Work.example, alias.example');
  assert.equal(props.ONLY_FROM, 'boss@example.com,partner.test');
  assert.deepEqual([...cfg.own], ['me@work.example', 'alias.example', 'main@gmail.com', 'assistant@example.com']);
  assert.deepEqual([...cfg.onlyFrom], ['boss@example.com', 'partner.test']);
  assert.deepEqual([...cfg.skipLabels], []);
});

test('configure clears optional settings with an empty value and keeps them with null', () => {
  const { code, props } = setup({ props: { OWN_EMAILS: 'a@x.example', ONLY_FROM: 'b@x.example', SKIP_LABELS: 'social' } });
  code.configure('assistant@example.com', '', null);
  assert.equal(props.OWN_EMAILS, undefined);
  assert.equal(props.ONLY_FROM, 'b@x.example');
  assert.equal(props.SKIP_LABELS, 'social');
  assert.throws(() => code.configure('  '), /destEmail is required/);
});

test('configure saves SKIP_LABELS as Gmail label ids', () => {
  const { code, props } = setup();
  const cfg = code.configure('assistant@example.com', '', '', 'Promotions, label_12, category_social, IMPORTANT');
  assert.equal(props.SKIP_LABELS, 'Promotions, label_12, category_social, IMPORTANT');
  assert.deepEqual([...cfg.skipLabels], ['CATEGORY_PROMOTIONS', 'Label_12', 'CATEGORY_SOCIAL', 'IMPORTANT']);
});

test('configure saves KEEP_SENT, keeps it when omitted, and clears it with false', () => {
  const { code, props } = setup();
  assert.equal(code.getConfig().keepSent, false);
  assert.equal(code.configure('assistant@example.com', '', '', undefined, true).keepSent, true);
  assert.equal(props.KEEP_SENT, 'true');
  assert.equal(code.configure('assistant@example.com').keepSent, true);
  assert.equal(code.configure('assistant@example.com', '', '', undefined, false).keepSent, false);
  assert.equal(props.KEEP_SENT, undefined);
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
    props: { SKIP_LABELS: 'promotions' },
    messages: [
      message('a', { subject: 'Invoice 42' }),
      message('b', { subject: 'Your login code' }),
      message('own', { from: 'Me <main@gmail.com>' }),
      message('draft', { labelIds: ['DRAFT'] }),
      message('promo', { labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'] }),
    ],
    pages: { '': ['a', 'b', 'gone', 'own', 'draft', 'promo'] },
  });
  const before = { ...props };
  const lines = [...code.test()];
  assert.deepEqual(lines, [
    'FORWARD | Shop <billing@example.com> | Invoice 42',
    'BLOCK (subject: login) | Shop <billing@example.com> | Your login code',
  ]);
  assert.equal(gmail.calls[0], 'GET /messages?maxResults=100&q=' + encodeURIComponent('newer_than:14d -in:sent -in:drafts -in:chats'));
  assert.equal(gmail.sent.length, 0);
  assert.equal(gmail.modified.length, 0);
  assert.deepEqual(props, before);
});

test('test() falls back to synthetic checks when there is no eligible mail', () => {
  const { code } = setup({ messages: [message('own', { from: 'main@gmail.com' })] });
  const lines = [...code.test()];
  assert.equal(lines[0], 'No eligible emails in the last 14 days (total messages=1, skipped=1).');
  assert.equal(lines[1], 'Synthetic block test: subject: login');
  assert.equal(lines[2], 'Synthetic forward test: FORWARD');
});

// ---------- triggers ----------

test('install starts from the current history id, creates agent/forward, and one 5-minute trigger', () => {
  const { code, props, triggers, gmail } = setup({
    props: {
      page: 'p2', scan_after: '1', scanned: '1', start: '1', history_page: 'x', q_old: '1', r_t: '1',
      m_old: '1', f_old: '2', label_blocked: 'Label_stale', ONLY_FROM: 'x.example',
    },
    labels: [{ id: 'Label_7', name: 'agent/blocked' }],
  });
  code.install();
  code.install();
  assert.deepEqual(Object.keys(props).sort(), ['DEST_EMAIL', 'ONLY_FROM', 'history_id', 'label_blocked', 'label_forward', 'synced']);
  assert.equal(props.history_id, '200');
  assert.equal(props.label_blocked, 'Label_7');
  assert.equal(props.label_forward, 'Label_forward');
  assert.equal(gmail.labels.filter((l) => l.name === 'agent/forward').length, 1);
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

// ---------- run: sync ----------

test('run requires install and does nothing without the lock', () => {
  assert.throws(() => setup({ props: { history_id: '' } }).code.run(), /Run install\(\) first/);
  const { code, gmail } = setup({ locked: true, messages: [message('a')] });
  code.run();
  assert.equal(gmail.calls.length, 0);
});

test('run reads history from the saved id and moves the id forward', () => {
  const { code, props, gmail } = setup({ messages: [message('a')] });
  code.run();
  assert.ok(gmail.calls.includes('GET /history?startHistoryId=100&historyTypes=messageAdded&historyTypes=labelAdded&maxResults=500'));
  assert.equal(props.history_id, '200');
  assert.ok(Number(props.synced) > Date.now() - MIN);
  assert.equal(sentOnly(gmail).length, 1);
  assert.ok(isDone(props, 'a'));
  assert.equal(props.q_a, undefined);
});

test('run skips sent, draft, spam, chat, and SKIP_LABELS mail without fetching it', () => {
  const messages = [
    message('sent', { labelIds: ['SENT'] }),
    message('draft', { labelIds: ['DRAFT'] }),
    message('spam', { labelIds: ['SPAM'] }),
    message('chat', { labelIds: ['CHAT'] }),
    message('promo', { labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'] }),
    message('a'),
  ];
  const { code, gmail } = setup({ messages, props: { SKIP_LABELS: 'promotions' } });
  code.run();
  ['sent', 'draft', 'spam', 'chat', 'promo'].forEach((id) => assert.ok(!fetched(gmail, id), id));
  assert.deepEqual(sentOnly(gmail).map(forwardOf), ['a']);
});

test('run follows history pages in one run', () => {
  const [a, b] = [message('a'), message('b')];
  const { code, props, gmail } = setup({ messages: [a, b], history: { '': [added(a)], p2: [added(b)] } });
  code.run();
  assert.ok(gmail.calls.some((c) => c.endsWith('&pageToken=p2')));
  assert.equal(sentOnly(gmail).length, 2);
  assert.equal(props.history_page, undefined);
  assert.equal(props.history_id, '200');
});

test('run drops a stale history page token and keeps the history id', () => {
  const { code, props, gmail } = setup({ messages: [message('a')], props: { history_page: 'stale' } });
  code.run();
  assert.equal(props.history_page, undefined);
  assert.equal(props.history_id, '100');
  code.run();
  assert.equal(sentOnly(gmail).length, 1);
});

test('run resyncs by search when Gmail no longer has the history id', () => {
  const synced = Date.now() - 9 * 864e5;
  const { code, props, gmail } = setup({
    messages: [message('new'), message('old')],
    history: 404,
    pages: { '': ['new', 'done'], p2: ['old'] },
    props: { synced: String(synced), done: '["done"]' },
  });
  code.run();
  const q = encodeURIComponent(`after:${Math.floor((synced - 10 * MIN) / 1000)} -in:sent -in:drafts -in:chats`);
  assert.ok(gmail.calls.includes(`GET /messages?maxResults=100&q=${q}`));
  assert.ok(gmail.calls.indexOf('GET /profile') < gmail.calls.indexOf(`GET /messages?maxResults=100&q=${q}`));
  assert.equal(props.history_id, '200');
  // Search lists newest first; the queue forwards oldest first and skips what is done.
  assert.deepEqual(sentOnly(gmail).map(forwardOf), ['old', 'new']);
  assert.ok(!fetched(gmail, 'done'));
});

test('run upgrades an install that still has the time cursor', () => {
  const scanned = Date.now() - 30 * MIN;
  const { code, props, gmail } = setup({
    messages: [message('a')],
    props: { history_id: '', start: '1', scanned: String(scanned), scan_after: '', page: 'p', m_old: String(Date.now()) },
  });
  code.run();
  assert.ok(gmail.calls.some((c) => c.includes('q=' + encodeURIComponent(`after:${Math.floor((scanned - 10 * MIN) / 1000)} `))));
  assert.equal(props.history_id, '200');
  ['start', 'scanned', 'scan_after', 'page'].forEach((key) => assert.equal(props[key], undefined, key));
  assert.equal(props.m_old, undefined);
  assert.equal(sentOnly(gmail).length, 1);
});

// ---------- run: messages ----------

test('run forwards an approved message outside its thread with reply headers, origin, and the original attached', () => {
  const { code, gmail } = setup({
    messages: [message('a', {
      html: '<html><body><p>Amount <b>due</b></p></body></html>',
      headers: [
        { name: 'References', value: '<prev@mail.example>' },
        { name: 'To', value: 'main@gmail.com' },
        { name: 'Date', value: 'Mon, 1 Dec 2026 10:00:00 +0100' },
      ],
    })],
  });
  code.run();
  assert.equal(gmail.sent.length, 1);
  const [sent] = gmail.sent;
  assert.equal(sent.threadId, undefined);
  assert.match(sent.mime, /^MIME-Version: 1\.0\r\nTo: assistant@example\.com\r\nSubject: Invoice\r\n/);
  assert.match(sent.mime, /\r\nIn-Reply-To: <a@mail\.example>\r\n/);
  assert.match(sent.mime, /\r\nReferences: <prev@mail\.example> <a@mail\.example>\r\n/);
  assert.match(sent.mime, /\r\nX-Porter-Original-From: Shop <billing@example\.com>\r\n/);
  assert.match(sent.mime, /filename="original\.eml"/);
  assert.equal(textOf(sent.mime, 'text/plain'), [
    '---------- Forwarded by Porter ----------',
    'From: Shop <billing@example.com>',
    'To: main@gmail.com',
    'Date: Mon, 1 Dec 2026 10:00:00 +0100',
    'Subject: Invoice',
    '',
    'Amount due.',
  ].join('\n'));
  assert.match(textOf(sent.mime, 'text/html'), /^<html><body><div [^>]+>---------- Forwarded by Porter ----------<br>From: Shop &lt;billing@example\.com&gt;<br>.*<\/div><p>Amount/);
  assert.equal(gmail.modified.length, 0);
});

test('run deletes the sent copy of a forward on the next run, not right after sending', () => {
  const { code, props, gmail } = setup({ messages: [message('a')] });
  code.run();
  assert.deepEqual(gmail.deleted, []);
  assert.equal(props.d_sent, '0');
  code.run();
  assert.equal(gmail.sent.length, 1);
  assert.deepEqual(gmail.deleted, ['sent']);
  assert.equal(props.d_sent, undefined);
});

test('run sends into the original thread and keeps the sent copy when KEEP_SENT is true', () => {
  const { code, props, gmail } = setup({ messages: [message('a')], props: { KEEP_SENT: 'TRUE' } });
  code.run();
  code.run();
  assert.deepEqual(sentOnly(gmail).map((s) => s.threadId), ['t_a']);
  assert.deepEqual(gmail.deleted, []);
  assert.equal(props.d_sent, undefined);
});

test('run retries a failed sent-copy delete without resending, gives up after 5 tries, and forgets a gone copy', () => {
  const { code, props, gmail } = setup({
    props: { d_x: '0', d_gone: '0' },
    remove: (id) => (id === 'gone' ? reply(404, 'Not Found') : reply(500, 'Backend Error')),
  });
  code.run();
  assert.equal(props.d_x, '1');
  assert.equal(props.d_gone, undefined);
  for (let i = 0; i < 4; i++) code.run();
  assert.deepEqual(gmail.deleted, ['x', 'gone', 'x', 'x', 'x', 'x']);
  assert.equal(props.d_x, undefined);
  assert.equal(gmail.sent.length, 0);
});

test('run stops deleting sent copies on a quota error and keeps forwarding', () => {
  const { code, props, gmail } = setup({
    messages: [message('a')],
    props: { d_x: '0', d_y: '0' },
    remove: () => reply(429, 'Rate Limit Exceeded'),
  });
  code.run();
  assert.deepEqual(gmail.deleted, ['x']);
  assert.equal(props.d_y, '0');
  assert.equal(sentOnly(gmail).length, 1);
});

test('run leaves out original.eml for a message too big to forward whole', () => {
  const { code, gmail } = setup({ messages: [message('big', { sizeEstimate: 20 * 1048576 })] });
  code.run();
  assert.equal(sentOnly(gmail).length, 1);
  assert.doesNotMatch(gmail.sent[0].mime, /original\.eml"/);
  assert.match(textOf(gmail.sent[0].mime, 'text/plain'), /original\.eml omitted: the message is 20\.0 MB\. Open it in the main mailbox\./);
  assert.ok(!gmail.calls.includes('GET /messages/big?format=raw'));
});

test('run labels a blocked message instead of forwarding it and caches the label', () => {
  const { code, props, gmail } = setup({
    messages: [message('a', { subject: 'Your login code' }), message('b', { plain: 'Use code 482910 to sign in' })],
  });
  code.run();
  assert.equal(gmail.sent.length, 0);
  assert.deepEqual(gmail.modified.map((l) => [l.id, l.addLabelIds[0]]), [['a', 'Label_blocked'], ['b', 'Label_blocked']]);
  assert.equal(props.label_blocked, 'Label_blocked');
  assert.equal(gmail.labels.filter((l) => l.name === 'agent/blocked').length, 1);
  assert.ok(isDone(props, 'a') && isDone(props, 'b'));
});

test('run reuses an existing agent/blocked label', () => {
  const { code, props, gmail } = setup({
    messages: [message('a', { subject: 'Password reset' })],
    labels: [{ id: 'Label_7', name: 'agent/blocked' }, { id: 'Label_8', name: 'agent/forward' }],
  });
  code.run();
  assert.equal(gmail.modified[0].addLabelIds[0], 'Label_7');
  assert.equal(props.label_blocked, 'Label_7');
  assert.ok(!gmail.calls.includes('POST /labels'));
});

test('run forgets a cached label that no longer exists', () => {
  const { code, props, gmail } = setup({
    messages: [message('a', { subject: 'Password reset' })],
    props: { label_blocked: 'Label_gone' },
  });
  const fetch = code.UrlFetchApp.fetch;
  code.UrlFetchApp.fetch = (url, options) => (url.endsWith('/messages/a/modify') && options.payload.includes('Label_gone')
    ? reply(400, 'Invalid label')
    : fetch(url, options));
  code.run();
  assert.equal(props.label_blocked, undefined);
  assert.equal(props.f_a, '1');
  assert.ok(props.q_a);
  code.run();
  assert.equal(gmail.modified[0].addLabelIds[0], 'Label_blocked');
  assert.ok(isDone(props, 'a'));
});

test('run ignores own mail without sending or labelling', () => {
  const { code, props, gmail } = setup({
    messages: [message('own', { from: 'Me <main@gmail.com>' }), message('dest', { from: 'assistant@example.com' })],
  });
  code.run();
  assert.equal(gmail.sent.length, 0);
  assert.equal(gmail.modified.length, 0);
  ['own', 'dest'].forEach((id) => assert.ok(isDone(props, id), id));
});

test('run respects ONLY_FROM and OWN_EMAILS from Script Properties', () => {
  const { code, gmail } = setup({
    props: { ONLY_FROM: 'example.com', OWN_EMAILS: 'work.example' },
    messages: [message('a'), message('b', { from: 'news@other.test' }), message('c', { from: 'me@work.example' })],
  });
  code.run();
  assert.equal(gmail.sent.length, 1);
  assert.equal(forwardOf(gmail.sent[0]), 'a');
  assert.deepEqual(gmail.modified.map((l) => l.id), ['b']);
});

test('run skips messages it already handled and marks deleted ones', () => {
  const a = message('a');
  const { code, props, gmail } = setup({
    messages: [a],
    history: { '': [added({ id: 'done', threadId: 't' }), added({ id: 'gone', threadId: 't' }), added(a), added(a)] },
    props: { done: '["done"]' },
  });
  code.run();
  assert.ok(!fetched(gmail, 'done'));
  assert.ok(isDone(props, 'gone'));
  assert.equal(gmail.sent.length, 1);
});

test('run retries a failed send up to 5 times, labels it agent/failed, and keeps going meanwhile', () => {
  const { code, props, gmail } = setup({
    messages: [message('a'), message('b')],
    send: (payload) => (Buffer.from(payload.raw, 'base64url').toString().includes('<a@mail.example>') ? reply(400, 'Invalid To header') : reply(200)),
  });
  for (let attempt = 1; attempt <= 4; attempt++) {
    code.run();
    assert.equal(props.f_a, String(attempt));
    assert.ok(!isDone(props, 'a'));
    assert.ok(props.q_a);
  }
  assert.equal(sentOnly(gmail).length, 1); // b was not held up by a
  code.run();
  assert.ok(isDone(props, 'a'));
  assert.equal(props.f_a, undefined);
  assert.equal(props.q_a, undefined);
  assert.equal(gmail.sent.filter((s) => forwardOf(s) === 'a').length, 5);
  assert.deepEqual(gmail.modified.map((l) => [l.id, l.addLabelIds[0]]), [['a', 'Label_failed']]);
});

test('run clears the retry counter once a message succeeds', () => {
  const { code, props, gmail } = setup({
    messages: [message('a')],
    send: (_, n) => (n === 0 ? reply(400, 'Invalid To header') : reply(200)),
  });
  code.run();
  assert.equal(props.f_a, '1');
  code.run();
  assert.equal(props.f_a, undefined);
  assert.ok(isDone(props, 'a'));
  assert.equal(sentOnly(gmail).length, 1);
});

for (const [label, response] of [
  ['quota', reply(429, 'User-rate limit exceeded')],
  ['auth', reply(401, 'Invalid Credentials')],
  ['gateway', reply(502, 'Bad Gateway')],
  ['timeout', reply(504, 'Gateway Timeout')],
]) {
  test(`run stops on a ${label} error without counting it against the message`, () => {
    const { code, props } = setup({ messages: [message('a')], send: () => response });
    assert.throws(() => code.run(), /Gmail send failed/);
    assert.equal(props.f_a, undefined);
    assert.ok(!isDone(props, 'a'));
    assert.ok(props.q_a);
    assert.equal(props.history_id, '200'); // the queue keeps it, so history moves on
  });
}

test('run stops when reading a message hits a quota error', () => {
  const { code, props } = setup({ messages: [message('a')], full: () => reply(429, 'Too many requests') });
  assert.throws(() => code.run(), /Gmail API 429/);
  assert.ok(!isDone(props, 'a'));
  assert.equal(props.f_a, undefined);
  assert.ok(props.q_a);
});

test('run with KEEP_SENT resends without the thread when Gmail rejects the thread id', () => {
  const { code, props, gmail } = setup({
    messages: [message('a')],
    props: { KEEP_SENT: 'true' },
    send: (payload) => (payload.threadId ? reply(400, 'Invalid thread_id value') : reply(200)),
  });
  code.run();
  assert.deepEqual(gmail.sent.map((s) => [s.threadId, s.code]), [['t_a', 400], [undefined, 200]]);
  assert.match(gmail.sent[1].mime, /In-Reply-To: <a@mail\.example>/);
  assert.ok(isDone(props, 'a'));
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

test('run handles at most 12 messages per run and keeps the rest queued in order', () => {
  const messages = Array.from({ length: 15 }, (_, i) => message('m' + String(i).padStart(2, '0')));
  const { code, props, gmail } = setup({ messages });
  code.run();
  assert.equal(gmail.sent.length, 12);
  assert.deepEqual(Object.keys(props).filter((k) => k.startsWith('q_')).sort(), ['q_m12', 'q_m13', 'q_m14']);
  code.run();
  assert.equal(gmail.sent.length, 15);
  assert.deepEqual(gmail.sent.map(forwardOf), messages.map((m) => m.id));
});

test('run removes per-message marks left by older versions', () => {
  const { code, props } = setup({ history: { '': [] }, props: { m_old: '1', m_recent: String(Date.now()), f_x: '2' } });
  code.run();
  assert.equal(props.m_old, undefined);
  assert.equal(props.m_recent, undefined);
  assert.equal(props.f_x, '2');
});

test('run keeps only the latest 400 handled ids', () => {
  const old = Array.from({ length: 400 }, (_, i) => 'old' + i);
  const { code, props } = setup({ messages: [message('a')], props: { done: JSON.stringify(old) } });
  code.run();
  const ids = JSON.parse(props.done);
  assert.equal(ids.length, 400);
  assert.equal(ids[0], 'old1');
  assert.equal(ids[399], 'a');
});

// ---------- run: agent/forward ----------

const labels = [{ id: 'Label_b', name: 'agent/blocked' }, { id: 'Label_r', name: 'agent/forward' }];

test('run forwards held mail once agent/forward is put on its thread', () => {
  const held = message('held', { subject: 'Password reset', threadId: 't', labelIds: ['INBOX', 'Label_b', 'Label_r'] });
  const other = message('other', { threadId: 't', labelIds: ['INBOX', 'Label_r'] });
  const mine = message('mine', { threadId: 't', labelIds: ['SENT', 'Label_r'] });
  const { code, props, gmail } = setup({
    messages: [held, other, mine],
    labels,
    history: { '': [labelled(held, ['Label_r']), labelled(other, ['Label_r']), labelled(mine, ['Label_r'])] },
  });
  code.run();
  assert.equal(sentOnly(gmail).length, 1);
  assert.match(gmail.sent[0].mime, /Subject: Password reset/);
  assert.deepEqual(gmail.modified, [{ id: 'held', removeLabelIds: ['Label_b'] }]);
  assert.deepEqual(gmail.threadsModified, [{ threadId: 't', removeLabelIds: ['Label_r'] }]);
  assert.equal(props.r_t, undefined);
  assert.ok(isDone(props, 'held'));
});

test('run forwards the newest incoming message of a released thread with nothing held', () => {
  const first = message('first', { threadId: 't', labelIds: ['INBOX', 'Label_r'] });
  const last = message('last', { subject: 'Weekly deals', threadId: 't', labelIds: ['CATEGORY_PROMOTIONS', 'Label_r'] });
  const { code, gmail } = setup({
    messages: [first, last],
    labels,
    props: { SKIP_LABELS: 'promotions' },
    history: { '': [labelled(last, ['Label_r'])] },
  });
  code.run();
  assert.equal(sentOnly(gmail).length, 1);
  assert.match(gmail.sent[0].mime, /Subject: Weekly deals/);
  assert.equal(gmail.modified.length, 0);
});

test('run ignores other labels being added and drops a release for a deleted thread', () => {
  const a = message('a', { labelIds: ['INBOX'] });
  const { code, props, gmail } = setup({
    messages: [a],
    labels,
    history: { '': [labelled(a, ['STARRED']), labelled({ id: 'x', threadId: 'gone' }, ['Label_r'])] },
  });
  code.run();
  assert.equal(gmail.sent.length, 0);
  assert.equal(props.r_gone, undefined);
  assert.ok(!props.r_t_a);
});

test('run forwards a message once when it arrives and is released in the same run', () => {
  const b = message('b', { threadId: 't', labelIds: ['INBOX'] });
  const { code, gmail } = setup({ messages: [b], labels, history: { '': [added(b), labelled(b, ['Label_r'])] } });
  code.run();
  assert.equal(sentOnly(gmail).length, 1);
  assert.equal(gmail.modified.length, 0);
});

test('run resumes a failed release with the messages it had picked, not the newest one', () => {
  const held = message('held', { subject: 'Password reset', threadId: 't', labelIds: ['INBOX', 'Label_b', 'Label_r'] });
  const later = message('later', { subject: 'Later reply', threadId: 't', labelIds: ['INBOX', 'Label_r'] });
  const { code, props, gmail } = setup({
    messages: [held, later],
    labels,
    history: { '': [labelled(held, ['Label_r'])] },
    props: { done: '["later"]' },
  });
  const fetch = code.UrlFetchApp.fetch;
  let fail = true;
  code.UrlFetchApp.fetch = (url, options) => {
    if (fail && url.endsWith('/threads/t/modify')) {
      fail = false;
      return reply(503, 'Backend Error');
    }
    return fetch(url, options);
  };
  assert.throws(() => code.run(), /Gmail API 503/);
  assert.equal(props.r_t, '[]');
  code.run();
  assert.deepEqual(sentOnly(gmail).map((s) => s.mime.match(/Subject: (.+)\r\n/)[1]), ['Password reset']);
  assert.equal(props.r_t, undefined);
  assert.deepEqual(gmail.threadsModified, [{ threadId: 't', removeLabelIds: ['Label_r'] }]);
});

test('run continues a long resync over later runs instead of dropping older mail', () => {
  const ids = Array.from({ length: 7 }, (_, i) => 'r' + i); // newest first, as search lists them
  const pages = Object.fromEntries(ids.map((id, i) => [i ? 'p' + i : '', [id]]));
  const { code, props, gmail } = setup({ messages: ids.map((id) => message(id)), history: 404, pages });
  code.run();
  assert.ok(props.resync_page);
  assert.equal(props.history_id, '200');
  const fetch = code.UrlFetchApp.fetch; // the new history id is valid
  code.UrlFetchApp.fetch = (url, options) => (url.includes('/history?') ? reply(200, { historyId: '200' }) : fetch(url, options));
  code.run();
  assert.equal(props.resync_page, undefined);
  assert.equal(props.resync_after, undefined);
  while (Object.keys(props).some((k) => k.startsWith('q_'))) code.run();
  assert.deepEqual(sentOnly(gmail).map(forwardOf).sort(), [...ids].sort());
});
