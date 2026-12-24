// Microservice Interventions : pannes signalées, suivi et tableau de bord
const http = require('node:http');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const { QueueClient } = require('@azure/storage-queue');

const { PORT = 3002, BDD_HOTE, BDD_UTILISATEUR, BDD_MOT_DE_PASSE, SECRET_JETON, CLE_INTERNE, STOCKAGE } = process.env;
// shortcut: certificat MySQL auto-signé, non vérifié ; installer un certificat reconnu pour la production
const bdd = mysql.createPool({ host: BDD_HOTE, user: BDD_UTILISATEUR, password: BDD_MOT_DE_PASSE, database: 'interventions', connectionLimit: 5, ssl: { rejectUnauthorized: false } });
const file = new QueueClient(STOCKAGE, 'interventions-cloturees', { retryOptions: { maxTries: 3 } });

const erreur = (code, message) => Object.assign(new Error(message), { code });
function lireJeton(req) {
  const [t, c, s] = (req.headers.authorization || '').replace('Bearer ', '').split('.');
  const attendu = crypto.createHmac('sha256', SECRET_JETON).update(t + '.' + c).digest();
  const recu = Buffer.from(s || '', 'base64url');
  if (recu.length !== attendu.length || !crypto.timingSafeEqual(recu, attendu)) throw erreur(401, 'Connexion requise');
  const u = JSON.parse(Buffer.from(c, 'base64url'));
  if (u.exp < Date.now() / 1000) throw erreur(401, 'Session expirée');
  return u;
}

const routes = {
  'GET /sante': async () => { await bdd.query('SELECT 1'); return { etat: 'ok' }; },
  'GET /interventions': async (req) => {
    const u = lireJeton(req);
    // shortcut: 200 dernières pannes seulement ; ajouter une pagination au-delà
    const [l] = await bdd.query('SELECT * FROM interventions WHERE entreprise_id = ? ORDER BY id DESC LIMIT 200', [u.entreprise]);
    return l;
  },
  'POST /interventions': async (req, d) => {
    const u = lireJeton(req);
    for (const c of ['titre', 'lieu']) if (typeof d[c] !== 'string' || !d[c].trim() || d[c].length > 120) throw erreur(400, `Champ ${c} invalide`);
    const [r] = await bdd.query('INSERT INTO interventions (entreprise_id, titre, lieu, urgente, auteur) VALUES (?,?,?,?,?)',
      [u.entreprise, d.titre.trim(), d.lieu.trim(), d.urgente === true, u.nom]);
    return { id: r.insertId };
  },
  'POST /avancer': async (req, d) => {
    const u = lireJeton(req);
    if (u.role === 'employe') throw erreur(403, 'Réservé au technicien et au responsable');
    const cx = await bdd.getConnection();
    try {
      await cx.beginTransaction();
      const [[i]] = await cx.query('SELECT * FROM interventions WHERE id = ? AND entreprise_id = ? FOR UPDATE', [Number(d.id) || 0, u.entreprise]);
      if (!i) throw erreur(404, 'Intervention introuvable');
      if (i.statut === 'cloturee') throw erreur(409, 'Intervention déjà clôturée');
      const statut = i.statut === 'ouverte' ? 'en_cours' : 'cloturee';
      await cx.query('UPDATE interventions SET statut = ?, technicien = ?, cloturee_le = IF(? = "cloturee", NOW(), NULL) WHERE id = ?', [statut, u.nom, statut, i.id]);
      if (statut === 'cloturee') {
        // L'événement part avant la validation : si la file est en panne, rien n'est enregistré
        const [[f]] = await cx.query('SELECT * FROM interventions WHERE id = ?', [i.id]);
        await file.sendMessage(Buffer.from(JSON.stringify(f)).toString('base64'));
      }
      await cx.commit();
      return { statut };
    } catch (e) { await cx.rollback(); throw e; } finally { cx.release(); }
  },
  'GET /tableau-de-bord': async (req) => {
    const u = lireJeton(req);
    const [[t]] = await bdd.query(`SELECT COALESCE(SUM(statut='ouverte'),0)+0 ouvertes, COALESCE(SUM(statut='en_cours'),0)+0 en_cours, COALESCE(SUM(statut='cloturee'),0)+0 cloturees,
      COALESCE(SUM(urgente AND statut<>'cloturee'),0)+0 urgentes, ROUND(AVG(TIMESTAMPDIFF(MINUTE, creee_le, cloturee_le))) delai_minutes
      FROM interventions WHERE entreprise_id = ?`, [u.entreprise]);
    return Object.fromEntries(Object.entries(t).map(([c, v]) => [c, v === null ? null : Number(v)]));
  },
};

async function traiter(req, res) {
  const chemin = new URL(req.url, 'http://x').pathname;
  let code = 200, sortie;
  try {
    if (chemin !== '/sante' && req.headers['x-cle-interne'] !== CLE_INTERNE) throw erreur(403, 'Passer par la passerelle');
    const route = routes[req.method + ' ' + chemin];
    if (!route) throw erreur(404, 'Page introuvable');
    let brut = '';
    for await (const m of req) { brut += m; if (brut.length > 1e5) throw erreur(413, 'Requête trop longue'); }
    let d = {};
    try { d = JSON.parse(brut || '{}') || {}; } catch { throw erreur(400, 'JSON invalide'); }
    sortie = await route(req, d);
  } catch (e) {
    code = Number.isInteger(e.code) ? e.code : 503;
    if (code === 503) console.error(JSON.stringify({ service: 'interventions', erreur: e.message }));
    sortie = { erreur: code === 503 ? 'Service momentanément indisponible' : e.message };
  }
  console.log(JSON.stringify({ service: 'interventions', methode: req.method, chemin, code }));
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(sortie));
}

async function demarrer() {
  try {
    await bdd.query(`CREATE TABLE IF NOT EXISTS interventions (id INT AUTO_INCREMENT PRIMARY KEY, entreprise_id INT NOT NULL, titre VARCHAR(120) NOT NULL,
      lieu VARCHAR(120) NOT NULL, urgente BOOLEAN NOT NULL, statut ENUM('ouverte','en_cours','cloturee') NOT NULL DEFAULT 'ouverte',
      auteur VARCHAR(80) NOT NULL, technicien VARCHAR(80), creee_le DATETIME NOT NULL DEFAULT NOW(), cloturee_le DATETIME, INDEX (entreprise_id))`);
    await file.createIfNotExists();
    console.log('Base et file prêtes');
  } catch (e) { console.error('Base ou file indisponible, nouvel essai dans 5 s :', e.message); setTimeout(demarrer, 5000); }
}
http.createServer(traiter).listen(PORT, demarrer);
