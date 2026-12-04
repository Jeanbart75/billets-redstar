/**
 * Red Star, billets pour les clebards : back-end Google Apps Script.
 *
 * Ajouter aussi rules.js sous le nom Rules.gs dans ce projet.
 * 1. Coller ce fichier dans Extensions > Apps Script du Google Sheet.
 * 2. Exécuter une fois la fonction « setup » (crée les onglets et préremplit).
 * 3. Déployer > Nouveau déploiement > Application Web
 *    (Exécuter en tant que : moi ; Qui a accès : tout le monde).
 *
 * Le Sheet est un simple stockage : la page web rejoue l'onglet « Actions »
 * pour calculer la répartition (fichier rules.js). Ce script ne fait que
 * quelques contrôles de base (noms uniques, ouverture, coup d'envoi).
 */

var SHEET_MEMBERS = 'Membres';
var SHEET_MATCHES = 'Matchs';
var SHEET_ACTIONS = 'Actions';

var MEMBER_HEADERS = ['id', 'nom', 'type', 'lienPaiement', 'ajouteLe'];
var MATCH_HEADERS = ['id', 'adversaire', 'competition', 'date', 'heure', 'ouvertureBilletterie', 'ajouteLe'];
var ACTION_HEADERS = ['seq', 'horodatage', 'quand', 'matchId', 'type', 'membreId', 'parId', 'cibleId', 'placeId', 'valeur'];

var TZ = 'Europe/Paris';

var SEASON_MATCHES = [
  ['Pau', '2026-11-20', '20:00'],
  ['Grenoble', '2026-12-12', ''],
  ['Annecy', '2027-01-15', ''],
  ['Laval', '2027-01-29', ''],
  ['Montpellier', '2027-02-05', ''],
  ['Guingamp', '2027-02-26', ''],
  ['Dijon', '2027-03-12', ''],
  ['Boulogne', '2027-04-02', ''],
  ['Nantes', '2027-04-16', ''],
  ['Rodez', '2027-04-23', ''],
  ['Dunkerque', '2027-05-07', ''],
  ['Clermont', '2027-05-22', '']
];

// Actions qui disent si un abonné vient ou non : refusées pour un non-abonné.
var PRESENCE_TYPES = ['declare', 'confirm', 'unconfirm', 'setAbsent'];
var MATCH_EVENT_TYPES = ['register', 'unregister', 'declare', 'addGuest', 'addBought', 'addBoughtSeats', 'confirm', 'unconfirm', 'setAbsent', 'move', 'takeSeat', 'setBought', 'setPaid', 'setRefunded', 'withdrawOffer', 'attachTicket'];

// ---------- Installation ----------

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(TZ);

  var members = ensureSheet_(ss, SHEET_MEMBERS, MEMBER_HEADERS);
  if (members.getLastRow() < 2) {
    var now = nowText_();
    var rows = [];
    for (var i = 1; i <= 9; i++) rows.push([newId_('a'), 'Abonné ' + i, 'abonné', '', now]);
    members.getRange(2, 1, rows.length, MEMBER_HEADERS.length).setValues(rows);
  }

  var matches = ensureSheet_(ss, SHEET_MATCHES, MATCH_HEADERS);
  if (matches.getLastRow() < 2) {
    var now2 = nowText_();
    var mrows = SEASON_MATCHES.map(function (m) { return [newId_('m'), m[0], 'Ligue 2', m[1], m[2], '', now2]; });
    matches.getRange(2, 1, mrows.length, MATCH_HEADERS.length).setValues(mrows);
  }

  ensureSheet_(ss, SHEET_ACTIONS, ACTION_HEADERS);

  var first = ss.getSheetByName('Feuille 1') || ss.getSheetByName('Sheet1');
  if (first && first.getLastRow() === 0 && ss.getSheets().length > 3) ss.deleteSheet(first);

  SpreadsheetApp.flush();
  Logger.log('Installation terminée : onglets Membres, Matchs et Actions prêts.');
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);
  // Texte brut partout : évite que Sheets transforme les dates et heures.
  sh.getRange(1, 1, Math.max(sh.getMaxRows(), 1000), headers.length).setNumberFormat('@');
  return sh;
}

