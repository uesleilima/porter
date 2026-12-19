/**
 * Porter forwards approved email to the assistant mailbox. Runs on the MAIN account.
 *   configure(dest, own?, onlyFrom?, skipLabels?) -> saves email settings in Script Properties
 *   test()      -> logs what would be forwarded or blocked (sends nothing)
 *   install()   -> starts forwarding new emails every 5 minutes
 *   uninstall() -> stops forwarding (removes the trigger, keeps settings)
 *   run()       -> trigger handler: forwards or labels new emails
 *
 * Script Properties (Project Settings -> Script Properties, or configure()):
 *   DEST_EMAIL  (required) destination assistant email
 *   OWN_EMAILS  (optional) comma-separated own addresses/domains to skip (auto-includes owner + DEST_EMAIL)
 *   ONLY_FROM   (optional) comma-separated allowlist of sender emails/domains
 *   SKIP_LABELS (optional) comma-separated Gmail categories or label ids to leave alone (promotions, social, Label_12)
 *   KEEP_SENT   (optional) true keeps each forward's Sent copy in the original thread (default: deleted)
 *
 * Each approved email keeps the original HTML layout when the message has one,
 * starts with a short block naming the original sender, recipients, and date,
 * and arrives with the raw message attached as original.eml
 * (From, Message-ID, and attachments preserved). The forward also copies
 * In-Reply-To and References from the original, so a later reply chains back
 * to this conversation. Unless KEEP_SENT is true, the forward is sent outside
 * the original thread and its Sent copy is deleted on the next run, so the main
 * inbox shows only the original. With KEEP_SENT it is sent into that thread and kept.
 *
 * Labels on the main account: agent/blocked (held back), agent/failed (gave up
 * after retries). Put agent/forward on a thread to forward its held message anyway.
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
  /\b(sicherheits?\w*|passwort\w*|kennwort\w*)\b/, // German; compounds such as arbeitssicherheit have no boundary
  /\b(seguridad(?! social)|contrasena\w*|inicio de sesion|iniciar sesion)\b/, // Spanish
  /\b(securite(?! sociale| routiere)|mot de passe)\b/, // French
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
  // German
  /\b(bestatigungs|sicherheits|verifizierungs|anmelde|zugangs|einmal|wiederherstellungs)codes?\b|\beinmal ?passw\w*\b/,
  /\b((passwort|kennwort) (zurucksetzen|vergessen|andern)|(ihr|dein) (passwort|kennwort) (wurde |ist )?(geandert|zuruckgesetzt))\b/,
  /\b(neue anmeldung|anmeldeversuch\w*|anmeldelink|(verdachtige|ungewohnliche) (aktivitat|anmeldung\w*))\b/,
  /\b(zwei ?faktor\w*|2 faktor\w*|zweistufige (verifizierung|authentifizierung|anmeldung)|bestatige(n sie ihre| deine) (e ?mail\w*|identitat|konto)|konto (wurde )?gesperrt|kontowiederherstellung)\b/,
  // Spanish
  /\bcodigo (?:de )?(?:verificacion|seguridad|acceso|confirmacion|autenticacion|recuperacion|inicio de sesion|un solo uso)\b/,
  /\b((restablec\w*|cambi\w*|olvid\w*|recuper\w*) (de )?((tu|su|la) )*contrasena|contrasena (temporal|cambiada|actualizada|restablecida))\b/,
  /\b(nuevo inicio de sesion|inicio de sesion (nuevo|sospechoso|inusual)|intento de inicio de sesion|actividad (sospechosa|inusual))\b/,
  /\b((verific|confirm)\w* (tu|su) (identidad|correo|cuenta)|(autenticacion|verificacion) en dos (pasos|factores)|cuenta bloqueada|enlace (magico|de acceso))\b/,
  // French
  /\bcode (de verification|de securite|d acces|de confirmation|d authentification|de connexion|a usage unique|temporaire)\b/,
  /\b((reinitialis\w*|modifi\w*|chang\w*|oubli\w*|recuper\w*) ((de|du|le|la|votre|ton|mon) )*mot de passe|mot de passe (a ete |est )?(temporaire|oublie|modifie|reinitialise|change|a usage unique))\b/,
  /\b(nouvelle connexion|tentative de connexion|(connexion|activite) (suspecte|inhabituelle)|lien (de connexion|magique))\b/,
  /\b((verifiez|confirmez|verifier|confirmer) (votre|ton|ta) (identite|adresse (e ?mail|electronique)|e ?mail|compte)|double authentification|authentification a (deux|2) facteurs|validation en deux etapes|compte (bloque|verrouille))\b/,
];

// 4 to 8 digit number (excluding years) near "code", "código", "pin"...
const CODE_COMPOUND = String.raw`(?:verificatie|beveiligings|inlog|toegangs|bevestigings|aanmeld|herstel|bestatigungs|sicherheits|verifizierungs|anmelde|zugangs|einmal)code`;
const CODE_WORD = String.raw`(?:(?<!postal |zip |area |country |promo |discount |coupon |voucher |gift |referral |qr |bar |product |item |order |tracking |color |met de |met )code(?! (?:postal|promo\w*|de (?:reduction|reduc|parrainage|suivi)|client|article|produit))|${CODE_COMPOUND}|codigo(?! (?:postal|de rastre\w*|de barras|do pedido|del pedido|de pedido|de seguimiento|de envio|promocional|de desconto|de descuento|de cupon))|passcode|pin|otp)`;
const DIGITS = String.raw`(?!(?:19|20)\d\d\b)(?:\d{3} \d{3}|\d{4,8})`;
const OTP = [
  new RegExp(String.raw`\b${CODE_WORD}\b.{0,35}?\b${DIGITS}\b`),
  new RegExp(String.raw`\b${DIGITS}\b(?:\s+(?:is|e)\s+(?:(?:your|the|uw|je|o|seu)\s+){1,2}(?:\w+\s+){0,2})?\s*\b(?:(?:verification|security|login|sign in|access|one time|auth\w*|verificatie|inlog|beveiliging\w*|verificacao|seguranca|acesso)\s+code|${CODE_COMPOUND}|codigo(?:\s+de\s+\w+)?|passcode|pin|otp)\b`),
  // "482910 is your Acme code", "482910 est votre code"
  new RegExp(String.raw`\b${DIGITS}\s+(?:is|e|es|est|ist)\s+(?:(?:your|the|uw|je|o|seu|tu|su|el|votre|ton|le|ihr|dein|der)\s+){1,2}(?:\w+\s+){0,2}?${CODE_WORD}\b`),
];

// "we never ask you to reveal security codes" is a footer, not a code.
const FOOTER_PHRASE = /\b(?:security (?:code|password|passcode|pin)s?|beveiligings ?codes?|verificatie ?codes?|codigos? de (?:seguranca|verificacao|acesso|seguridad|verificacion|acceso)|codes? de (?:securite|verification)|(?:sicherheits|bestatigungs)codes?)\b/;
const FOOTER_NEGATION = /\b(?:never|nooit|nunca|jamais|niemals|nie|do not|don t|niet vragen|vraag\w* (?:\w+ ){0,3}niet)\b/;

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

// A decoded < or > must not open a fake tag.
const charRef = (n) => (n > 0 && n <= 0x10ffff && n !== 60 && n !== 62 ? String.fromCodePoint(n) : ' ');

// One digit per element, as in OTP boxes: <td>4</td><td>8</td>... reads as 48...
function joinDigitCells(html) {
  const tokens = html.split(/(<[^>]*>)/); // even indexes are text, odd are tags
  let run = [];
  const flush = () => {
    if (run.length >= 4 && run.length <= 8) {
      tokens[run[0]] = ' ' + run.map((i) => tokens[i].trim()).join('') + ' ';
      run.slice(1).forEach((i) => { tokens[i] = ''; });
    }
    run = [];
  };
  for (let i = 0; i < tokens.length; i += 2) {
    if (/^\s*\d\s*$/.test(tokens[i])) run.push(i);
    else if (tokens[i].trim()) flush();
  }
  flush();
  return tokens.join('');
}

const htmlToText = (h) => joinDigitCells(String(h || '')
  .replace(/<(style|script)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, ' ')
  .replace(/&([a-z])(acute|grave|circ|tilde|cedil|uml);/gi, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => charRef(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => charRef(Number(n)))
  .replace(/&[a-z]+;/gi, ' '))
  .replace(/<[^>]+>/g, ' ');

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

const CATEGORIES = ['personal', 'social', 'promotions', 'updates', 'forums'];

// "promotions" -> CATEGORY_PROMOTIONS, "label_12" -> Label_12, "inbox" -> INBOX.
const parseLabels = (val) => String(val || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => {
    if (CATEGORIES.includes(s.toLowerCase())) return 'CATEGORY_' + s.toUpperCase();
    if (/^label_/i.test(s)) return 'Label_' + s.slice(6);
    return s.toUpperCase();
  });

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
  const skipLabels = parseLabels(props.SKIP_LABELS);
  const keepSent = /^(true|yes|1)$/i.test(String(props.KEEP_SENT || '').trim());
  return { dest, own, onlyFrom, skipLabels, keepSent };
}

/** Saves email forwarding settings to Script Properties. */
function configure(destEmail, ownEmails = '', onlyFrom = '', skipLabels, keepSent) {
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
  setOrClear('SKIP_LABELS', skipLabels);
  setOrClear('KEEP_SENT', keepSent === false ? '' : keepSent);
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
const OVERLAP = 10 * 60 * 1000;
const BATCH = 12;
const MAX_ATTEMPTS = 5;
// base64 adds a third, so a bigger original.eml would push the forward past Gmail's 25 MB limit.
const MAX_EML_BYTES = 15 * 1024 * 1024;
const LABELS = { blocked: 'agent/blocked', failed: 'agent/failed', release: 'agent/forward' };
const SYSTEM_SKIP = ['SENT', 'DRAFT', 'CHAT', 'SPAM', 'TRASH'];
const EXCLUDE_QUERY = '-in:sent -in:drafts -in:chats';

const isSkipped = (labelIds, cfg) => (labelIds || [])
  .some((l) => SYSTEM_SKIP.includes(l) || ((cfg && cfg.skipLabels) || []).includes(l));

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
function buildForwardMime({ to, subject, plain, html, messageId, references, originalFrom, emlBytes }) {
  const mixed = 'mix_' + Utilities.getUuid();
  const headers = ['MIME-Version: 1.0', 'To: ' + to, headerLine('Subject', subject)];
  if (messageId) headers.push('In-Reply-To: ' + messageId);
  const folded = foldHeader('References', references);
  if (folded) headers.push(folded);
  if (originalFrom) headers.push(headerLine('X-Porter-Original-From', originalFrom));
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
  if (emlBytes) {
    lines.push('--' + mixed);
    lines.push([
      'Content-Type: message/rfc822; name="original.eml"',
      'Content-Disposition: attachment; filename="original.eml"',
      'Content-Transfer-Encoding: base64',
      '',
      b64Lines(emlBytes),
    ].join('\r\n'));
  }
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
  const text = response.getContentText() || '';
  return text ? JSON.parse(text) : {};
}

// The forward goes out from the main account, so Gmail files a Sent copy. Unless KEEP_SENT is set,
// that copy is sent outside the original thread and deleted. Gmail answers 500 to a delete
// right after the send, so the id is saved as d_<id> and deleted on the next run.
function queueSentCopy(id) {
  if (id) PropertiesService.getScriptProperties().setProperty('d_' + id, '0');
}

// Deletes the Sent copies queued by earlier runs. A copy that still fails after MAX_ATTEMPTS is left alone.
function dropSentCopies(props) {
  const keys = Object.keys(props.getProperties()).filter((key) => key.startsWith('d_'));
  for (const key of keys) {
    const id = key.slice(2);
    try {
      gmailApi('/messages/' + encodeURIComponent(id), { method: 'delete' });
      props.deleteProperty(key);
    } catch (e) {
      if (e.code === 404) {
        props.deleteProperty(key);
        continue;
      }
      const attempts = Number(props.getProperty(key) || 0) + 1;
      console.log('Could not delete the sent copy ' + id + ' (attempt ' + attempts + '): ' + e.message);
      if (attempts >= MAX_ATTEMPTS) props.deleteProperty(key);
      else props.setProperty(key, String(attempts));
      if ([401, 403, 429].includes(e.code)) return; // auth or quota: the next run tries again
    }
  }
}

// Who wrote the mail, at the top of the forward, so the assistant does not have to open original.eml.
function originLines(msg, note) {
  const lines = ['---------- Forwarded by Porter ----------'];
  [
    ['From', msg.getFrom()],
    ['To', msg.getHeader('To')],
    ['Cc', msg.getHeader('Cc')],
    ['Date', msg.getHeader('Date')],
    ['Subject', msg.getSubject()],
  ].forEach(([name, value]) => {
    const clean = String(value || '').replace(/\s+/g, ' ').trim();
    if (clean) lines.push(name + ': ' + clean);
  });
  if (note) lines.push(note);
  return lines;
}

const escapeHtml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function withOrigin(html, lines) {
  const block = '<div style="font:12px/1.4 sans-serif;color:#555;border-bottom:1px solid #ddd;'
    + 'padding-bottom:8px;margin-bottom:12px">' + lines.map(escapeHtml).join('<br>') + '</div>';
  return /<body\b[^>]*>/i.test(html) ? html.replace(/<body\b[^>]*>/i, (tag) => tag + block) : block + html;
}

function forward(msg, dest, size, keepSent) {
  const to = String(dest || '').replace(/[\r\n]/g, '').trim();
  if (!to) throw new Error('Missing destination');
  const subject = String(msg.getSubject() || '').slice(0, 250);
  const htmlBody = msg.getBody() || '';
  // Plain body is the text fallback. HTML keeps tables, bold, links, and hosted images.
  const html = htmlBody.length <= 200000 && /<\/?[a-z]/i.test(htmlBody) ? htmlBody : '';
  const messageId = angleId(msg.getHeader('Message-ID') || msg.getHeader('Message-Id'));
  const references = referenceIds(msg.getHeader('References'), messageId).join(' ');
  const attach = !(Number(size) > MAX_EML_BYTES);
  const note = attach ? '' : `original.eml omitted: the message is ${(Number(size) / 1048576).toFixed(1)} MB. Open it in the main mailbox.`;
  const origin = originLines(msg, note);
  let emlBytes = null;
  if (attach) {
    emlBytes = typeof msg.getRawBytes === 'function'
      ? msg.getRawBytes()
      : Utilities.newBlob(msg.getRawContent(), 'message/rfc822', 'original.eml').getBytes();
  }
  const raw = buildForwardMime({
    to,
    subject: subject || '(no subject)',
    plain: origin.join('\n') + '\n\n' + msg.getPlainBody().slice(0, 50000),
    html: html ? withOrigin(html, origin) : '',
    messageId,
    references,
    originalFrom: msg.getFrom(),
    emlBytes,
  });
  // Only a kept Sent copy goes into the original thread. One that will be deleted stays out of it,
  // so it never shows in the main inbox. Replies still thread through In-Reply-To and References.
  const threadId = keepSent && messageId && subject ? String(msg.getThread().getId() || '') : '';
  const sent = sendRaw(raw, threadId);
  if (!keepSent) queueSentCopy(sent.id);
}

function test() {
  const cfg = getConfig();
  const lines = [];
  const log = (line) => {
    console.log(line);
    lines.push(line);
  };
  const items = (listMessages('newer_than:14d ' + EXCLUDE_QUERY, '', 100) || {}).messages || [];
  let skipped = 0;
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
    if (isSkipped(full.labelIds, cfg) || inList(address(msg.getFrom()), cfg.own)) {
      skipped++;
      return;
    }
    checked++;
    const reason = verdict(msg, cfg);
    log(`${reason ? `BLOCK (${reason})` : 'FORWARD'} | ${msg.getFrom()} | ${msg.getSubject()}`);
  });
  if (!checked) {
    log(`No eligible emails in the last 14 days (total messages=${items.length}, skipped=${skipped}).`);
    log(`Synthetic block test: ${classify({ from: 'noreply@example.com', subject: 'Your login code', plain: 'Use code 482910 to sign in', html: '' })}`);
    log(`Synthetic forward test: ${classify({ from: 'billing@example.com', subject: 'Your monthly invoice', plain: 'Please find your summary attached.', html: '' }) || 'FORWARD'}`);
  }
  return lines;
}

