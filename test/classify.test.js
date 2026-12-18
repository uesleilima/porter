const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createContext, runInContext } = require('node:vm');

const context = { console };
createContext(context);
runInContext(
  readFileSync(path.join(__dirname, '../code.js'), 'utf8'),
  context,
  { filename: 'code.js' },
);

const { classify } = context;
const mail = (fields) => ({ from: 'billing@example.com', subject: 'Invoice', plain: 'Amount due.', html: '', ...fields });

test('forwards an ordinary invoice', () => {
  assert.equal(classify(mail()), null);
});

test('skips own addresses and blocks known security senders', () => {
  assert.equal(classify(mail({ from: 'Me <main@gmail.com>' }), { own: ['main@gmail.com'] }), 'own');
  assert.equal(classify(mail({ from: 'accounts.google.com' })), 'sender');
  assert.equal(classify(mail({ from: 'security-alert@shop.example' })), 'sender');
});

test('enforces an allowlist when one is configured', () => {
  const onlyFrom = ['example.com'];
  assert.equal(classify(mail(), { onlyFrom }), null);
  assert.equal(classify(mail({ from: 'news@other.test' }), { onlyFrom }), 'not allowlisted');
});

test('blocks auth words in the subject and keeps job titles', () => {
  assert.match(classify(mail({ subject: 'Your login code' })), /^subject: /);
  assert.match(classify(mail({ subject: 'Wachtwoord herstellen' })), /^subject: /);
  assert.equal(classify(mail({ subject: 'Security lead wanted' })), null);
  assert.equal(classify(mail({ subject: 'Information security roundup' })), null);
});

test('blocks reset phrases and leaves a negated security-code footer', () => {
  assert.match(classify(mail({ plain: 'Click here to reset your password' })), /^phrase: /);
  assert.equal(classify(mail({
    plain: 'We never ask you to reveal security codes. Your receipt is attached.',
  })), null);
});

test('blocks a numeric one-time code and ignores tracking numbers', () => {
  assert.equal(classify(mail({ plain: 'Use code 482910 to sign in' })), 'numeric code');
  assert.equal(classify(mail({ plain: 'Your tracking code is 12345678.' })), null);
});

test('blocks verification links the phrase rules do not catch', () => {
  assert.equal(classify(mail({
    plain: 'Continue at https://example.com/verify/email?x=1',
  })), 'auth/reset link');
});
