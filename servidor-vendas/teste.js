// Testes do servidor de vendas (não precisa de internet nem do Mercado Pago).
// Prova que a ativação gerada aqui é aceita pela MESMA conferência do programa do cliente.
const assert = require('assert');
const crypto = require('crypto');
const ativacao = require('./ativacao');
const dados = require('./dados');
const licenca = require('../src/licenca'); // a conferência que roda no programa do cliente

let ok = 0;
function teste(nome, fn) { try { fn(); console.log('ok  -', nome); ok++; } catch (e) { console.log('ERRO -', nome); console.error('   ', e.message); process.exitCode = 1; } }

// Par de chaves de teste (no servidor de verdade é a chave do Jhou, via PRIVATE_KEY_PEM).
const par = crypto.generateKeyPairSync('ed25519');
const pub = par.publicKey;
const MAQ = '7KQ2M-XB9TR-H4NPW-3FZ8C';

teste('ativação vitalícia (completa, sem prazo) é aceita pelo programa', () => {
  const codigo = ativacao.gerar(MAQ, 'completa', '', par.privateKey);
  const info = licenca.conferir(codigo, MAQ, pub);
  assert.strictEqual(info.tipo, 'completa');
  assert.strictEqual(info.validade, '');
});

teste('ativação mensal com validade é aceita e traz a data', () => {
  const val = ativacao.dataMais(30);
  const codigo = ativacao.gerar(MAQ, 'mensal', val, par.privateKey);
  const info = licenca.conferir(codigo, MAQ, pub);
  assert.strictEqual(info.tipo, 'mensal');
  assert.strictEqual(info.validade, val);
});

teste('ativação de uma máquina NÃO serve em outra', () => {
  const codigo = ativacao.gerar(MAQ, 'completa', '', par.privateKey);
  assert.throws(() => licenca.conferir(codigo, 'AAAAA-BBBBB-CCCCC-DDDDD', pub), /não confere/);
});

teste('código de máquina inválido é recusado', () => {
  assert.throws(() => ativacao.gerar('123', 'completa', '', par.privateKey), /inválido/);
});

teste('banco: planos padrão vêm com vitalício R$5.000 e mensal R$300', () => {
  const p = dados.padrao();
  assert.strictEqual(p.config.planos.vitalicio.preco, 500000);
  assert.strictEqual(p.config.planos.mensal.preco, 30000);
  assert.strictEqual(p.config.planos.mensal.dias, 30);
});

teste('banco: senha do admin com scrypt confere certo e recusa errado', () => {
  const h = dados.hashSenha('segredo');
  assert.ok(dados.confereSenha('segredo', h));
  assert.ok(!dados.confereSenha('errado', h));
});

if (!process.exitCode) console.log(`\nTodos os ${ok} testes passaram.`);
