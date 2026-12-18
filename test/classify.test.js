const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./load');

const { classify } = load();
const mail = (fields) => ({ from: 'billing@example.com', subject: 'Invoice', plain: 'Amount due.', html: '', ...fields });

// Each row: [label, message fields, expected reason (string, RegExp) or null to forward].
const cases = (rows) => rows.forEach(([label, fields, expected, options]) => {
  test(label, () => {
    const reason = classify(mail(fields), options);
    if (expected instanceof RegExp) assert.match(String(reason), expected);
    else assert.equal(reason, expected);
  });
});

test('forwards an ordinary invoice', () => {
  assert.equal(classify(mail()), null);
});

test('tolerates missing fields', () => {
  assert.equal(classify({ from: 'a@b.example' }), null);
});

test('skips own addresses and blocks known security senders', () => {
  assert.equal(classify(mail({ from: 'Me <main@gmail.com>' }), { own: ['main@gmail.com'] }), 'own');
  assert.equal(classify(mail({ from: 'accounts.google.com' })), 'sender');
  assert.equal(classify(mail({ from: 'security-alert@shop.example' })), 'sender');
});

cases([
  ['own match ignores case and display name', { from: 'Me <ME@Example.com>' }, 'own', { own: ['me@example.com'] }],
  ['own domain covers subdomains', { from: 'x@mail.example.com' }, 'own', { own: ['example.com'] }],
  ['own domain does not match a lookalike domain', { from: 'x@notexample.com' }, null, { own: ['example.com'] }],
  ['own wins over a blocked sender', { from: 'otp@example.com' }, 'own', { own: ['example.com'] }],
  ['blocks a subdomain of a blocked sender', { from: 'no-reply@accounts.google.com' }, 'sender'],
  ['blocks an otp local part', { from: 'Shop <otp@shop.example>' }, 'sender'],
  ['blocks a 2fa local part', { from: 'noreply.2fa@shop.example' }, 'sender'],
  ['blocks a Portuguese security local part', { from: 'seguranca@banco.example' }, 'sender'],
  ['keeps local parts that only contain a blocked word', { from: 'authors@books.example' }, null],
  ['keeps a security domain with a neutral local part', { from: 'info@security.example' }, null],
]);

test('enforces an allowlist when one is configured', () => {
  const onlyFrom = ['example.com'];
  assert.equal(classify(mail(), { onlyFrom }), null);
  assert.equal(classify(mail({ from: 'news@other.test' }), { onlyFrom }), 'not allowlisted');
  assert.equal(classify(mail({ from: 'x@mail.example.com' }), { onlyFrom }), null);
  assert.equal(classify(mail({ from: 'x@notexample.com' }), { onlyFrom }), 'not allowlisted');
  assert.equal(classify(mail({ from: 'boss@partner.test' }), { onlyFrom: ['boss@partner.test'] }), null);
});

test('still blocks auth mail from an allowlisted sender', () => {
  assert.equal(classify(mail({ subject: 'Your login code' }), { onlyFrom: ['example.com'] }), 'subject: login');
});

// Subject-only keywords.
cases([
  ['subject: English login', { subject: 'Your login code' }, /^subject: /],
  ['subject: Dutch password reset', { subject: 'Wachtwoord herstellen' }, /^subject: /],
  ['subject: Portuguese verification with accents', { subject: 'Código de verificação' }, 'subject: verificacao'],
  ['subject: Portuguese password', { subject: 'Redefinição de senha' }, 'subject: senha'],
  ['subject: Dutch security compound', { subject: 'Accountbeveiligingswaarschuwing' }, 'subject: beveiligingswaarschuwing'],
  ['subject: passkey', { subject: 'Your passkey was added' }, 'subject: passkey'],
  ['subject: soft hyphen does not hide a keyword', { subject: 'Ver\u00ADification needed' }, 'subject: verification'],
  ['subject: zero-width space does not hide a keyword', { subject: 'pass\u200Bword changed' }, 'subject: password'],
  ['subject: keeps job titles', { subject: 'Security lead wanted' }, null],
  ['subject: keeps security engineer roles', { subject: 'Security engineer role' }, null],
  ['subject: keeps information security news', { subject: 'Information security roundup' }, null],
  ['subject: keeps social security', { subject: 'Social security update' }, null],
  ['body: subject-only words in a footer do not block', { plain: 'Thanks for your order. Manage your password and security settings any time.' }, null],
]);

