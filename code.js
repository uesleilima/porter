/**
 * Selective email forwarding for the assistant. Runs on the MAIN account.
 *   configure(dest, own?, onlyFrom?) -> saves email settings in Script Properties
 *   test()                           -> logs what would be forwarded or blocked (sends nothing)
 *   install()                        -> starts forwarding new emails every 5 minutes
 *
 * Script Properties (Project Settings -> Script Properties, or configure()):
 *   DEST_EMAIL  (required) destination assistant email
 *   OWN_EMAILS  (optional) comma-separated own addresses/domains to skip (auto-includes owner + DEST_EMAIL)
 *   ONLY_FROM   (optional) comma-separated allowlist of sender emails/domains
 *
 * Each approved email keeps the original HTML layout when the message has one,
 * and arrives with the raw message attached as original.eml
 * (From, Message-ID, and attachments preserved). The forward also copies
 * In-Reply-To and References from the original, and is sent into that same
 * thread, so a later reply chains back to this conversation.
 */
const BLOCKED_SENDERS = [
  'accounts.google.com', 'noreply-accounts@google.com',
  'forwarding-noreply@google.com', 'gmail-noreply@google.com',
  'id.apple.com', 'accountprotection.microsoft.com',
];
const BLOCKED_LOCAL = /(^|[._+-])(security|seguranca|verify|verification|auth|otp|2fa)($|[._+-])/;

// Patterns run on lowercase text with accents and punctuation stripped.
const SUBJECT_ONLY = [ // broad keywords: subject-only so footers don't block receipts
  /\b(?<!information |cyber |national |social |homeland |food |job )security(?! (?:lead|engineer|architect|analyst|manager|officer|specialist|researcher|conference|summit))\b/,
  /\b(seguranca|password|senha|palavra passe|wachtwoord\w*)\b|beveiliging\w*/, // also inside compounds: accountbeveiligingswaarschuwing
  /\b(verif\w*|authenti\w*|autentic\w*|login|log in|sign in|inloggen|passkeys?|chaves? de acesso|otp|2fa|mfa)\b/,
];

const ANYWHERE = [
  // English
  /\b(one time|temporary|verification|security|login|sign in|access|confirmation|authentication|recovery|backup) (code|password|passcode|pin)s?\b/,
  /\b((reset|change|forgot) (your |the )?password|password (reset|changed))\b/,
  /\b(new (sign in|login|device)|(sign in|login) (attempt|link|alert))\b/,
  /\b((suspicious|unusual) (activity|sign in|login)|account (recovery|locked|has been locked))\b/,
  /\b(verify (your|it s you)|confirm your (e ?mail|identity)|magic link|passkeys?|two factor|2 step)\b/,
  /\b((new|added|created|generated|revoked|removed|exposed|compromised|leaked) .{0,40}?\b(api|ssh|gpg|access) .{0,35}?(key|token)s?|\b(api|ssh|gpg|access) .{0,35}?(key|token)s? (was |has been )?(added|created|generated|revoked|removed|exposed|compromised|leaked))\b/,
  // Portuguese
  /\bcodigo de (verificacao|seguranca|acesso|confirmacao|autenticacao|recuperacao|login)\b|\bcodigo temporari\w*\b/,
  /\b((redefin\w*|alter\w*|esquec\w*|recuper\w*) ((de|a|sua|seu) )*senha|senha (temporaria|de uso unico))\b/,
  /\b(novo (acesso|login|dispositivo|navegador)|(atividade|tentativa) (suspeita|incomum|de login|de acesso))\b/,
  /\b(link (magico|de acesso)|chave (senha|passe)|entrar na sua conta|(verificacao|autenticacao) (em|de) (duas|dois))\b/,
  /\b((verifi\w*|confirm\w*) (a )?(sua identidade|seu e ?mail|sua conta)|conta (foi |foram )?bloqueadas?)\b/,
  // Dutch
  /\b(verificatie|beveiligings|inlog|toegangs|bevestigings|aanmeld|controle|herstel|sms) ?codes?\b/,
  /\b(tijdelijk\w* wachtwoord\w*|eenmalig\w* (code|wachtwoord|inlogcode)|wachtwoord (herstellen|resetten|opnieuw instellen)|(je|jouw|uw) wachtwoord (is |werd )?(gewijzigd|gereset|hersteld|opnieuw ingesteld))\b/,
  /\b((herstel|reset|wijzig) (je|jouw|uw) wachtwoord|nieuwe? (aanmelding|login|inlog|apparaat))\b/,
  /\b((verdachte|ongebruikelijke) (activiteit|aanmelding|inlogpoging)|inlog(link|poging)|magische link)\b/,
  /\b((toegangs|beveiligings|wachtwoord)sleutel|tweestapsverificatie|twee ?factor\w*|digid)\b/,
  /\bbevestig (je|jouw|uw) (e ?mail\w*|identiteit|account)\b/,
];

