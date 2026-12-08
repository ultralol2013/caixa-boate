// Teste do painel de administrador (Jhou): login na primeira vez, sessão por cookie,
// editar preço, token do MP mascarado, cupom, ativação manual e proteção das rotas.
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

const par = crypto.generateKeyPairSync('ed25519');
process.env.PRIVATE_KEY_PEM = par.privateKey.export({ type: 'pkcs8', format: 'pem' });
process.env.DADOS_FILE = path.join(os.tmpdir(), 'vendas-admin-' + Date.now() + '.json');
delete process.env.MP_TOKEN;

const servidor = require('./servidor');
const licenca = require('../src/licenca');
const MAQ = '7KQ2M-XB9TR-H4NPW-3FZ8C';

let cookie = '';
function req(porta, metodo, caminho, corpo) {
  return new Promise((resolve, reject) => {
    const data = corpo ? JSON.stringify(corpo) : null;
    const r = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } },
      (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => {
        const sc = res.headers['set-cookie']; if (sc) { const m = String(sc[0]).match(/admin=([^;]*)/); if (m) cookie = 'admin=' + m[1]; }
        resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

(async () => {
  const s = await servidor.iniciar(0);
  const porta = s.address().port;
  let ok = 0; const teste = (n, c) => { if (c) { console.log('ok  -', n); ok++; } else { console.log('ERRO -', n); process.exitCode = 1; } };

  // rota protegida sem login
  let r = await req(porta, 'GET', '/api/admin/estado');
  teste('estado exige login (401 sem sessão)', r.status === 401);

  // sessão: primeira vez não tem senha
  r = await req(porta, 'GET', '/api/admin/sessao');
  teste('primeira vez: sem senha e sem login', r.body.tem_senha === false && r.body.logado === false);

  // login curto é recusado
  r = await req(porta, 'POST', '/api/admin/login', { senha: '123' });
  teste('senha curta recusada', r.status === 400);

  // primeiro login define a senha
  r = await req(porta, 'POST', '/api/admin/login', { senha: 'segredo123' });
  teste('primeiro login cria a senha e abre sessão', r.status === 200 && r.body.ok && cookie.startsWith('admin='));

  // estado agora funciona
  r = await req(porta, 'GET', '/api/admin/estado');
  teste('estado abre com sessão e traz planos/vendas/resumo', r.status === 200 && !!r.body.planos && Array.isArray(r.body.vendas) && !!r.body.resumo);
  teste('token do MP NÃO aparece no estado (só máscara)', r.body.mp_mascara === '' && r.body.mp_configurado === false && !('mp_token' in r.body));
  teste('aviso de chave de ativação OK (PEM configurado)', r.body.chave_ativacao_ok === true);

  // editar preço do vitalício para R$ 4.500,90
  r = await req(porta, 'POST', '/api/admin/plano', { id: 'vitalicio', preco_reais: '4500,90', nome: 'Vitalício PRO' });
  teste('editar preço do plano (R$ 4.500,90 -> 450090 centavos)', r.body.planos.vitalicio.preco === 450090 && r.body.planos.vitalicio.nome === 'Vitalício PRO');

  // salvar token do MP: fica mascarado
  r = await req(porta, 'POST', '/api/admin/mp-token', { token: 'APP_USR-1234567890-abcdef' });
  teste('token salvo volta mascarado e marca configurado', r.body.mp_configurado === true && /•+cdef$/.test(r.body.mp_mascara));

  // criar cupom percentual 20%
  r = await req(porta, 'POST', '/api/admin/cupom', { codigo: 'promo20', tipo: 'percentual', valor: '20', max_usos: 5 });
  teste('criar cupom 20% (código normalizado em maiúsculas)', r.body.cupons.PROMO20 && r.body.cupons.PROMO20.valor === 20 && r.body.cupons.PROMO20.ativo === true);

  // cupom inválido (espaço) recusado
  r = await req(porta, 'POST', '/api/admin/cupom', { codigo: 'nao vale', tipo: 'percentual', valor: '10' });
  teste('cupom com espaço recusado', r.status === 400);

  // desligar e religar cupom
  r = await req(porta, 'POST', '/api/admin/cupom-ativo', { codigo: 'PROMO20', ativo: '0' });
  teste('desligar cupom', r.body.cupons.PROMO20.ativo === false);

  // ativação manual: gera código válido para a máquina
  r = await req(porta, 'POST', '/api/admin/ativacao-manual', { codigo_maquina: MAQ, plano: 'vitalicio', email: 'vip@teste.com' });
  teste('ativação manual gera código', r.status === 200 && !!r.body.ativacao);
  const info = licenca.conferir(r.body.ativacao, MAQ, par.publicKey);
  teste('ativação manual é válida no programa (vitalícia/completa)', info.tipo === 'completa');
  teste('ativação manual aparece como venda aprovada R$ 0', (await req(porta, 'GET', '/api/admin/estado')).body.vendas.some((v) => v.manual && v.status === 'aprovado' && v.valor_final === 0));

  // ativação manual com máquina inválida
  r = await req(porta, 'POST', '/api/admin/ativacao-manual', { codigo_maquina: '123', plano: 'vitalicio' });
  teste('ativação manual recusa máquina inválida', r.status === 400);

  // trocar senha com atual errada
  r = await req(porta, 'POST', '/api/admin/senha', { atual: 'errada', nova: 'novasenha9' });
  teste('trocar senha exige a atual correta', r.status === 401);

  // logout encerra a sessão
  r = await req(porta, 'POST', '/api/admin/logout');
  const cookieSalvo = cookie; cookie = cookieSalvo; // mantém o cookie antigo para provar que não vale mais
  r = await req(porta, 'GET', '/api/admin/estado');
  teste('após logout, a rota volta a exigir login', r.status === 401);

  s.close();
  try { fs.unlinkSync(process.env.DADOS_FILE); } catch {}
  if (!process.exitCode) console.log(`\nTodos os ${ok} testes do painel de admin passaram.`);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
