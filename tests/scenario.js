// Test de bout en bout : node tests/scenario.js https://adresse-de-la-passerelle
const assert = require('node:assert');
const base = process.argv[2] || 'http://localhost:3000';

async function api(chemin, jeton, corps) {
  const r = await fetch(base + '/api/' + chemin, { method: corps ? 'POST' : 'GET', body: corps && JSON.stringify(corps), headers: { authorization: 'Bearer ' + jeton } });
  return { code: r.status, d: await r.json() };
}
const demo = async (role) => (await api('utilisateurs/demo', '', { role })).d.jeton;

(async () => {
  assert.strictEqual((await fetch(base)).status, 200);
  assert.strictEqual((await api('interventions/interventions', 'a.b.c')).code, 401);
  const [employe, technicien, responsable] = [await demo('employe'), await demo('technicien'), await demo('responsable')];
  assert(employe && technicien && responsable, 'connexion de démonstration');

  const titre = 'Test automatique ' + Date.now();
  assert.strictEqual((await api('interventions/interventions', employe, { titre: '', lieu: 'x' })).code, 400);
  const { d: { id } } = await api('interventions/interventions', employe, { titre, lieu: 'Atelier', urgente: true });
  assert.strictEqual((await api('interventions/avancer', employe, { id })).code, 403);
  assert.strictEqual((await api('utilisateurs/comptes', employe, { nom: 'X' })).code, 403);
  assert.strictEqual((await api('interventions/avancer', technicien, { id })).d.statut, 'en_cours');
  assert.strictEqual((await api('interventions/avancer', technicien, { id })).d.statut, 'cloturee');
  assert.strictEqual((await api('interventions/avancer', technicien, { id })).code, 409);
  assert((await api('interventions/tableau-de-bord', responsable)).d.cloturees >= 1);
  console.log('Intervention créée, prise en charge et clôturée');

  for (let n = 0; n < 30; n++) {
    const { d } = await api('rapports/rapports', responsable);
    if (Array.isArray(d) && d.some((r) => r.resume.startsWith(titre))) return console.log('Rapport créé par la fonction : test réussi');
    await new Promise((ok) => setTimeout(ok, 3000));
  }
  throw new Error('Rapport non créé après 90 secondes');
})().catch((e) => { console.error('ÉCHEC :', e.message); process.exit(1); });