// ---------- Web App ----------

function doGet(e) {
  return respond_(function () { return loadData_(); });
}

function doPost(e) {
  return respond_(function () {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var actions = body.actions || [];
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      if (body.ticketOp) return personalTickets_(body);
      var data = loadData_();
      for (var i = 0; i < actions.length; i++) {
        var err = handleAction_(actions[i], data);
        if (err) {
          SpreadsheetApp.flush();
          var after = loadData_();
          after.error = err;
          return after;
        }
      }
      SpreadsheetApp.flush();
      return loadData_();
    } finally {
      lock.releaseLock();
    }
  });
}

function respond_(fn) {
  var out;
  try {
    out = { ok: true, data: fn() };
    if (out.data && out.data.error) { out.ok = false; out.error = out.data.error; delete out.data.error; }
  } catch (err) {
    out = { ok: false, error: 'Erreur serveur : ' + (err && err.message ? err.message : err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- Lecture ----------

function loadData_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = ss.getSpreadsheetTimeZone() || TZ;

  var memSheet = ss.getSheetByName(SHEET_MEMBERS);
  var matchSheet = ss.getSheetByName(SHEET_MATCHES);
  var actSheet = ss.getSheetByName(SHEET_ACTIONS);
  if (!memSheet || !matchSheet || !actSheet) throw new Error('Onglets manquants : exécutez la fonction setup.');

  var members = readRows_(memSheet, MEMBER_HEADERS, tz, 'a').map(function (r) {
    return {
      id: r.id,
      name: String(r.nom).trim(),
      type: /^abonn/i.test(String(r.type).normalize('NFD').replace(/[\u0300-\u036f]/g, '')) ? 'abonne' : 'invite',
      payLink: String(r.lienPaiement || '').trim()
    };
  }).filter(function (m) { return m.name; });

  var matches = readRows_(matchSheet, MATCH_HEADERS, tz, 'm').map(function (r) {
    return {
      id: r.id,
      opponent: String(r.adversaire).trim(),
      competition: String(r.competition || '').trim(),
      date: toDateText_(r.date, tz),
      time: toTimeText_(r.heure, tz),
      opening: toDateTimeText_(r.ouvertureBilletterie, tz)
    };
  }).filter(function (m) { return m.opponent && m.date; });

  var events = readRows_(actSheet, ACTION_HEADERS, tz, null).map(function (r) {
    return {
      seq: Number(r.seq), ts: Number(r.horodatage), matchId: String(r.matchId), type: String(r.type),
      memberId: String(r.membreId || ''), by: String(r.parId || ''), target: String(r.cibleId || ''),
      seatId: String(r.placeId || ''), value: r.valeur === '' ? '' : String(r.valeur)
    };
  }).filter(function (ev) { return ev.seq && ev.ts && ev.type; });

  return { members: members, matches: matches, events: events, now: Date.now() };
}

/** Lit un onglet ; complète les id vides (lignes ajoutées à la main dans le Sheet). */
function readRows_(sheet, headers, tz, idPrefix) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, headers.length).getValues();
  var out = [];
  values.forEach(function (row, i) {
    if (row.join('') === '') return;
    var r = {};
    headers.forEach(function (h, j) { r[h] = row[j]; });
    if (idPrefix && !String(r.id).trim()) {
      r.id = newId_(idPrefix);
      sheet.getRange(i + 2, 1).setValue(r.id);
    }
    r.id = String(r.id).trim();
    out.push(r);
  });
  return out;
}

function toDateText_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  var s = String(v || '').trim();
  var fr = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (fr) return fr[3] + '-' + ('0' + fr[2]).slice(-2) + '-' + ('0' + fr[1]).slice(-2);
  return s;
}

function toTimeText_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'HH:mm');
  var t = /^(\d{1,2})\s*[:hH]\s*(\d{2})?/.exec(String(v || '').trim());
  return t ? ('0' + t[1]).slice(-2) + ':' + (t[2] || '00') : '';
}