// Phrases anywhere in the subject or body.
cases([
  ['phrase: English reset', { plain: 'Click here to reset your password' }, /^phrase: /],
  ['phrase: English one-time code in HTML', { html: '<p>Your one-time&nbsp;code</p>' }, 'phrase: one time code'],
  ['phrase: English new SSH key', { plain: 'A new SSH key was added to your account' }, 'phrase: new ssh key'],
  ['phrase: English revoked API token', { plain: 'Your API token has been revoked' }, 'phrase: api token has been revoked'],
  ['phrase: Portuguese verification code', { plain: 'Seu código de verificação é 123456' }, 'phrase: codigo de verificacao'],
  ['phrase: Portuguese forgot password', { plain: 'Esqueceu sua senha?' }, 'phrase: esqueceu sua senha'],
  ['phrase: Portuguese suspicious activity', { plain: 'Atividade suspeita detectada' }, 'phrase: atividade suspeita'],
  ['phrase: Portuguese HTML entities', { html: '<p>C&oacute;digo de verifica&ccedil;&atilde;o</p>' }, 'phrase: codigo de verificacao'],
  ['phrase: Dutch verification code', { plain: 'Uw verificatiecode is 834201' }, 'phrase: verificatiecode'],
  ['phrase: Dutch new sign-in', { subject: 'Nieuwe aanmelding op je account' }, 'phrase: nieuwe aanmelding'],
  ['phrase: Dutch confirm email', { plain: 'Bevestig je e-mailadres' }, 'phrase: bevestig je e mailadres'],
  ['phrase: Dutch two-step verification', { plain: 'Tweestapsverificatie ingeschakeld' }, 'phrase: tweestapsverificatie'],
  ['phrase: DigiD', { plain: 'Log in met DigiD' }, 'phrase: digid'],
  ['phrase: ignores HTML comments', { html: '<!-- verification code 123456 --><p>Hi</p>' }, null],
  ['phrase: ignores style blocks', { html: '<style>.login-code{}</style><p>Thanks</p>' }, null],
]);

// Security-code footers.
cases([
  ['footer: English negated footer is kept', { plain: 'We never ask you to reveal security codes. Your receipt is attached.' }, null],
  ['footer: Portuguese negated footer is kept', { plain: 'Nunca compartilhe seus códigos de segurança. Obrigado pela compra.' }, null],
  ['footer: Dutch negated footer is kept', { plain: 'Wij vragen nooit om je verificatiecode. Bedankt voor je bestelling.' }, null],
  ['footer: a real code after the warning still blocks', { plain: 'We will never ask for your security code. Your code is 482910.' }, /^phrase: /],
  ['footer: a real code before the warning still blocks', { plain: 'Your security code is 482910. We never ask for it.' }, /^phrase: /],
]);

// Numeric codes near a code word.
cases([
  ['otp: code word before digits', { plain: 'Use code 482910 to sign in' }, 'numeric code'],
  ['otp: spaced six-digit code', { plain: 'Your PIN: 551 902' }, 'numeric code'],
  ['otp: English digits before the code word', { plain: '482910 is your passcode' }, 'numeric code'],
  ['otp: English digits before a branded code word', { plain: '482910 is your Acme passcode' }, 'numeric code'],
  ['otp: Portuguese digits before the code word', { plain: '123456 é o seu código' }, 'numeric code'],
  ['otp: Dutch digits before the code word', { plain: '834201 is je pin' }, 'numeric code'],
  ['otp: bare digits followed by otp', { plain: 'Reply 551902 OTP' }, 'numeric code'],
  ['otp: ignores tracking codes', { plain: 'Your tracking code is 12345678.' }, null],
  ['otp: ignores promo codes', { plain: 'Use promo code 12345 for 10% off' }, null],
  ['otp: ignores order codes', { plain: 'Order code 99887766 shipped' }, null],
  ['otp: ignores Portuguese postal codes', { plain: 'Seu código postal é 12345' }, null],
  ['otp: ignores Portuguese order codes', { plain: 'Código do pedido 778899' }, null],
  ['otp: ignores Dutch pay-with-code', { plain: 'Betaal met de code 123456 bij de kassa' }, null],
  ['otp: ignores years', { plain: 'Your PIN 2025 is not valid' }, null],
  ['otp: ignores short numbers', { plain: 'Use code 123 at checkout' }, null],
]);

// Auth and reset links.
cases([
  ['link: verify email path', { plain: 'Continue at https://example.com/verify/email?x=1' }, 'auth/reset link'],
  ['link: reset-password in HTML', { html: '<a href="https://x.example/reset-password?a=1&amp;b=2">here</a>' }, 'auth/reset link'],
  ['link: login token behind an escaped ampersand', { html: '<a href="https://x.example/login?foo=1&amp;token=abc">here</a>' }, 'auth/reset link'],
  ['link: Supabase token_hash', { plain: 'https://app.example/auth/confirm?token_hash=abc' }, 'auth/reset link'],
  ['link: Firebase oobCode', { plain: 'https://x.example/__/auth/action?mode=resetPassword&oobCode=abc' }, 'auth/reset link'],
  ['link: account activation path', { plain: 'https://shop.example/activate-account/xyz' }, 'auth/reset link'],
  ['link: keeps an order link with a code parameter', { plain: 'https://shop.example/account/orders?code=123' }, null],
  ['link: keeps an unsubscribe link', { plain: 'https://shop.example/unsubscribe?token=abc' }, null],
]);
