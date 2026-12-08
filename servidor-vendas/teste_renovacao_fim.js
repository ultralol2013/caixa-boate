// Teste de ponta a ponta da RENOVAÇÃO: uma máquina com o plano vencido (em tolerância)
// compra o mensal de novo no servidor, o pagamento aprova, o programa aplica a ativação
// e volta a ficar vigente (+30 dias). É o que o botão "Renovar agora" faz por dentro.
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

const par = crypto.generateKeyPairSync('ed25519');
process.env.PRIVATE_KEY_PEM = par.privateKey.export({ type: 'pkcs8', format: 'pem' });
process.env.DADOS_FILE = path.join(os.tmpdir(), 'vendas-renfim-' + Date.now() + '.json');
process.env.SIMULA_SEGUNDOS = '1';
delete process.env.MP_TOKEN;

const servidor = require('./servidor');
const ativacao = require('./ativacao');
const licenca = require('../src/licenca');

const MAQ = licenca.codigoMaquina();
function emDias(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
function req(porta, metodo, caminho, corpo) {
  return new Promise((resolve, reject) => {
    const data = corpo ? JSON.stringify(corpo) : null;
    const r = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } },
      (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b || '{}') })); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const s = await servidor.iniciar(0); const porta = s.address().port;
  let ok = 0; const teste = (n, c) => { if (c) { console.log('ok  -', n); ok++; } else { console.log('ERRO -', n); process.exitCode = 1; } };

  // máquina com plano mensal vencido há 5 dias (ainda em tolerância)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lic-'));
  const velho = ativacao.gerar(MAQ, 'mensal', emDias(-5), par.privateKey);
  fs.writeFileSync(path.join(dir, 'licenca.json'), JSON.stringify({ ativacao: velho, codigo_maquina: MAQ, ativado_em: new Date().toISOString(), ultimo_uso: new Date().toISOString() }));
  let st = licenca.status(dir, par.publicKey);
  teste('antes: em tolerância e com aviso', st.ativo === true && st.em_tolerancia === true);

  // fecha o aviso -> não aparece de novo hoje
  licenca.fecharAvisoRenovacao(dir);
  teste('aviso fechado não aparece de novo hoje', licenca.avisoRenovacaoPendente(dir) === false);

  // compra a renovação do mensal para esta máquina (o que renovarIniciar faz)
  let r = await req(porta, 'POST', '/api/comprar', { plano: 'mensal', codigo_maquina: MAQ });
  teste('renovação criada no servidor', r.status === 200 && !!r.body.venda_id);
  const venda = r.body.venda_id;

  // espera aprovar (simulação) e pega a ativação (o que renovarChecar faz)
  await esperar(1300);
  r = await req(porta, 'GET', '/api/status?venda=' + venda);
  teste('pagamento aprovado e ativação devolvida', r.body.status === 'aprovado' && !!r.body.ativacao);

  // aplica no programa
  licenca.ativar(dir, r.body.ativacao, par.publicKey);
  st = licenca.status(dir, par.publicKey);
  teste('depois de renovar: vigente de novo, sem tolerância, +30 dias', st.ativo === true && st.em_tolerancia === false && st.renovar === false && st.dias_restantes > 25);
  teste('aviso sai do ar após renovar', st.aviso_renovar === undefined && st.renovar === false);

  s.close();
  try { fs.unlinkSync(process.env.DADOS_FILE); } catch {}
  if (!process.exitCode) console.log(`\nTodos os ${ok} testes de ponta a ponta da renovação passaram.`);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