// 4 to 8 digit number (excluding years) near "code", "código", "pin"...
const CODE_WORD = String.raw`(?:(?<!postal |zip |area |country |promo |discount |coupon |voucher |gift |referral |qr |bar |product |item |order |tracking |color |met de |met )code|(?:verificatie|beveiligings|inlog|toegangs|bevestigings|aanmeld|herstel)code|codigo(?! (?:postal|de rastre\w*|de barras|do pedido|promocional|de desconto))|passcode|pin|otp)`;
const DIGITS = String.raw`(?!(?:19|20)\d\d\b)(?:\d{3} \d{3}|\d{4,8})`;
const OTP = [
  new RegExp(String.raw`\b${CODE_WORD}\b.{0,35}?\b${DIGITS}\b`),
  new RegExp(String.raw`\b${DIGITS}\b(?:\s+(?:is|e)\s+(?:(?:your|the|uw|je|o|seu)\s+){1,2}(?:\w+\s+){0,2})?\s+\b(?:(?:verification|security|login|sign in|access|one time|auth\w*|verificatie|inlog|beveiliging\w*|verificacao|seguranca|acesso)\s+code|(?:verificatie|beveiligings|inlog|toegangs|bevestigings|aanmeld|herstel)code|codigo(?:\s+de\s+\w+)?|passcode|pin|otp)\b`),
];

// "we never ask you to reveal security codes" is a footer, not a code.
const FOOTER_PHRASE = /\b(?:security (?:code|password|passcode|pin)s?|beveiligings ?codes?|verificatie ?codes?|codigos? de (?:seguranca|verificacao|acesso))\b/;
const FOOTER_NEGATION = /\b(?:never|nooit|nunca|jamais|do not|don t|niet vragen|vraag\w* (?:\w+ ){0,3}niet)\b/;

function isFooterWarning(text, index, matchText) {
  if (!FOOTER_PHRASE.test(matchText)) return false;
  const around = text.slice(index, index + matchText.length + 80);
  if (new RegExp(DIGITS).test(around)) return false;
  return FOOTER_NEGATION.test(text.slice(Math.max(0, index - 220), index));
}

