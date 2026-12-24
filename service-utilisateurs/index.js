// Microservice Utilisateurs : entreprises, comptes, connexion et rôles
const http = require('node:http');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const { PORT = 3001, BDD_HOTE, BDD_UTILISATEUR, BDD_MOT_DE_PASSE, SECRET_JETON, CLE_INTERNE, MODE_DEMO } = process.env;
const ROLES = ['responsable', 'technicien', 'employe'];
// shortcut: certificat MySQL auto-signé, non vérifié ; installer un certificat reconnu pour la production
const bdd = mysql.createPool({ host: BDD_HOTE, user: BDD_UTILISATEUR, password: BDD_MOT_DE_PASSE, database: 'utilisateurs', connectionLimit: 5, ssl: { rejectUnauthorized: false } });

const erreur = (code, message) => Object.assign(new Error(message), { code });
const b64 = (v) => Buffer.from(v).toString('base64url');
const signer = (t) => crypto.createHmac('sha256', SECRET_JETON).update(t).digest('base64url');

function creerJeton(u) {
  const corps = b64('{"alg":"HS256","typ":"JWT"}') + '.' + b64(JSON.stringify({
    id: u.id, nom: u.nom, role: u.role, entreprise: u.entreprise_id, exp: Math.floor(Date.now() / 1000) + 8 * 3600 }));
  return corps + '.' + signer(corps);
}
function lireJeton(req) {
  const [t, c, s] = (req.headers.authorization || '').replace('Bearer ', '').split('.');
  const attendu = Buffer.from(signer(t + '.' + c));
  if (!s || s.length !== attendu.length || !crypto.timingSafeEqual(Buffer.from(s), attendu)) throw erreur(401, 'Connexion requise');
  const u = JSON.parse(Buffer.from(c, 'base64url'));
  if (u.exp < Date.now() / 1000) throw erreur(401, 'Session expirée');
  return u;
}
function hacher(mdp, sel = crypto.randomBytes(16).toString('hex')) {
  return sel + ':' + crypto.scryptSync(mdp, sel, 32).toString('hex');
}
function verifier(mdp, hache) {
  return crypto.timingSafeEqual(Buffer.from(hacher(mdp, hache.split(':')[0])), Buffer.from(hache));
}
function valider(d) {
  if (!d.nom?.trim() || d.nom.length > 80) throw erreur(400, 'Nom invalide');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email || '') || d.email.length > 120) throw erreur(400, 'E-mail invalide');
  if (typeof d.motDePasse !== 'string' || d.motDePasse.length < 10) throw erreur(400, 'Mot de passe : 10 caractères minimum');
}
async function ajouter(cx, entreprise, d, role) {
  const [r] = await cx.query('INSERT INTO comptes (entreprise_id, nom, email, mot_de_passe, role) VALUES (?,?,?,?,?)',
    [entreprise, d.nom.trim(), d.email.toLowerCase(), hacher(d.motDePasse), role]);
  return { id: r.insertId, nom: d.nom.trim(), role, entreprise_id: entreprise };
}

const routes = {
  'GET /sante': async () => { await bdd.query('SELECT 1'); return { etat: 'ok' }; },
  'POST /inscription': async (req, d) => {
    valider(d);
    if (!d.entreprise?.trim() || d.entreprise.length > 80) throw erreur(400, 'Entreprise invalide');
    const cx = await bdd.getConnection();
    try {
      await cx.beginTransaction();
      const [e] = await cx.query('INSERT INTO entreprises (nom) VALUES (?)', [d.entreprise.trim()]);
      const u = await ajouter(cx, e.insertId, d, 'responsable');
      await cx.commit();
      return { jeton: creerJeton(u) };
    } catch (e) { await cx.rollback(); throw e; } finally { cx.release(); }
  },
  'POST /connexion': async (req, d) => {
    const [[u]] = await bdd.query('SELECT * FROM comptes WHERE email = ?', [String(d.email || '').toLowerCase()]);
    if (!u || !verifier(String(d.motDePasse || ''), u.mot_de_passe)) throw erreur(401, 'E-mail ou mot de passe incorrect');
    return { jeton: creerJeton(u) };
  },
  // Comptes de démonstration sans mot de passe, limités à l'entreprise fictive n°1
  'POST /demo': async (req, d) => {
    if (MODE_DEMO !== '1') throw erreur(404, 'Page introuvable');
    const [[u]] = await bdd.query('SELECT * FROM comptes WHERE entreprise_id = 1 AND role = ?', [String(d.role)]);
    if (!u) throw erreur(400, 'Rôle inconnu');
    return { jeton: creerJeton(u) };
  },
  'GET /comptes': async (req) => {
    const u = lireJeton(req);
    const [l] = await bdd.query('SELECT id, nom, email, role FROM comptes WHERE entreprise_id = ? ORDER BY nom', [u.entreprise]);
    return l;
  },
  'POST /comptes': async (req, d) => {
    const u = lireJeton(req);
    if (u.role !== 'responsable') throw erreur(403, 'Réservé au responsable');
    valider(d);
    if (!ROLES.includes(d.role)) throw erreur(400, 'Rôle inconnu');
    return { id: (await ajouter(bdd, u.entreprise, d, d.role)).id };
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
    if (e.code === 'ER_DUP_ENTRY') e = erreur(409, 'E-mail déjà utilisé');
    code = Number.isInteger(e.code) ? e.code : 503;
    if (code === 503) console.error(JSON.stringify({ service: 'utilisateurs', erreur: e.message }));
    sortie = { erreur: code === 503 ? 'Service momentanément indisponible' : e.message };
  }
  console.log(JSON.stringify({ service: 'utilisateurs', methode: req.method, chemin, code }));
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(sortie));
}

async function preparer() {
  await bdd.query('CREATE TABLE IF NOT EXISTS entreprises (id INT AUTO_INCREMENT PRIMARY KEY, nom VARCHAR(80) NOT NULL)');
  await bdd.query(`CREATE TABLE IF NOT EXISTS comptes (id INT AUTO_INCREMENT PRIMARY KEY, entreprise_id INT NOT NULL, nom VARCHAR(80) NOT NULL,
    email VARCHAR(120) NOT NULL UNIQUE, mot_de_passe VARCHAR(120) NOT NULL, role ENUM('responsable','technicien','employe') NOT NULL,
    FOREIGN KEY (entreprise_id) REFERENCES entreprises(id))`);
  await bdd.query("INSERT IGNORE INTO entreprises (id, nom) VALUES (1, 'Entreprise de démonstration')");
  for (const [nom, role] of [['Rita Responsable', 'responsable'], ['Théo Technicien', 'technicien'], ['Emma Employée', 'employe']]) {
    await ajouter(bdd, 1, { nom, email: role + '@demo.invalid', motDePasse: crypto.randomUUID() }, role).catch((e) => { if (e.code !== 'ER_DUP_ENTRY') throw e; });
  }
}
async function demarrer() {
  try { await preparer(); console.log('Base prête'); } catch (e) { console.error('Base indisponible, nouvel essai dans 5 s :', e.message); setTimeout(demarrer, 5000); }
}
http.createServer(traiter).listen(PORT, demarrer);
