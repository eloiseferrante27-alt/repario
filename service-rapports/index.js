// Microservice Rapports (Azure Functions) : un rapport par intervention clôturée
const crypto = require('node:crypto');
const { app } = require('@azure/functions');
const { TableClient } = require('@azure/data-tables');

const { AzureWebJobsStorage: STOCKAGE, SECRET_JETON, CLE_INTERNE } = process.env;
const table = TableClient.fromConnectionString(STOCKAGE, 'rapports', { allowInsecureConnection: STOCKAGE.includes('127.0.0.1') });

async function creerRapport(i, context) {
  const minutes = Math.max(0, Math.round((new Date(i.cloturee_le) - new Date(i.creee_le)) / 60000));
  await table.createTable();
  // upsert : si le même message est relu, le rapport est remplacé et non dupliqué
  await table.upsertEntity({
    partitionKey: String(i.entreprise_id), rowKey: String(i.id), titre: i.titre, lieu: i.lieu, urgente: Boolean(i.urgente),
    technicien: i.technicien, minutes, resume: `${i.titre} (${i.lieu}) : résolu par ${i.technicien} en ${minutes} min` }, 'Replace');
  context.log(`Rapport créé pour l'intervention ${i.id}`);
}

function entrepriseDuJeton(entete) {
  const [t, c, s] = (entete || '').replace('Bearer ', '').split('.');
  const attendu = crypto.createHmac('sha256', SECRET_JETON).update(t + '.' + c).digest();
  const recu = Buffer.from(s || '', 'base64url');
  if (recu.length !== attendu.length || !crypto.timingSafeEqual(recu, attendu)) return null;
  const u = JSON.parse(Buffer.from(c, 'base64url'));
  return u.exp < Date.now() / 1000 ? null : String(u.entreprise);
}

async function listerRapports(req) {
  if (req.headers.get('x-cle-interne') !== CLE_INTERNE) return { status: 403, jsonBody: { erreur: 'Passer par la passerelle' } };
  const entreprise = entrepriseDuJeton(req.headers.get('authorization'));
  if (!entreprise) return { status: 401, jsonBody: { erreur: 'Connexion requise' } };
  await table.createTable();
  const liste = [];
  for await (const r of table.listEntities({ queryOptions: { filter: `PartitionKey eq '${entreprise}'` } })) liste.push({ id: Number(r.rowKey), resume: r.resume });
  return { jsonBody: liste.sort((a, b) => b.id - a.id) };
}

app.storageQueue('creerRapport', { queueName: 'interventions-cloturees', connection: 'AzureWebJobsStorage', handler: creerRapport });
app.http('rapports', { methods: ['GET'], authLevel: 'anonymous', handler: listerRapports });
app.http('sante', { methods: ['GET'], authLevel: 'anonymous', handler: async () => ({ jsonBody: { etat: 'ok' } }) });

module.exports = { creerRapport, listerRapports };
