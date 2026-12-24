// Passerelle : sert l'interface et transmet les appels /api/<service>/... au bon microservice
const http = require('node:http');
const fs = require('node:fs');

const { PORT = 3000, URL_UTILISATEURS, URL_INTERVENTIONS, URL_RAPPORTS, CLE_INTERNE } = process.env;
const SERVICES = { utilisateurs: URL_UTILISATEURS, interventions: URL_INTERVENTIONS, rapports: URL_RAPPORTS };
const page = fs.readFileSync(__dirname + '/public/index.html');

async function transmettre(req, url, corps) {
  const essais = req.method === 'GET' ? 3 : 1; // on ne rejoue que les lectures
  for (let n = 1; ; n++) {
    try {
      const r = await fetch(url, {
        method: req.method, body: corps, signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json', 'x-cle-interne': CLE_INTERNE, authorization: req.headers.authorization || '' },
      });
      if (r.status < 502 || n >= essais) return { code: r.status, texte: await r.text() };
    } catch (e) { if (n >= essais) throw e; }
    await new Promise((ok) => setTimeout(ok, 500 * n));
  }
}

http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const [, api, service, ...reste] = pathname.split('/');
  let code = 200, texte, type = 'application/json; charset=utf-8';
  if (pathname === '/') { texte = page; type = 'text/html; charset=utf-8'; }
  else if (pathname === '/sante') texte = '{"etat":"ok"}';
  else if (api === 'api' && SERVICES[service]) {
    try {
      let corps = '';
      for await (const m of req) { corps += m; if (corps.length > 1e5) throw new Error('Requête trop longue'); }
      ({ code, texte } = await transmettre(req, SERVICES[service] + '/' + reste.join('/'), corps || undefined));
    } catch (e) {
      console.error(JSON.stringify({ service: 'passerelle', erreur: e.message }));
      code = 503; texte = '{"erreur":"Service momentanément indisponible"}';
    }
  } else { code = 404; texte = '{"erreur":"Page introuvable"}'; }
  console.log(JSON.stringify({ service: 'passerelle', methode: req.method, chemin: pathname, code }));
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' }).end(texte);
}).listen(PORT, () => console.log('Passerelle démarrée'));