function toDateTimeText_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm');
  var s = String(v || '').trim();
  if (!s) return '';
  var p = s.split(/[ T]+/);
  return toDateText_(p[0], tz) + ' ' + (toTimeText_(p[1] || '00:00', tz) || '00:00');
}

// ---------- Écriture ----------

function handleAction_(a, data) {
  if (!a || !a.type) return 'Action vide.';
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var now = Date.now();

  if (a.type === 'addMember') {
    var name = cleanName_(a.name);
    if (!name) return 'Indique un prénom.';
    if (name.length > 40) return 'Nom trop long (40 caractères maximum).';
    var key = normalizeName_(name);
    for (var i = 0; i < data.members.length; i++) {
      if (normalizeName_(data.members[i].name) === key) return '« ' + data.members[i].name + ' » existe déjà. Ajoute une initiale, par exemple « ' + name + ' B. ».';
      if (a.id && data.members[i].id === a.id) return 'Identifiant déjà utilisé.';
    }
    var id = a.id ? String(a.id) : newId_('i');
    ss.getSheetByName(SHEET_MEMBERS).appendRow([id, name, 'invité', '', nowText_()]);
    data.members.push({ id: id, name: name, type: 'invite', payLink: '' });
    return null;
  }

  if (a.type === 'setPayLink') {
    var m = findById_(data.members, a.memberId);
    if (!m) return 'Personne inconnue.';
    var link = String(a.value || '').trim().slice(0, 300);
    updateCell_(SHEET_MEMBERS, MEMBER_HEADERS, a.memberId, 'lienPaiement', link);
    m.payLink = link;
    return null;
  }

  if (a.type === 'addMatch') {
    var opp = cleanName_(a.opponent);
    if (!opp) return 'Indique l\'adversaire.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.date || ''))) return 'Date invalide.';
    var mid = a.id ? String(a.id) : newId_('m');
    ss.getSheetByName(SHEET_MATCHES).appendRow([mid, opp, cleanName_(a.competition) || 'Coupe de France', a.date, toTimeText_(a.time, TZ), '', nowText_()]);
    data.matches.push({ id: mid, opponent: opp, date: a.date, time: toTimeText_(a.time, TZ), opening: '' });
    return null;
  }

  var match = findById_(data.matches, a.matchId);
  if (!match) return 'Match introuvable.';
  var kickoff = parisToMs_(match.date, match.time || '23:59');
  var started = kickoff !== null && now >= kickoff;

  if (a.type === 'setSchedule') {
    if (started) return 'Match commencé : lecture seule.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.date || ''))) return 'Date invalide.';
    var time = a.time ? toTimeText_(a.time, TZ) : '';
    if (a.time && !time) return 'Heure invalide.';
    updateCell_(SHEET_MATCHES, MATCH_HEADERS, match.id, 'date', a.date);
    updateCell_(SHEET_MATCHES, MATCH_HEADERS, match.id, 'heure', time);
    match.date = a.date; match.time = time;
    return null;
  }

  if (a.type === 'setOpening') {
    if (started) return 'Match commencé : lecture seule.';
    var current = match.opening ? parisToMs_(match.opening.split(' ')[0], match.opening.split(' ')[1]) : null;
    if (current !== null && current <= now) return 'La billetterie est déjà ouverte : l\'heure d\'ouverture ne se modifie plus.';
    var value = '';
    if (a.value) {
      var p = String(a.value).trim().split(/[ T]+/);
      var ms = parisToMs_(p[0], p[1]);
      if (ms === null) return 'Date ou heure d\'ouverture invalide.';
      // Une ouverture dans le passé s'applique dès l'enregistrement.
      value = ms < now ? Utilities.formatDate(new Date(now + 60000), TZ, 'yyyy-MM-dd HH:mm') : p[0] + ' ' + toTimeText_(p[1], TZ);
    }
    updateCell_(SHEET_MATCHES, MATCH_HEADERS, match.id, 'ouvertureBilletterie', value);
    match.opening = value;
    return null;
  }

  if (MATCH_EVENT_TYPES.indexOf(a.type) < 0) return 'Action inconnue : ' + a.type;
  if (started && a.type !== 'setPaid') return 'Match commencé : lecture seule.';
  if (a.type === 'withdrawOffer' || a.type === 'attachTicket') {
    var checked = RedStarRules.simulate(match, data.members, data.events, Object.assign({}, a, { ts: now }), now);
    if (checked.error) return checked.error;
  }
  if (PRESENCE_TYPES.indexOf(a.type) >= 0) {
    var member = findById_(data.members, a.memberId);
    if (!member || member.type !== 'abonne') return 'Seul un abonné indique s\'il sera présent ou non.';
  }
  if (a.type === 'addBoughtSeats') {
    var host = findById_(data.members, a.memberId);
    if (!host) return 'Personne inconnue.';
    if (!/^[1-4]$/.test(String(a.value))) return 'Nombre de places invalide (1 à 4).';
  }
  if (a.type === 'declare') {
    if (!/^[01]:[0-4]$/.test(String(a.value))) return 'Au plus 4 places achetées pour d\'autres (ta place d\'abonné est en plus).';
  }
  var sheet = ss.getSheetByName(SHEET_ACTIONS);
  var seq = data.events.reduce(function (mx, ev) { return Math.max(mx, ev.seq); }, 0) + 1;
  var row = [seq, now, Utilities.formatDate(new Date(now), TZ, 'yyyy-MM-dd HH:mm:ss'), match.id, a.type,
    a.memberId || '', a.by || '', a.target || '', a.seatId || '', a.value === undefined || a.value === null ? '' : String(a.value)];
  sheet.appendRow(row);
  data.events.push(Object.assign({}, a, { seq: seq, ts: now, matchId: match.id }));
  return null;
}

