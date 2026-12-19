const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./load');

const code = load();
const decodeWords = (value) => value.replace(/=\?UTF-8\?B\?([^?]*)\?=\s*/g, (_, b64) => Buffer.from(b64, 'base64').toString('utf8'));

test('angleId wraps bare ids and strips line breaks', () => {
  assert.equal(code.angleId('abc@mail.example'), '<abc@mail.example>');
  assert.equal(code.angleId('<abc@mail.example>'), '<abc@mail.example>');
  assert.equal(code.angleId(' <a@b>\r\n'), '<a@b>');
  assert.equal(code.angleId(''), '');
  assert.equal(code.angleId(undefined), '');
});

test('referenceIds keeps the chain and appends the message id once', () => {
  assert.deepEqual([...code.referenceIds('<a@x>\r\n <b@x>', '<c@x>')], ['<a@x>', '<b@x>', '<c@x>']);
  assert.deepEqual([...code.referenceIds('a@x <c@x>', '<c@x>')], ['<a@x>', '<c@x>']);
  assert.deepEqual([...code.referenceIds('', '<c@x>')], ['<c@x>']);
  assert.deepEqual([...code.referenceIds('', '')], []);
});

test('foldHeader wraps long values at 78 characters', () => {
  const ids = Array.from({ length: 6 }, (_, i) => `<message-${i}-0123456789@mail.example>`).join(' ');
  const folded = code.foldHeader('References', ids);
  const lines = folded.split('\r\n');
  assert.ok(lines.length > 1);
  lines.forEach((line) => assert.ok(line.length <= 78, line));
  lines.slice(1).forEach((line) => assert.match(line, /^ \S/));
  assert.equal(folded.replace(/\r\n/g, ''), 'References: ' + ids);
  assert.equal(code.foldHeader('References', '  '), '');
});

test('headerLine keeps ASCII and encodes UTF-8 in short encoded words', () => {
  assert.equal(code.headerLine('Subject', 'Invoice\r\n#42'), 'Subject: Invoice #42');
  const subject = 'Fatura de dezembro — pagamento confirmado ✅ '.repeat(3).trim();
  const line = code.headerLine('Subject', subject);
  assert.match(line, /^Subject: =\?UTF-8\?B\?/);
  line.split('\r\n').forEach((part) => {
    const words = part.trim().replace(/^Subject: /, '');
    assert.ok(words.length <= 75, words);
  });
  assert.equal(decodeWords(line.replace(/^Subject: /, '').replace(/\r\n /g, '')), subject);
});

const mime = (fields) => code.buildForwardMime({
  to: 'assistant@example.com',
  subject: 'Invoice',
  plain: 'Amount due.',
  html: '',
  messageId: '<orig@mail.example>',
  references: '<prev@mail.example> <orig@mail.example>',
  emlBytes: [...Buffer.from('From: shop@example.com\r\n\r\nHello')],
  ...fields,
});

const base64Part = (raw, type) => {
  const match = raw.match(new RegExp(`Content-Type: ${type}[^\\r]*\\r\\n(?:[^\\r]+\\r\\n)*\\r\\n([A-Za-z0-9+/=\\r\\n]+?)\\r\\n--`));
  assert.ok(match, `missing ${type} part`);
  return Buffer.from(match[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
};

test('buildForwardMime sets reply headers and attaches the original', () => {
  const raw = mime();
  const [head] = raw.split('\r\n\r\n');
  assert.match(head, /^MIME-Version: 1\.0\r\nTo: assistant@example\.com\r\nSubject: Invoice\r\n/);
  assert.match(head, /\r\nIn-Reply-To: <orig@mail\.example>\r\n/);
  assert.match(head, /\r\nReferences: <prev@mail\.example> <orig@mail\.example>\r\n/);
  assert.match(head, /Content-Type: multipart\/mixed; boundary="mix_uuid"$/);
  assert.equal(base64Part(raw, 'text/plain'), 'Amount due.');
  assert.equal(base64Part(raw, 'message/rfc822'), 'From: shop@example.com\r\n\r\nHello');
  assert.match(raw, /Content-Disposition: attachment; filename="original\.eml"/);
  assert.doesNotMatch(raw, /multipart\/alternative/);
  assert.ok(raw.endsWith('--mix_uuid--\r\n'));
});

test('buildForwardMime adds an HTML alternative when there is HTML', () => {
  const raw = mime({ html: '<p>Amount <b>due</b> — €10</p>' });
  assert.match(raw, /Content-Type: multipart\/alternative; boundary="alt_uuid"/);
  assert.equal(base64Part(raw, 'text/plain'), 'Amount due.');
  assert.equal(base64Part(raw, 'text/html'), '<p>Amount <b>due</b> — €10</p>');
  assert.match(raw, /--alt_uuid--/);
});

test('buildForwardMime omits reply headers for a message without an id', () => {
  const raw = mime({ messageId: '', references: '' });
  assert.doesNotMatch(raw, /In-Reply-To|References/);
});

test('buildForwardMime names the original sender and can leave out the attachment', () => {
  const raw = mime({ originalFrom: 'José <jose@shop.example>', emlBytes: null });
  const [head] = raw.split('\r\n\r\n');
  const from = head.match(/\r\nX-Porter-Original-From: (.+(?:\r\n .+)*)/)[1];
  assert.equal(decodeWords(from.replace(/\r\n /g, '')), 'José <jose@shop.example>');
  assert.doesNotMatch(raw, /original\.eml/);
  assert.ok(raw.endsWith('--mix_uuid--\r\n'));
});

test('withOrigin puts the escaped origin block inside body, or first without one', () => {
  const lines = ['From: A <a@x.example>', 'Subject: 1 < 2'];
  assert.equal(
    code.withOrigin('<html><body class="x"><p>Hi</p></body></html>', lines),
    '<html><body class="x"><div style="font:12px/1.4 sans-serif;color:#555;border-bottom:1px solid #ddd;padding-bottom:8px;margin-bottom:12px">'
      + 'From: A &lt;a@x.example&gt;<br>Subject: 1 &lt; 2</div><p>Hi</p></body></html>',
  );
  assert.match(code.withOrigin('<p>Hi $&</p>', lines), /^<div [^>]+>From: .*<\/div><p>Hi \$&<\/p>$/);
});

test('b64Lines wraps base64 at 76 characters', () => {
  const lines = code.b64Lines('x'.repeat(200)).split('\r\n');
  assert.ok(lines.length > 1);
  lines.forEach((line) => assert.ok(line.length <= 76));
  assert.equal(Buffer.from(lines.join(''), 'base64').toString(), 'x'.repeat(200));
});

test('decodeWebSafe accepts unpadded web-safe base64', () => {
  const text = 'subjects?>>end';
  const encoded = Buffer.from(text).toString('base64url');
  assert.equal(Buffer.from(code.decodeWebSafe(encoded)).toString(), text);
  assert.equal(Buffer.from(code.decodeWebSafe(encoded.replace(/(.{4})/g, '$1\n'))).toString(), text);
  assert.deepEqual([...code.decodeWebSafe('')], []);
});