// Path segments count: /reset/password and /activate/account, not only hyphenated words.
const LINK = new RegExp(String.raw`https?://[^\s"'<>]*(?:${[
  String.raw`reset[-_/]?(?:password|passwd|pwd)`,
  String.raw`(?:password|passwd|pwd)[-_/]?reset`,
  String.raw`forgot[-_/]?(?:password|passwd|pwd)`,
  String.raw`magic[-_/]?link`,
  String.raw`activat\w*[-_/](?:account|link|token|e[-_]?mail)`,
  String.raw`account[-_/]activat\w*`,
  String.raw`verify[-_/]?(?:e[-_]?mail|account)`,
  String.raw`confirm[-_/]?(?:e[-_]?mail|account)`,
  String.raw`[?&](?:otp|oobcode|token_hash)=`,
  String.raw`(?:reset|magic|auth|login|sign[-_]?in|activat\w*)[^\s"'<>]*[?&](?:token|code)=`,
].join('|')})`, 'i');

const norm = (s) => String(s || '')
  .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const htmlToText = (h) => String(h || '')
  .replace(/<(style|script)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&([a-z])(acute|grave|circ|tilde|cedil|uml);/gi, '$1')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
  .replace(/&[a-z]+;/gi, ' ');

const address = (from) => {
  const m = String(from).match(/<([^<>]+)>\s*$/);
  return (m ? m[1] : String(from)).trim().toLowerCase();
};

const inList = (addr, list) =>
  list.some((e) => addr === e || addr.endsWith('@' + e) || addr.endsWith('.' + e));

const parseList = (val) => String(val || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

/** Loads forwarding config from Script Properties. */
function getConfig() {
  const props = PropertiesService.getScriptProperties().getProperties();
  const dest = String(props.DEST_EMAIL || '').trim();
  if (!dest) {
    throw new Error('Missing DEST_EMAIL in Script Properties. Run configure(destEmail) or set it in Project Settings.');
  }
  let selfEmail = '';
  try {
    selfEmail = Session.getEffectiveUser().getEmail();
  } catch (e) {
    // Ignore if userinfo.email scope is unavailable; OWN_EMAILS still applies.
  }
  const own = [...new Set([
    ...parseList(props.OWN_EMAILS),
    ...parseList(selfEmail),
    dest.toLowerCase(),
  ])];
  const onlyFrom = parseList(props.ONLY_FROM);
  return { dest, own, onlyFrom };
}

/** Saves email forwarding settings to Script Properties. */
function configure(destEmail, ownEmails = '', onlyFrom = '') {
  const dest = String(destEmail || '').trim();
  if (!dest) throw new Error('destEmail is required');
  const props = PropertiesService.getScriptProperties();
  props.setProperty('DEST_EMAIL', dest);
  const setOrClear = (key, raw) => {
    if (raw === undefined || raw === null) return;
    const val = Array.isArray(raw) ? raw.join(',') : String(raw).trim();
    if (val) props.setProperty(key, val);
    else props.deleteProperty(key);
  };
  setOrClear('OWN_EMAILS', ownEmails);
  setOrClear('ONLY_FROM', onlyFrom);
  return getConfig();
}

/** Returns the block reason, or null if the message can be forwarded. */
function classify({ from, subject, plain, html }, { own = [], onlyFrom = [] } = {}) {
  const addr = address(from);
  if (inList(addr, own)) return 'own';
  if (inList(addr, BLOCKED_SENDERS) || BLOCKED_LOCAL.test(addr.split('@')[0])) return 'sender';
  if (onlyFrom.length && !inList(addr, onlyFrom)) return 'not allowlisted';

  const title = norm(subject);
  const texts = [title, norm(plain), norm(htmlToText(html))];
  const first = (patterns, list) => {
    for (const re of patterns) {
      const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
      for (const text of list) {
        global.lastIndex = 0;
        for (let m = global.exec(text); m; m = global.exec(text)) {
          if (!isFooterWarning(text, m.index, m[0])) return m[0];
          if (!m[0]) global.lastIndex++;
        }
      }
    }
    return null;
  };

  let hit;
  if ((hit = first(SUBJECT_ONLY, [title]))) return `subject: ${hit}`;
  if ((hit = first(ANYWHERE, texts))) return `phrase: ${hit}`;
  if (first(OTP, texts)) return 'numeric code';
  if (LINK.test(`${plain} ${html}`.replace(/&amp;/g, '&'))) return 'auth/reset link';
  return null;
}

// ---------- Gmail ----------
const DAY = 864e5;

const verdict = (msg, cfg) => classify({
  from: msg.getFrom(), subject: msg.getSubject(),
  plain: msg.getPlainBody(), html: msg.getBody(),
}, cfg);

const angleId = (value) => {
  const id = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (!id) return '';
  return id[0] === '<' ? id : '<' + id + '>';
};

// References already on the original, plus its own Message-ID.
function referenceIds(existing, messageId) {
  const ids = String(existing || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(angleId);
  if (messageId && !ids.includes(messageId)) ids.push(messageId);
  return ids;
}

function foldHeader(name, value) {
  const parts = String(value || '').split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  const lines = [];
  let line = name + ': ' + parts[0];
  for (let i = 1; i < parts.length; i++) {
    const next = line + ' ' + parts[i];
    if (next.length > 78) {
      lines.push(line);
      line = ' ' + parts[i];
    } else {
      line = next;
    }
  }
  lines.push(line);
  return lines.join('\r\n');
}

// One encoded-word per slice so a multibyte character is never split.
function encodeWords(value) {
  const words = [];
  let chunk = '';
  const flush = () => {
    if (!chunk) return;
    words.push('=?UTF-8?B?' + Utilities.base64Encode(chunk, Utilities.Charset.UTF_8) + '?=');
    chunk = '';
  };
  Array.from(value).forEach((ch) => {
    const next = chunk + ch;
    const encoded = '=?UTF-8?B?' + Utilities.base64Encode(next, Utilities.Charset.UTF_8) + '?=';
    if (encoded.length > 75 && chunk) flush();
    chunk += ch;
  });
  flush();
  return words.join('\r\n ');
}

function headerLine(name, value) {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\t\x20-\x7E]*$/.test(clean)) return name + ': ' + clean;
  return name + ': ' + encodeWords(clean);
}

function b64Lines(data) {
  const b64 = Utilities.base64Encode(data);
  const lines = [];
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.substring(i, i + 76));
  return lines.join('\r\n');
}

function textPart(type, text) {
  return [
    'Content-Type: ' + type + '; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    b64Lines(Utilities.newBlob(String(text || ''), 'text/plain').getBytes()),
  ].join('\r\n');
}

// GmailApp.sendEmail cannot set In-Reply-To or References, and it always
// starts a new thread. The raw send keeps the original Message-ID chain and
// files the sent copy in the original thread.
function buildForwardMime({ to, subject, plain, html, messageId, references, emlBytes }) {
  const mixed = 'mix_' + Utilities.getUuid();
  const headers = ['MIME-Version: 1.0', 'To: ' + to, headerLine('Subject', subject)];
  if (messageId) headers.push('In-Reply-To: ' + messageId);
  const folded = foldHeader('References', references);
  if (folded) headers.push(folded);
  headers.push('Content-Type: multipart/mixed; boundary="' + mixed + '"');

  const lines = [headers.join('\r\n'), '', '--' + mixed];
  if (html) {
    const alt = 'alt_' + Utilities.getUuid();
    lines.push([
      'Content-Type: multipart/alternative; boundary="' + alt + '"',
      '',
      '--' + alt,
      textPart('text/plain', plain),
      '--' + alt,
      textPart('text/html', html),
      '--' + alt + '--',
    ].join('\r\n'));
  } else {
    lines.push(textPart('text/plain', plain));
  }
  lines.push('--' + mixed);
  lines.push([
    'Content-Type: message/rfc822; name="original.eml"',
    'Content-Disposition: attachment; filename="original.eml"',
    'Content-Transfer-Encoding: base64',
    '',
    b64Lines(emlBytes),
  ].join('\r\n'));
  lines.push('--' + mixed + '--', '');
  return lines.join('\r\n');
}

function sendRaw(raw, threadId) {
  const encoded = Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '');
  const post = (id) => {
    const payload = { raw: encoded };
    if (id) payload.threadId = id;
    return UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });
  };
  // A subject Gmail will not thread (for example after trimming) comes back
  // as 400 mentioning the thread id. Send it anyway, with the reply headers still attached.
  let response = post(threadId);
  if (threadId && response.getResponseCode() === 400 && /thread/i.test(response.getContentText())) {
    response = post('');
  }
  const code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Gmail send failed (' + code + '): ' + response.getContentText().slice(0, 300));
  }
}

function forward(msg, dest) {
  const to = String(dest || '').replace(/[\r\n]/g, '').trim();
  if (!to) throw new Error('Missing destination');
  const subject = String(msg.getSubject() || '').slice(0, 250);
  const plain = msg.getPlainBody().slice(0, 50000);
  const htmlBody = msg.getBody() || '';
  // Plain body is the text fallback. HTML keeps tables, bold, links, and hosted images.
  const html = htmlBody.length <= 200000 && /<\/?[a-z]/i.test(htmlBody) ? htmlBody : '';
  const messageId = angleId(msg.getHeader('Message-ID') || msg.getHeader('Message-Id'));
  const references = referenceIds(msg.getHeader('References'), messageId).join(' ');
  const emlBytes = Utilities.newBlob(msg.getRawContent(), 'message/rfc822', 'original.eml').getBytes();
  const raw = buildForwardMime({
    to,
    subject: subject || '(no subject)',
    plain,
    html,
    messageId,
    references,
    emlBytes,
  });
  const threadId = messageId && subject ? String(msg.getThread().getId() || '') : '';
  sendRaw(raw, threadId);
}

function test() {
  const cfg = getConfig();
  const lines = [];
  const log = (line) => {
    console.log(line);
    lines.push(line);
  };
  const threads = GmailApp.search('newer_than:14d', 0, 100);
  let skippedOwn = 0;
  let checked = 0;
  threads.forEach((thread) =>
    thread.getMessages().forEach((msg) => {
      if (msg.isDraft() || inList(address(msg.getFrom()), cfg.own)) {
        skippedOwn++;
        return;
      }
      checked++;
      const reason = verdict(msg, cfg);
      log(`${reason ? `BLOCK (${reason})` : 'FORWARD'} | ${msg.getFrom()} | ${msg.getSubject()}`);
    }));
  if (!checked) {
    log(`No eligible emails in the last 14 days (total threads=${threads.length}, skipped own=${skippedOwn}).`);
    log(`Synthetic block test: ${classify({ from: 'noreply@example.com', subject: 'Your login code', plain: 'Use code 482910 to sign in', html: '' })}`);
    log(`Synthetic forward test: ${classify({ from: 'billing@example.com', subject: 'Your monthly invoice', plain: 'Please find your summary attached.', html: '' }) || 'FORWARD'}`);
  }
  return lines;
}

function install() {
  getConfig(); // fail fast if DEST_EMAIL is not configured
  const props = PropertiesService.getScriptProperties();
  Object.keys(props.getProperties()).forEach((key) => {
    if (key === 'start' || key === 'last' || key.startsWith('m_')) {
      props.deleteProperty(key);
    }
  });
  props.setProperty('start', String(Date.now()));
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'run')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('run').timeBased().everyMinutes(5).create();
}

function run() {
  const cfg = getConfig();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const now = Date.now();
    const start = Number(props.getProperty('start'));
    if (!start) throw new Error('Run install() first');
    const cutoff = Math.max(start, now - 2 * DAY);
    const since = Math.max(Number(props.getProperty('last')) || start, now - DAY) - DAY / 24;
    const blocked = GmailApp.getUserLabelByName('agent/blocked')
      || GmailApp.createLabel('agent/blocked');
    let failed = false;

    for (const thread of GmailApp.search(`after:${Math.floor(since / 1000)}`, 0, 100)) {
      for (const msg of thread.getMessages()) {
        const key = 'm_' + msg.getId();
        if (msg.getDate().getTime() < cutoff || props.getProperty(key)) continue;
        if (msg.isDraft() || inList(address(msg.getFrom()), cfg.own)) continue;
        try {
          if (verdict(msg, cfg)) thread.addLabel(blocked);
          else forward(msg, cfg.dest);
          props.setProperty(key, String(now));
        } catch (e) {
          failed = true; // when in doubt, do not forward; retry on the next run
          console.error(msg.getId(), e);
        }
      }
    }
    if (!failed) props.setProperty('last', String(now));

    Object.entries(props.getProperties()).forEach(([key, at]) => {
      if (key.startsWith('m_') && now - Number(at) > 3 * DAY) props.deleteProperty(key);
    });
  } finally {
    lock.releaseLock();
  }
}