function updateCell_(sheetName, headers, id, column, value) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  var ids = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === id) {
      sh.getRange(i + 2, headers.indexOf(column) + 1).setValue(value);
      return;
    }
  }
  throw new Error('Ligne introuvable : ' + id);
}

// ---------- Outils ----------

function findById_(list, id) {
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function newId_(prefix) {
  return prefix + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
}

function nowText_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
}

function cleanName_(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

function normalizeName_(s) {
  return cleanName_(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Même calcul que rules.js : heure de Paris -> millisecondes UTC. */
function parisToMs_(dateStr, timeStr) {
  var d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!d) return null;
  var h = 0, mi = 0;
  if (timeStr) {
    var t = /^(\d{1,2})\s*[:hH]\s*(\d{2})?$/.exec(String(timeStr).trim());
    if (!t) return null;
    h = +t[1]; mi = t[2] ? +t[2] : 0;
  }
  var y = +d[1], mo = +d[2] - 1;
  var utc = Date.UTC(y, mo, +d[3], h, mi) - 3600000;
  if (utc >= lastSundayUtc_(y, 2) && utc < lastSundayUtc_(y, 9)) utc -= 3600000;
  return utc;
}

function lastSundayUtc_(year, month) {
  var last = new Date(Date.UTC(year, month + 1, 0));
  return Date.UTC(year, month, last.getUTCDate() - last.getUTCDay(), 1, 0);
}

// Les invitations sont délivrées par un éditeur du classeur, jamais par la Web App.
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Billets Red Star')
    .addItem('Créer une invitation pour la ligne sélectionnée', 'inviteSelectedMember')
    .addToUi();
}

function inviteSelectedMember() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var range = ss.getActiveRange();
  var ui = SpreadsheetApp.getUi();
  if (range.getSheet().getName() !== SHEET_MEMBERS || range.getRow() < 2 || range.getNumRows() !== 1) {
    ui.alert('Sélectionne la ligne de la personne dans Membres.');
    return;
  }
  var values = range.getSheet().getRange(range.getRow(), 1, 1, 2).getValues()[0];
  var id = String(values[0]).trim();
  if (!id || !values[1]) { ui.alert('Sélectionne un membre avec un identifiant et un prénom.'); return; }
  if (ui.alert('Invitation pour ' + values[1], 'Créer un lien personnel ? Tout lien précédent pour cette personne sera désactivé.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('invite:' + id, ticketDigest_(token));
  var link = 'https://jeanbart75.github.io/billets-redstar/#/invitation/' + encodeURIComponent(id) + '/' + token;
  ui.prompt('Invitation privée pour ' + values[1], 'Copie ce lien et envoie-le en privé sur WhatsApp :\n\n' + link, ui.ButtonSet.OK);
}

function ticketDigest_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text));
}

