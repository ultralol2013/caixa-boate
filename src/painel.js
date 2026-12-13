// Servidor do painel das meninas: funciona dentro do Wi-Fi da casa, sem internet, e de casa pelo Tailscale (ACESSO-DE-CASA.md).
// Cada menina entra com o código (ou CPF) e a senha dela e só vê os próprios dados, sem poder alterar nada.
const http = require('http');
const { enderecosLocais } = require('./rede');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PAGINA = path.join(__dirname, '..', 'painel', 'index.html');
const PAGINA_SISTEMA = path.join(__dirname, '..', 'painel', 'sistema.html');
const APP_JS = path.join(__dirname, '..', 'renderer', 'app.js');
const APP_CSS = path.join(__dirname, '..', 'renderer', 'style.css');
const SESSAO_HORAS = 12;
const SESSAO_SIS_HORAS = 12;
const TENTATIVAS_MAX = 8; // por endereço, a cada 10 minutos

function criarPainel(api) {
  const sessoes = new Map(); // token -> { menina_id, expira }  (painel das meninas)
  const sessoesSis = new Map(); // token -> { uApi, nome, perfil, expira }  (painel gerente/dona)
  const tentativas = new Map(); // ip -> [timestamps]
  let servidor = null;
  let porta = null;
  const Sistema = api.constructor; // classe Api (mesmo banco, usuário próprio por sessão)

  // Métodos do sistema que o painel pode chamar: só os públicos (não começam com "_").
  const metodosPermitidos = new Set(
    Object.getOwnPropertyNames(Sistema.prototype).filter((n) => n !== 'constructor' && !n.startsWith('_') && typeof Sistema.prototype[n] === 'function')
  );

  function tokenSis(req) {
    const m = /(?:^|;\s*)sistema=([a-f0-9]{64})/.exec(req.headers.cookie || '');
    if (!m) return null;
    const s = sessoesSis.get(m[1]);
    if (!s || s.expira < Date.now()) {
      sessoesSis.delete(m[1]);
      return null;
    }
    return { token: m[1], ...s };
  }

  function json(res, status, dados, extraHeaders = {}) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    });
    res.end(JSON.stringify(dados));
  }

  function lerCorpo(req) {
    return new Promise((resolve, reject) => {
      let corpo = '';
      req.on('data', (c) => {
        corpo += c;
        if (corpo.length > 10000) {
          reject(new Error('Pedido grande demais.'));
          req.destroy();
        }
      });
      req.on('end', () => {
        try {
          resolve(corpo ? JSON.parse(corpo) : {});
        } catch {
          reject(new Error('Pedido inválido.'));
        }
      });
    });
  }

  function token(req) {
    const m = /(?:^|;\s*)painel=([a-f0-9]{64})/.exec(req.headers.cookie || '');
    if (!m) return null;
    const s = sessoes.get(m[1]);
    if (!s || s.expira < Date.now()) {
      sessoes.delete(m[1]);
      return null;
    }
    return { token: m[1], ...s };
  }

  function bloqueado(ip) {
    const agora = Date.now();
    const lista = (tentativas.get(ip) || []).filter((t) => agora - t < 10 * 60 * 1000);
    tentativas.set(ip, lista);
    return lista.length >= TENTATIVAS_MAX;
  }

  async function atender(req, res) {
    const url = new URL(req.url, 'http://local');
    const ip = req.socket.remoteAddress || '';
    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
          'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'",
        });
        return res.end(fs.readFileSync(PAGINA));
      }
      if (req.method === 'GET' && url.pathname === '/api/marca') {
        return json(res, 200, api.marca());
      }
      if (req.method === 'POST' && url.pathname === '/api/login') {
        if (bloqueado(ip)) return json(res, 429, { erro: 'Muitas tentativas. Espere alguns minutos.' });
        const { login, senha } = await lerCorpo(req);
        try {
          const m = api.painelLogin({ login, senha });
          const t = crypto.randomBytes(32).toString('hex');
          sessoes.set(t, { menina_id: m.id, expira: Date.now() + SESSAO_HORAS * 3600 * 1000 });
          return json(res, 200, { ok: true, nome: m.nome }, {
            'Set-Cookie': `painel=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSAO_HORAS * 3600}`,
          });
        } catch (e) {
          tentativas.get(ip).push(Date.now());
          return json(res, 401, { erro: e.message });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/sair') {
        const s = token(req);
        if (s) sessoes.delete(s.token);
        return json(res, 200, { ok: true }, { 'Set-Cookie': 'painel=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
      }
      if (req.method === 'GET' && url.pathname === '/api/painel') {
        const s = token(req);
        if (!s) return json(res, 401, { erro: 'Entre novamente.' });
        try {
          return json(res, 200, api.painelDados(s.menina_id, { caixa_id: url.searchParams.get('dia') }));
        } catch (e) {
          sessoes.delete(s.token);
          return json(res, 401, { erro: e.message });
        }
      }
      // ---------- painel do sistema (gerente / dona) ----------
      if (req.method === 'GET' && (url.pathname === '/sistema' || url.pathname === '/sistema/')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
          'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'",
        });
        return res.end(fs.readFileSync(PAGINA_SISTEMA));
      }
      if (req.method === 'GET' && url.pathname === '/sistema/app.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(APP_JS));
      }
      if (req.method === 'GET' && url.pathname === '/sistema/style.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(APP_CSS));
      }
      if (req.method === 'POST' && url.pathname === '/sistema/api') {
        // O app.js espera a mesma resposta do Electron: { ok:true, data } ou { ok:false, erro }.
        const { metodo, args } = await lerCorpo(req);
        // Login: cria uma sessão própria com um usuário do sistema (gerente ou dona).
        if (metodo === 'login') {
          if (bloqueado(ip)) return json(res, 200, { ok: false, erro: 'Muitas tentativas. Espere alguns minutos.' });
          try {
            const uApi = new Sistema(api.db);
            const u = uApi.login(args || {});
            const t = crypto.randomBytes(32).toString('hex');
            sessoesSis.set(t, { uApi, nome: u.nome, perfil: u.perfil, expira: Date.now() + SESSAO_SIS_HORAS * 3600 * 1000 });
            return json(res, 200, { ok: true, data: u }, {
              'Set-Cookie': `sistema=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSAO_SIS_HORAS * 3600}`,
            });
          } catch (e) {
            tentativas.get(ip).push(Date.now());
            return json(res, 200, { ok: false, erro: e.message });
          }
        }
        // Métodos liberados antes do login (só leitura: nome/logo da casa para a tela de entrada).
        if (metodo === 'marca') {
          try { return json(res, 200, { ok: true, data: new Sistema(api.db).marca() }); }
          catch (e) { return json(res, 200, { ok: false, erro: e.message }); }
        }
        const s = tokenSis(req);
        if (metodo === 'logout') {
          if (s) sessoesSis.delete(s.token);
          return json(res, 200, { ok: true, data: null }, { 'Set-Cookie': 'sistema=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
        }
        if (!s) return json(res, 200, { ok: false, erro: 'Sua sessão expirou. Entre novamente.' });
        if (!metodosPermitidos.has(metodo)) return json(res, 200, { ok: false, erro: 'Ação não disponível pelo celular.' });
        try {
          const r = s.uApi[metodo](args == null ? {} : args);
          return json(res, 200, { ok: true, data: r === undefined ? null : r });
        } catch (e) {
          return json(res, 200, { ok: false, erro: e.message });
        }
      }

      json(res, 404, { erro: 'Não encontrado.' });
    } catch (e) {
      json(res, 400, { erro: e.message });
    }
  }

  return {
    iniciar(p) {
      return new Promise((resolve, reject) => {
        if (servidor) return resolve(porta);
        const s = http.createServer((req, res) => { atender(req, res); });
        s.once('error', reject);
        s.listen(p, '0.0.0.0', () => {
          servidor = s;
          porta = s.address().port;
          resolve(porta);
        });
      });
    },
    parar() {
      return new Promise((resolve) => {
        if (!servidor) return resolve();
        servidor.close(() => resolve());
        servidor = null;
        sessoes.clear();
        sessoesSis.clear();
      });
    },
    async info() {
      return {
        ativo: !!servidor,
        porta,
        enderecos: servidor ? (await enderecosLocais()).map((e) => ({ ...e, url: `http://${e.ip}:${porta}` })) : [],
        sessoes: [...sessoes.values()].filter((s) => s.expira > Date.now()).length,
      };
    },
  };
}

module.exports = { criarPainel };
