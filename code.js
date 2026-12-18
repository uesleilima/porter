/**
 * Porter forwards approved email to the assistant mailbox. Runs on the MAIN account.
 *   configure(dest, own?, onlyFrom?) -> saves email settings in Script Properties
 *   test()                           -> logs what would be forwarded or blocked (sends nothing)
 *   install()                        -> starts forwarding new emails every 5 minutes
 *   uninstall()                      -> stops forwarding (removes the trigger, keeps settings)
 *   run()                            -> trigger handler: forwards or labels new emails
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
  new RegExp(String.raw`\b${DIGITS}\b(?:\s+(?:is|e)\s+(?:(?:your|the|uw|je|o|seu)\s+){1,2}(?:\w+\s+){0,2})?\s*\b(?:(?:verification|security|login|sign in|access|one time|auth\w*|verificatie|inlog|beveiliging\w*|verificacao|seguranca|acesso)\s+code|(?:verificatie|beveiligings|inlog|toegangs|bevestigings|aanmeld|herstel)code|codigo(?:\s+de\s+\w+)?|passcode|pin|otp)\b`),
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
    const err = new Error('Gmail send failed (' + code + '): ' + response.getContentText().slice(0, 300));
    err.code = code;
    throw err;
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
  const emlBytes = typeof msg.getRawBytes === 'function'
    ? msg.getRawBytes()
    : Utilities.newBlob(msg.getRawContent(), 'message/rfc822', 'original.eml').getBytes();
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
  const items = (listMessages('newer_than:14d', '', 100) || {}).messages || [];
  let skippedOwn = 0;
  let checked = 0;
  items.forEach((item) => {
    let full;
    try {
      full = gmailApi('/messages/' + item.id + '?format=full');
    } catch (e) {
      if (e.code === 404) return;
      throw e;
    }
    const msg = toMessage(item.id, full);
    if ((full.labelIds || []).includes('DRAFT') || inList(address(msg.getFrom()), cfg.own)) {
      skippedOwn++;
      return;
    }
    checked++;
    const reason = verdict(msg, cfg);
    log(`${reason ? `BLOCK (${reason})` : 'FORWARD'} | ${msg.getFrom()} | ${msg.getSubject()}`);
  });
  if (!checked) {
    log(`No eligible emails in the last 14 days (total messages=${items.length}, skipped own=${skippedOwn}).`);
    log(`Synthetic block test: ${classify({ from: 'noreply@example.com', subject: 'Your login code', plain: 'Use code 482910 to sign in', html: '' })}`);
    log(`Synthetic forward test: ${classify({ from: 'billing@example.com', subject: 'Your monthly invoice', plain: 'Please find your summary attached.', html: '' }) || 'FORWARD'}`);
  }
  return lines;
}

function install() {
  getConfig(); // fail fast if DEST_EMAIL is not configured
  const props = PropertiesService.getScriptProperties();
  Object.keys(props.getProperties()).forEach((key) => {
    if (key === 'start' || key === 'last' || key === 'scanned' || key === 'scan_after'
      || key === 'scan_began' || key === 'page' || key.startsWith('m_') || key.startsWith('f_')) {
      props.deleteProperty(key);
    }
  });
  const now = Date.now();
  props.setProperty('start', String(now));
  props.setProperty('scanned', String(now));
  uninstall();
  ScriptApp.newTrigger('run').timeBased().everyMinutes(5).create();
}

function uninstall() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'run')
    .forEach((t) => ScriptApp.deleteTrigger(t));
}

// Reads go through the Gmail API. GmailApp.search of the same day, every 5 minutes,
// burns the Apps Script Gmail quota and then the trigger cannot run until the next day.
function gmailApi(path, options) {
  const response = UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me' + path, Object.assign({
    method: 'get',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true,
  }, options || {}));
  const code = response.getResponseCode();
  const text = response.getContentText() || '';
  if (code >= 200 && code < 300) return text ? JSON.parse(text) : {};
  const err = new Error('Gmail API ' + code + ': ' + text.slice(0, 300));
  err.code = code;
  throw err;
}

function decodeWebSafe(data) {
  const raw = String(data || '').replace(/\s/g, '');
  if (!raw) return [];
  const pad = raw.length % 4 ? '='.repeat(4 - (raw.length % 4)) : '';
  return Utilities.base64Decode(raw.replace(/-/g, '+').replace(/_/g, '/') + pad);
}

function listMessages(q, pageToken, maxResults) {
  let path = '/messages?maxResults=' + maxResults + '&q=' + encodeURIComponent(q);
  if (pageToken) path += '&pageToken=' + encodeURIComponent(pageToken);
  try {
    return gmailApi(path);
  } catch (e) {
    if (pageToken && e.code === 400) return null;
    throw e;
  }
}

function headerMap(payload) {
  const headers = {};
  ((payload && payload.headers) || []).forEach((header) => {
    const name = String(header.name || '').toLowerCase();
    if (!headers[name]) headers[name] = header.value || '';
  });
  return headers;
}

function partBytes(messageId, body) {
  if (!body) return [];
  if (body.data) return decodeWebSafe(body.data);
  if (!body.attachmentId || body.size > 200000) return [];
  const att = gmailApi('/messages/' + messageId + '/attachments/' + encodeURIComponent(body.attachmentId));
  return decodeWebSafe(att.data);
}

function collectText(messageId, part, out) {
  if (!part) return;
  const type = String(part.mimeType || '').toLowerCase();
  if ((type === 'text/plain' || type === 'text/html') && part.body) {
    const text = Utilities.newBlob(partBytes(messageId, part.body)).getDataAsString('UTF-8');
    if (text) {
      if (type === 'text/plain') out.plain = out.plain ? out.plain + '\n' + text : text;
      else out.html = out.html ? out.html + text : text;
    }
  }
  (part.parts || []).forEach((child) => collectText(messageId, child, out));
}

function asMessage(id, meta) {
  let bytes;
  return {
    getFrom: () => meta.from,
    getSubject: () => meta.subject,
    getPlainBody: () => meta.plain,
    getBody: () => meta.html,
    getHeader: (name) => meta.headers[String(name || '').toLowerCase()] || '',
    getRawBytes: () => {
      if (!bytes) bytes = decodeWebSafe(gmailApi('/messages/' + id + '?format=raw').raw);
      return bytes;
    },
    getThread: () => ({ getId: () => meta.threadId }),
  };
}

// Wraps a format=full Gmail API message in the GmailMessage methods verdict() and forward() use.
function toMessage(id, full) {
  const headers = headerMap(full.payload);
  const bodies = { plain: '', html: '' };
  collectText(id, full.payload, bodies);
  return asMessage(id, {
    from: headers.from || '',
    subject: headers.subject || '',
    plain: bodies.plain,
    html: bodies.html,
    headers,
    threadId: full.threadId,
  });
}

// Auth and quota failures must not count as a bad message, or the backlog gets skipped.
function isRetryStop(err) {
  const code = err && err.code;
  if (code === 401 || code === 403 || code === 429 || code === 500 || code === 503) return true;
  const text = String((err && err.message) || err);
  return /permissions are not sufficient|Authorization is required|too many times|Login Required|Invalid Credentials/.test(text);
}

function blockedLabelId(props) {
  const cached = props.getProperty('label_blocked');
  if (cached) return cached;
  const found = (gmailApi('/labels').labels || []).find((label) => label.name === 'agent/blocked');
  const created = found || gmailApi('/labels', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      name: 'agent/blocked',
      labelListVisibility: 'labelShow',
      messageListVisibility: 'show',
    }),
  });
  props.setProperty('label_blocked', created.id);
  return created.id;
}

function markBlocked(props, threadId) {
  const id = blockedLabelId(props);
  try {
    gmailApi('/threads/' + threadId + '/modify', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ addLabelIds: [id] }),
    });
  } catch (e) {
    if (e.code === 400 || e.code === 404) props.deleteProperty('label_blocked');
    throw e;
  }
}

function handleMessage(id, cfg, props, since, now) {
  const key = 'm_' + id;
  if (props.getProperty(key)) return 'skip';
  let full;
  try {
    full = gmailApi('/messages/' + id + '?format=full');
  } catch (e) {
    if (e.code === 404) {
      props.setProperty(key, String(now));
      return 'gone';
    }
    throw e;
  }
  const msg = toMessage(id, full);
  const draft = (full.labelIds || []).includes('DRAFT');
  if ((Number(full.internalDate) || 0) < since || draft || inList(address(msg.getFrom()), cfg.own)) {
    props.setProperty(key, String(now));
    return 'ignore';
  }
  try {
    const reason = verdict(msg, cfg);
    if (reason) {
      markBlocked(props, full.threadId);
      console.log(`BLOCK (${reason}) | ${msg.getFrom()} | ${msg.getSubject()}`);
    } else forward(msg, cfg.dest);
    props.setProperty(key, String(now));
    props.deleteProperty('f_' + id);
    return 'ok';
  } catch (e) {
    if (isRetryStop(e)) throw e;
    const attempts = Number(props.getProperty('f_' + id) || 0) + 1;
    console.error(id, e);
    if (attempts >= 5) {
      props.setProperty(key, String(now));
      props.deleteProperty('f_' + id);
      console.error('stopped retrying ' + id);
      return 'giveup';
    }
    props.setProperty('f_' + id, String(attempts));
    return 'fail';
  }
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

    let scanAfter = props.getProperty('scan_after');
    let token = props.getProperty('page') || '';
    if (!scanAfter) {
      const scanned = Number(props.getProperty('scanned'));
      // install() records `scanned`. With no cursor, start there so older mail is not replayed.
      const floor = scanned ? Math.max(start, scanned - 10 * 60 * 1000) : start;
      scanAfter = String(floor);
      props.setProperty('scan_after', scanAfter);
      props.setProperty('scan_began', String(now));
      token = '';
    }

    const page = listMessages('after:' + Math.floor(Number(scanAfter) / 1000), token, 100);
    if (!page) {
      props.deleteProperty('page');
      props.deleteProperty('scan_after');
      props.deleteProperty('scan_began');
    } else {
      let retry = false;
      let worked = 0;
      let handled = 0;
      (page.messages || []).some((item) => {
        if (worked >= 12) return true;
        const result = handleMessage(item.id, cfg, props, Number(scanAfter), now);
        if (result === 'ok') handled++;
        if (result === 'fail') retry = true;
        if (result !== 'skip') worked++;
        return retry;
      });
      if (handled) console.log('forwarded or blocked ' + handled);
      // A full batch stops mid-page. The next run skips what is already marked.
      if (!retry && worked < 12) {
        if (page.nextPageToken) props.setProperty('page', page.nextPageToken);
        else {
          const began = Number(props.getProperty('scan_began')) || now;
          props.deleteProperty('page');
          props.deleteProperty('scan_after');
          props.deleteProperty('scan_began');
          props.setProperty('scanned', String(began));
        }
      }
    }

    Object.entries(props.getProperties()).forEach(([key, at]) => {
      if (key.startsWith('m_') && now - Number(at) > 3 * DAY) props.deleteProperty(key);
    });
  } finally {
    lock.releaseLock();
  }
}