function personalTickets_(b) {
  var props = PropertiesService.getScriptProperties();
  if (typeof b.member !== 'string' || typeof b.token !== 'string' || !/^[a-f0-9]{64}$/.test(b.token) ||
      props.getProperty('invite:' + b.member) !== ticketDigest_(b.token)) throw new Error('Ouvre ton invitation personnelle pour accéder aux billets.');
  if (b.ticketOp === 'verify') return { member: b.member };
  var data = loadData_();
  var states = Object.create(null);
  function current(matchId, seatId) {
    var m = findById_(data.matches, matchId);
    if (!m) return null;
    if (!states[matchId]) states[matchId] = RedStarRules.buildMatchState(m, data.members, data.events, data.now);
    return states[matchId].seats.find(function (s) { return s.id === seatId; });
  }
  function matchesSeat(record, seat) {
    return seat && !seat.refunded && seat.occupant === record.recipient && seat.subId === record.owner && seat.since === record.since;
  }
  if (b.ticketOp === 'list') {
    var entries = props.getProperties();
    var items = [];
    Object.keys(entries).forEach(function (key) {
      if (key.indexOf('ticket:') !== 0) return;
      var r = JSON.parse(entries[key]);
      if ((r.recipient === b.member || r.owner === b.member) && matchesSeat(r, current(r.match, r.seat))) {
        items.push({ match: r.match, seat: r.seat, recipient: r.recipient, owner: r.owner });
      }
    });
    return { items: items };
  }
  var seat = current(b.match, b.seat);
  if (!seat || !seat.occupant || seat.refunded) throw new Error('Cette place est indisponible.');
  var key = 'ticket:' + ticketDigest_(JSON.stringify([b.match, b.seat]));
  var stored = props.getProperty(key);
  var record = stored && JSON.parse(stored);
  if (b.ticketOp === 'download') {
    if (!record || record.recipient !== b.member || !matchesSeat(record, seat)) throw new Error('Ce billet est indisponible.');
    var blob = DriveApp.getFileById(record.file).getBlob();
    return { content: Utilities.base64Encode(blob.getBytes()), type: record.type };
  }
  if (b.ticketOp !== 'upload' || seat.subId !== b.member || seat.occupant !== b.recipient ||
      RedStarRules.phase(states[b.match]) !== 'ouverte') throw new Error('Dépôt impossible pour cette place.');
  if (record && matchesSeat(record, seat)) throw new Error('Un billet est déjà déposé pour cette place.');
  var signatures = { 'application/pdf': 'JVBERi0', 'image/png': 'iVBORw0KGgo', 'image/jpeg': '/9j/' };
  if (!Object.prototype.hasOwnProperty.call(signatures, b.type) || typeof b.content !== 'string' ||
      b.content.length > 6666668 || b.content.indexOf(signatures[b.type]) !== 0) throw new Error('Choisis un PDF, un PNG ou un JPEG de 5 Mo maximum.');
  var bytes = Utilities.base64Decode(b.content);
  if (bytes.length > 5000000) throw new Error('Le billet dépasse 5 Mo.');
  var extension = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[b.type];
  var file = DriveApp.createFile(Utilities.newBlob(bytes, b.type, 'RedStar-' + b.match + '-' + b.seat + '.' + extension));
  try {
    props.setProperty(key, JSON.stringify({ match: b.match, seat: b.seat, recipient: seat.occupant, owner: seat.subId, since: seat.since, file: file.getId(), type: b.type }));
  } catch (error) {
    file.setTrashed(true);
    throw error;
  }
  return { available: true };
}
