// Testes das notificações por e-mail (Cloudflare): envio, modelos, aviso na compra e no vencimento.
process.env.SEM_AGENDADOR = '1'; // não liga o agendador automático durante os testes
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

const par = crypto.generateKeyPairSync('ed25519');
process.env.PRIVATE_KEY_PEM = par.privateKey.export({ type: 'pkcs8', format: 'pem' });
process.env.DADOS_FILE = path.join(os.tmpdir(), 'vendas-email-' + Date.now() + '.json');
process.env.SIMULA_SEGUNDOS = '1';
delete process.env.MP_TOKEN;

const email = require('./email');
const dados = require('./dados');
const servidor = require('./servidor');

// Captura todos os e-mails "enviados" (sem bater na Cloudflare de verdade).
let enviados = [];
globalThis.fetch = async (url, opts) => { enviados.push({ url, headers: opts.headers, body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({ success: true }) }; };

// Liga o e-mail no banco (token/conta/remetente de teste).
const d0 = dados.ler();
d0.config.cloudflare_token = 'cf-token-xyz';
d0.config.cloudflare_conta = 'CONTA123';
d0.config.email_remetente = 'vendas@email.sistemaboate.com.br';
dados.salvar(d0);

function req(porta, metodo, caminho, corpo) {
  return new Promise((resolve, reject) => {
    const data = corpo ? JSON.stringify(corpo) : null;
    const r = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } },
      (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b || '{}') })); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const MAQ = '7KQ2M-XB9TR-H4NPW-3FZ8C';
function emDias(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }

(async () => {
  const s = await servidor.iniciar(0); const porta = s.address().port;
  let ok = 0; const teste = (n, c) => { if (c) { console.log('ok  -', n); ok++; } else { console.log('ERRO -', n); process.exitCode = 1; } };

  // 1) email.enviar monta a requisição certa (URL com a conta, Bearer, corpo com to/from/subject)
  enviados = [];
  await email.enviar({ token: 'T', conta: 'ABC', from: 'de@x.com', to: 'para@y.com', subject: 'Oi', html: '<b>oi</b>', text: 'oi' });
  teste('enviar: URL usa a conta e o endpoint certo', enviados[0].url === 'https://api.cloudflare.com/client/v4/accounts/ABC/email/sending/send');
  teste('enviar: Authorization Bearer com o token', enviados[0].headers.Authorization === 'Bearer T');
  teste('enviar: corpo tem to/from/subject', enviados[0].body.to === 'para@y.com' && enviados[0].body.from === 'de@x.com' && enviados[0].body.subject === 'Oi');

  // 2) e-mail do destinatário inválido é recusado
  let errou = false;
  try { await email.enviar({ token: 'T', conta: 'A', from: 'a@b.com', to: 'naoeh-email', subject: 's', html: 'h', text: 't' }); } catch { errou = true; }
  teste('enviar: recusa e-mail inválido', errou);

  // 3) a API da Cloudflare recusando (success:false) vira erro
  const fetchFalha = async () => ({ ok: false, json: async () => ({ success: false, errors: [{ message: 'Token sem permissão' }] }) });
  let msg = '';
  try { await email.enviar({ token: 'T', conta: 'A', from: 'a@b.com', to: 'c@d.com', subject: 's', html: 'h', text: 't' }, fetchFalha); } catch (e) { msg = e.message; }
  teste('enviar: repassa o erro da Cloudflare', msg === 'Token sem permissão');

  // 4) modelos trazem o que importa
  const mAtiv = email.modeloAtivacao({ ativacao: 'ABC.DEF', validade: '2026-12-25' }, 'Caixa Boate');
  teste('modelo ativação: assunto e código no corpo', /ativação/i.test(mAtiv.subject) && mAtiv.text.includes('ABC.DEF') && mAtiv.html.includes('25/12/2026'));
  const mVenc = email.modeloVencimento({ validade: '2026-11-20' }, 'Caixa Boate', 3, 'https://vendas.x');
  teste('modelo vencimento: fala em renovar e no prazo', /vence/i.test(mVenc.subject) && /renovar/i.test(mVenc.html));

  // 5) compra mensal com e-mail -> ao aprovar, manda o código por e-mail (uma vez só)
  enviados = [];
  let r = await req(porta, 'POST', '/api/comprar', { plano: 'mensal', codigo_maquina: MAQ, email: 'cliente@teste.com' });
  const venda = r.body.venda_id;
  await esperar(1300);
  r = await req(porta, 'GET', '/api/status?venda=' + venda);
  teste('compra aprovada manda e-mail de ativação para o cliente', enviados.length === 1 && enviados[0].body.to === 'cliente@teste.com' && enviados[0].body.text.includes(r.body.ativacao));
  await req(porta, 'GET', '/api/status?venda=' + venda); // consulta de novo
  teste('não reenvia o e-mail de ativação na segunda consulta', enviados.length === 1);

  // 6) compra SEM e-mail não tenta enviar nada
  enviados = [];
  r = await req(porta, 'POST', '/api/comprar', { plano: 'vitalicio', codigo_maquina: MAQ });
  await esperar(1300);
  await req(porta, 'GET', '/api/status?venda=' + r.body.venda_id);
  teste('compra sem e-mail não envia nada', enviados.length === 0);

  // 7) verificarVencimentos: avisa quem vence em 2 dias e quem já venceu, uma vez cada
  const d = dados.ler();
  d.vendas.push({ id: 'v-vence', status: 'aprovado', tipo: 'mensal', validade: emDias(2), email: 'a@c.com', codigo_maquina: 'M1', aprovado_em: new Date().toISOString() });
  d.vendas.push({ id: 'v-vencido', status: 'aprovado', tipo: 'mensal', validade: emDias(-1), email: 'b@c.com', codigo_maquina: 'M2', aprovado_em: new Date().toISOString() });
  d.vendas.push({ id: 'v-ok', status: 'aprovado', tipo: 'mensal', validade: emDias(20), email: 'd@c.com', codigo_maquina: 'M3', aprovado_em: new Date().toISOString() });
  dados.salvar(d);
  enviados = [];
  let rv = await servidor.verificarVencimentos();
  teste('vencimentos: envia 2 avisos (vencendo + vencido), não para o que está ok', rv.enviados === 2 && enviados.length === 2);
  teste('vencimentos: destinatários certos', enviados.map((e) => e.body.to).sort().join(',') === 'a@c.com,b@c.com');
  rv = await servidor.verificarVencimentos();
  teste('vencimentos: não reenvia no dia seguinte (marca de enviado)', rv.enviados === 0);

  s.close();
  try { fs.unlinkSync(process.env.DADOS_FILE); } catch {}
  if (!process.exitCode) console.log(`\nTodos os ${ok} testes de e-mail passaram.`);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
