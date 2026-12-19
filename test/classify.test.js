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
  ['otp: digits before a branded plain code', { plain: '482910 is your Acme code' }, 'numeric code'],
  ['otp: French digits before the code word', { plain: '482910 est votre code' }, 'numeric code'],
  ['otp: German compound code word', { plain: 'Ihr Bestätigungscode: 482910' }, /^(phrase: |numeric code)/],
  ['otp: ignores a zip code after the digits', { plain: '12345 is the zip code for the venue' }, null],
  ['otp: ignores French postal codes', { plain: 'Code postal 75001 Paris' }, null],
  ['otp: ignores French promo codes', { plain: 'Code promo 20250 valable en magasin' }, null],
  ['otp: ignores Spanish discount codes', { plain: 'Tu código de descuento 778899' }, null],
  ['otp: ignores Spanish tracking codes', { plain: 'Código de seguimiento 12345678' }, null],
]);

// HTML that hides a code from a plain-text reading.
cases([
  ['html: hex entities', { plain: '', html: '<p>Your code: &#x34;&#x38;&#x32;&#x39;&#x31;&#x30;</p>' }, 'numeric code'],
  ['html: one digit per cell', { plain: '', html: '<p>Your code</p><table><tr><td>4</td><td>8</td><td> 2 </td><td>9</td><td>1</td><td>0</td></tr></table>' }, 'numeric code'],
  ['html: one entity digit per span', { plain: '', html: 'Your code <span>&#52;</span><span>&#56;</span><span>&#50;</span><span>&#57;</span>' }, 'numeric code'],
  ['html: keeps amounts in separate cells', { plain: '', html: '<td>Betaald met PIN</td><td>12</td><td>50</td>' }, null],
  ['html: out-of-range entity does not throw', { plain: '', html: '<p>&#99999999; hello</p>' }, null],
]);

// German, Spanish, and French.
cases([
  ['de: subject password', { subject: 'Passwort zurücksetzen' }, /^subject: /],
  ['de: subject security alert', { subject: 'Sicherheitswarnung für Ihr Konto' }, /^subject: /],
  ['de: phrase password changed', { plain: 'Ihr Passwort wurde geändert.' }, /^phrase: /],
  ['de: phrase new sign-in', { plain: 'Neue Anmeldung bei Ihrem Konto' }, /^phrase: /],
  ['de: phrase two-factor', { plain: 'Zwei-Faktor-Authentifizierung aktiviert' }, /^phrase: /],
  ['de: keeps work safety news', { subject: 'Arbeitssicherheit im Lager' }, null],
  ['de: keeps event registration', { subject: 'Anmeldung zum Workshop bestätigt' }, null],
  ['es: subject password', { subject: 'Restablece tu contraseña' }, /^subject: /],
  ['es: phrase verification code', { plain: 'Tu código de verificación es 482910' }, /^phrase: /],
  ['es: phrase suspicious activity', { plain: 'Detectamos actividad sospechosa en tu cuenta' }, /^phrase: /],
  ['es: phrase new sign-in', { plain: 'Nuevo inicio de sesión en tu cuenta' }, /^phrase: /],
  ['es: footer is kept', { plain: 'Nunca te pediremos tu código de seguridad. Gracias por tu compra.' }, null],
  ['fr: subject password', { subject: 'Réinitialisation du mot de passe' }, /^subject: /],
  ['fr: phrase verification code', { plain: 'Votre code de vérification : 482910' }, /^phrase: /],
  ['fr: phrase password changed', { plain: 'Votre mot de passe a été modifié.' }, /^phrase: /],
  ['fr: phrase new sign-in', { plain: 'Nouvelle connexion à votre compte' }, /^phrase: /],
  ['fr: footer is kept', { plain: 'Nous ne vous demanderons jamais votre code de sécurité. Merci pour votre commande.' }, null],
  ['fr: keeps social security mail', { subject: 'Votre attestation de sécurité sociale' }, null],
  ['fr: keeps delivery address checks', { plain: 'Merci de confirmer votre adresse de livraison.' }, null],
  ['fr: phrase confirm email address', { plain: 'Confirmez votre adresse e-mail pour continuer' }, /^phrase: /],
  ['es: keeps social security mail', { subject: 'Tu vida laboral - Seguridad Social' }, null],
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
