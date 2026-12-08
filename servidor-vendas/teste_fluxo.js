// Teste do fluxo de compra de ponta a ponta, em modo simulação (sem Mercado Pago real).
// Prova: compra -> pendente -> (simula pagamento) -> aprovado -> ativação válida para a máquina.
const assert = require('assert');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');

// Ambiente de teste ANTES de carregar os módulos do servidor.
const par = crypto.generateKeyPairSync('ed25519');
process.env.PRIVATE_KEY_PEM = par.privateKey.export({ type: 'pkcs8', format: 'pem' });
process.env.DADOS_FILE = path.join(os.tmpdir(), 'vendas-teste-' + Date.now() + '.json');
process.env.SIMULA_SEGUNDOS = '1';
delete process.env.MP_TOKEN;

const dados = require('./dados');
const servidor = require('./servidor');
const licenca = require('../src/licenca');

// Prepara um cupom de 10%.
const d0 = dados.ler();
d0.cupons['BEMVINDO'] = { tipo: 'percentual', valor: 10, ativo: true, usos: 0, max_usos: 100, validade: '' };
dados.salvar(d0);

function req(porta, metodo, caminho, corpo) {
  return new Promise((resolve, reject) => {
    const data = corpo ? JSON.stringify(corpo) : null;
    const r = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const MAQ = '7KQ2M-XB9TR-H4NPW-3FZ8C';

(async () => {
  const s = await servidor.iniciar(0);
  const porta = s.address().port;
  let ok = 0; const teste = (n, c) => { if (c) { console.log('ok  -', n); ok++; } else { console.log('ERRO -', n); process.exitCode = 1; } };

  // planos
  let r = await req(porta, 'GET', '/api/planos');
  teste('planos listados (vitalício e mensal)', r.body.planos.length === 2 && r.body.planos.find((p) => p.id === 'vitalicio').preco === 500000);
  teste('modo simulação (sem token do Mercado Pago)', r.body.mp_configurado === false);

  // compra mensal com cupom 10% (R$300 -> R$270)
  r = await req(porta, 'POST', '/api/comprar', { plano: 'mensal', codigo_maquina: MAQ, cupom: 'BEMVINDO', email: 'cliente@teste.com' });
  teste('compra criada com desconto de 10% (R$ 270,00)', r.body.valor_final === 27000 && r.body.desconto === 3000);
  const venda = r.body.venda_id;

  // ainda pendente
  r = await req(porta, 'GET', '/api/status?venda=' + venda);
  teste('status começa pendente', r.body.status === 'pendente');

  // depois da "aprovação" simulada
  await esperar(1300);
  r = await req(porta, 'GET', '/api/status?venda=' + venda);
  teste('status vira aprovado e devolve a ativação', r.body.status === 'aprovado' && !!r.body.ativacao);

  // a ativação é válida para a máquina e é do tipo mensal com validade
  const info = licenca.conferir(r.body.ativacao, MAQ, par.publicKey);
  teste('ativação é mensal, válida para a máquina, com validade', info.tipo === 'mensal' && /^\d{4}-\d{2}-\d{2}$/.test(info.validade));

  // a mesma ativação NÃO vale em outra máquina
  let recusou = false;
  try { licenca.conferir(r.body.ativacao, 'AAAAA-BBBBB-CCCCC-DDDDD', par.publicKey); } catch { recusou = true; }
  teste('ativação não serve em outra máquina', recusou);

  // cupom inválido é recusado na compra
  r = await req(porta, 'POST', '/api/comprar', { plano: 'vitalicio', codigo_maquina: MAQ, cupom: 'NAOEXISTE' });
  teste('cupom inexistente é recusado', r.status === 400 && /Cupom/.test(r.body.erro));

  // código de máquina inválido é recusado
  r = await req(porta, 'POST', '/api/comprar', { plano: 'vitalicio', codigo_maquina: '123' });
  teste('código de máquina inválido é recusado', r.status === 400 && /máquina/i.test(r.body.erro));

  s.close();
  try { fs.unlinkSync(process.env.DADOS_FILE); } catch {}
  if (!process.exitCode) console.log(`\nTodos os ${ok} testes do fluxo passaram.`);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