// Run state kept in Script Properties. q_<id> queued, done (recent handled ids), f_<key> failures, r_<threadId> release,
// d_<id> Sent copies to delete.
// LEGACY_KEYS are the time cursor from before the History API.
const LEGACY_KEYS = ['start', 'last', 'scanned', 'scan_after', 'scan_began', 'page'];
const STATE_KEYS = [...LEGACY_KEYS, 'history_id', 'history_page', 'synced', 'resync_after', 'resync_page', 'resync_seq', 'done'];

function install() {
  getConfig(); // fail fast if DEST_EMAIL is not configured
  const props = PropertiesService.getScriptProperties();
  Object.keys(props.getProperties()).forEach((key) => {
    if (STATE_KEYS.includes(key) || /^(?:[mfqr]|label)_/.test(key)) props.deleteProperty(key);
  });
  props.setProperty('history_id', String(gmailApi('/profile').historyId));
  props.setProperty('synced', String(Date.now()));
  labelId(props, LABELS.release); // create it now so it can be applied by hand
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

const gmailPost = (path, body) => gmailApi(path, {
  method: 'post',
  contentType: 'application/json',
  payload: JSON.stringify(body),
});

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

// Auth, quota, and server failures must not count as a bad message, or the backlog gets skipped.
function isRetryStop(err) {
  const code = err && err.code;
  if ([401, 403, 429, 500, 502, 503, 504].includes(code)) return true;
  const text = String((err && err.message) || err);
  return /permissions are not sufficient|Authorization is required|too many times|Login Required|Invalid Credentials/.test(text);
}

const labelKey = (name) => 'label_' + name.split('/').pop();

/** Returns the id of a Porter label, creating it unless `create` is false (then '' when missing). */
function labelId(props, name, create = true) {
  const cached = props.getProperty(labelKey(name));
  if (cached) return cached;
  const labels = gmailApi('/labels').labels || [];
  Object.values(LABELS).forEach((n) => {
    const found = labels.find((label) => label.name === n);
    if (found) props.setProperty(labelKey(n), found.id);
  });
  let id = props.getProperty(labelKey(name));
  if (!id && create) {
    id = gmailPost('/labels', { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' }).id;
    props.setProperty(labelKey(name), id);
  }
  return id || '';
}

// Labels go on the message, so a release can tell the held message from the rest of its thread.
function labelMessage(props, id, name) {
  try {
    gmailPost('/messages/' + id + '/modify', { addLabelIds: [labelId(props, name)] });
  } catch (e) {
    if (e.code === 400 || e.code === 404) props.deleteProperty(labelKey(name));
    throw e;
  }
}

// History reports a message once, so this only catches overlaps (resync, a dropped history page,
// a release of a queued message). One property with the latest ids keeps Script Properties readable.
const DONE_MAX = 400; // 400 ids of 16 characters stay under the 9 KB limit of one property

function doneIds(raw) {
  try {
    const ids = JSON.parse(raw || '[]');
    return Array.isArray(ids) ? ids : [];
  } catch (e) {
    return [];
  }
}

function done(props, id) {
  const ids = doneIds(props.getProperty('done')).filter((x) => x !== id);
  ids.push(id);
  props.setProperty('done', JSON.stringify(ids.slice(-DONE_MAX)));
  props.deleteProperty('q_' + id);
  props.deleteProperty('f_' + id);
}

function enqueue(props, known, id, seq) {
  if (!known._done) known._done = new Set(doneIds(known.done));
  if (!id || known._done.has(id) || known['q_' + id]) return;
  known['q_' + id] = String(seq);
  props.setProperty('q_' + id, String(seq));
}

/** Runs `work`. A failure is retried on later runs, MAX_ATTEMPTS times in all, then `giveUp` runs. */
function attempt(props, failKey, work, finish, giveUp) {
  try {
    work();
    finish();
    return 'ok';
  } catch (e) {
    if (isRetryStop(e)) throw e;
    console.error(failKey, e);
    const attempts = Number(props.getProperty(failKey) || 0) + 1;
    if (attempts < MAX_ATTEMPTS) {
      props.setProperty(failKey, String(attempts));
      return 'fail';
    }
    console.error('stopped retrying ' + failKey);
    try {
      giveUp();
    } catch (err) {
      if (isRetryStop(err)) throw err;
      console.error(err);
    }
    finish();
    return 'giveup';
  }
}

function handleMessage(id, cfg, props) {
  let full;
  try {
    full = gmailApi('/messages/' + id + '?format=full');
  } catch (e) {
    if (e.code === 404) {
      done(props, id);
      return 'gone';
    }
    throw e;
  }
  const msg = toMessage(id, full);
  if (isSkipped(full.labelIds, cfg) || inList(address(msg.getFrom()), cfg.own)) {
    done(props, id);
    return 'ignore';
  }
  return attempt(props, 'f_' + id, () => {
    const reason = verdict(msg, cfg);
    if (reason) {
      labelMessage(props, id, LABELS.blocked);
      console.log(`BLOCK (${reason}) | ${msg.getFrom()} | ${msg.getSubject()}`);
    } else forward(msg, cfg.dest, full.sizeEstimate, cfg.keepSent);
  }, () => done(props, id), () => labelMessage(props, id, LABELS.failed));
}

// agent/forward was put on a thread by hand: forward its held messages, or else its newest incoming one.
// The picked ids are saved in r_<threadId>, so a retry finishes the same messages and nothing else.
function releaseThread(threadId, cfg, props) {
  const key = 'r_' + threadId;
  const finish = () => {
    props.deleteProperty(key);
    props.deleteProperty('f_' + key);
  };
  const held = [labelId(props, LABELS.blocked, false), labelId(props, LABELS.failed, false)].filter(Boolean);
  const saved = props.getProperty(key);
  let ids = saved && saved[0] === '[' ? JSON.parse(saved) : null;
  if (!ids) {
    let thread;
    try {
      thread = gmailApi('/threads/' + threadId + '?format=minimal');
    } catch (e) {
      if (e.code === 404) {
        finish();
        return 1;
      }
      throw e;
    }
    const incoming = (thread.messages || []).filter((m) => !(m.labelIds || []).some((l) => SYSTEM_SKIP.includes(l)));
    const marked = incoming.filter((m) => (m.labelIds || []).some((l) => held.includes(l)));
    ids = (marked.length ? marked : incoming.slice(-1)).map((m) => m.id);
    props.setProperty(key, JSON.stringify(ids));
  }
  const count = Math.max(ids.length, 1);
  attempt(props, 'f_' + key, () => {
    while (ids.length) {
      const id = ids[0];
      let full = null;
      try {
        full = gmailApi('/messages/' + id + '?format=full');
      } catch (e) {
        if (e.code !== 404) throw e;
      }
      if (full) {
        const msg = toMessage(id, full);
        if (!inList(address(msg.getFrom()), cfg.own)) forward(msg, cfg.dest, full.sizeEstimate, cfg.keepSent);
        const remove = (full.labelIds || []).filter((l) => held.includes(l));
        if (remove.length) gmailPost('/messages/' + id + '/modify', { removeLabelIds: remove });
        console.log(`RELEASE | ${msg.getFrom()} | ${msg.getSubject()}`);
      }
      done(props, id);
      ids.shift();
      props.setProperty(key, JSON.stringify(ids));
    }
    gmailPost('/threads/' + threadId + '/modify', { removeLabelIds: [labelId(props, LABELS.release)] });
  }, finish, () => {});
  return count;
}

// Without a usable historyId (the first run after upgrading from the time cursor, or an id
// Gmail no longer keeps), new mail is found by search from `since`, a few pages per run.
function startResync(props, since, now) {
  props.setProperty('history_id', String(gmailApi('/profile').historyId)); // first, so nothing lands in the gap
  props.setProperty('synced', String(now));
  props.deleteProperty('history_page');
  props.setProperty('resync_after', String(Math.floor(since / 1000)));
  props.setProperty('resync_seq', String(now));
  props.deleteProperty('resync_page');
  console.log('resyncing mail since ' + new Date(since).toISOString());
}

function continueResync(props) {
  const after = props.getProperty('resync_after');
  if (!after) return;
  const known = props.getProperties();
  let token = known.resync_page || '';
  // Search lists newest first, so each older message gets a lower sequence and is handled earlier.
  let seq = Number(known.resync_seq) || Date.now();
  for (let pages = 0; pages < 5; pages++) {
    const page = listMessages(`after:${after} ${EXCLUDE_QUERY}`, token, 100);
    (page && page.messages || []).forEach((m) => enqueue(props, known, m.id, seq--));
    props.setProperty('resync_seq', String(seq));
    token = (page && page.nextPageToken) || '';
    if (!token) {
      ['resync_after', 'resync_page', 'resync_seq'].forEach((key) => props.deleteProperty(key));
      console.log('resync finished');
      return;
    }
    props.setProperty('resync_page', token);
  }
}

// Queues each message added since the saved historyId, and each thread labelled agent/forward.
function sync(props, cfg, now) {
  const start = props.getProperty('history_id');
  if (!start) {
    const legacy = Number(props.getProperty('scan_after') || props.getProperty('scanned') || props.getProperty('start'));
    if (!legacy) throw new Error('Run install() first');
    startResync(props, legacy - OVERLAP, now);
    LEGACY_KEYS.forEach((key) => props.deleteProperty(key));
    continueResync(props);
    return;
  }
  continueResync(props);
  const release = labelId(props, LABELS.release);
  const known = props.getProperties();
  let token = known.history_page || '';
  let seq = now;
  for (let pages = 0; pages < 20; pages++) {
    let page;
    try {
      page = gmailApi('/history?startHistoryId=' + encodeURIComponent(start)
        + '&historyTypes=messageAdded&historyTypes=labelAdded&maxResults=500'
        + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    } catch (e) {
      // Gmail keeps history for about a week. After that the id is rejected with 404.
      if (e.code === 404) {
        startResync(props, (Number(known.synced) || now - DAY) - OVERLAP, now);
        continueResync(props);
        return;
      }
      if (e.code === 400 && token) {
        props.deleteProperty('history_page');
        return;
      }
      throw e;
    }
    (page.history || []).forEach((record) => {
      (record.messagesAdded || []).forEach(({ message }) => {
        if (message && !isSkipped(message.labelIds, cfg)) enqueue(props, known, message.id, seq++);
      });
      (record.labelsAdded || []).forEach(({ message, labelIds }) => {
        const key = 'r_' + (message && message.threadId);
        if (message && (labelIds || []).includes(release) && !known[key]) {
          known[key] = '*';
          props.setProperty(key, '*');
        }
      });
    });
    token = page.nextPageToken || '';
    if (!token) {
      props.setProperty('history_id', String(page.historyId || start));
      props.setProperty('synced', String(now));
      props.deleteProperty('history_page');
      return;
    }
    props.setProperty('history_page', token);
  }
}

// Releases first, then the queue in arrival order, BATCH items per run in all.
function drain(props, cfg) {
  const all = props.getProperties();
  const releases = Object.keys(all).filter((key) => key.startsWith('r_')).map((key) => key.slice(2));
  const queue = Object.keys(all)
    .filter((key) => key.startsWith('q_'))
    .sort((a, b) => Number(all[a]) - Number(all[b]) || (a < b ? -1 : 1))
    .map((key) => key.slice(2));
  let worked = 0;
  let handled = 0;
  for (const threadId of releases) {
    if (worked >= BATCH) return;
    worked += releaseThread(threadId, cfg, props);
  }
  for (const id of queue) {
    if (worked >= BATCH) break;
    if (!props.getProperty('q_' + id)) continue; // a release above already handled it
    if (handleMessage(id, cfg, props) === 'ok') handled++;
    worked++;
  }
  if (handled) console.log('forwarded or blocked ' + handled);
}

function run() {
  const cfg = getConfig();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const now = Date.now();
    dropSentCopies(props); // before drain, so only copies sent by earlier runs are deleted
    sync(props, cfg, now);
    drain(props, cfg);
    // Older versions kept one m_<id> property per handled message.
    Object.keys(props.getProperties()).forEach((key) => {
      if (key.startsWith('m_')) props.deleteProperty(key);
    });
  } finally {
    lock.releaseLock();
  }
}
