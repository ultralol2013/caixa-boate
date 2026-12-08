// Geração da ativação no servidor de vendas.
// Usa a MESMA assinatura (Ed25519) do gerador do Jhou, então o programa do cliente
// (que confere com a chave pública embutida) aceita a ativação gerada aqui.
//
// A CHAVE PRIVADA fica só no servidor, numa variável de ambiente (PRIVATE_KEY_PEM)
// ou num arquivo apontado por PRIVATE_KEY_FILE. Nunca vai para o programa do cliente.

const crypto = require('crypto');
const fs = require('fs');

const TIPOS = ['completa', 'teste', 'mensal', 'anual'];
const normaliza = (c) => String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

// Carrega a chave privada do ambiente (só uma vez).
let _chaveCache = null;
function chavePrivada(explicita) {
  if (explicita) return explicita;
  if (_chaveCache) return _chaveCache;
  const pem = process.env.PRIVATE_KEY_PEM
    || (process.env.PRIVATE_KEY_FILE && fs.existsSync(process.env.PRIVATE_KEY_FILE) ? fs.readFileSync(process.env.PRIVATE_KEY_FILE, 'utf8') : null);
  if (!pem) throw new Error('Chave de ativação não configurada no servidor (PRIVATE_KEY_PEM ou PRIVATE_KEY_FILE).');
  _chaveCache = crypto.createPrivateKey(pem);
  return _chaveCache;
}

// Gera o código de ativação para uma máquina. validade = '' (sem prazo) ou 'AAAA-MM-DD'.
function gerar(codigoMaquina, tipo = 'completa', validade = '', chave) {
  const cod = normaliza(codigoMaquina);
  if (!/^[2-9A-HJ-NP-Z]{20}$/.test(cod)) throw new Error('Código da máquina inválido. Confira: são 20 letras/números.');
  if (!TIPOS.includes(tipo)) throw new Error(`Tipo inválido. Use: ${TIPOS.join(', ')}.`);
  if (validade && !/^\d{4}-\d{2}-\d{2}$/.test(validade)) throw new Error('Validade deve ser AAAA-MM-DD.');
  const corpo = `v1|${tipo}|${validade}`;
  const assinatura = crypto.sign(null, Buffer.from(cod + '|' + corpo, 'utf8'), chavePrivada(chave));
  return Buffer.from(corpo, 'utf8').toString('base64url') + '.' + assinatura.toString('base64url');
}

// Data (AAAA-MM-DD) daqui a N dias, no fuso local do servidor.
function dataMais(dias) {
  const d = new Date();
  d.setDate(d.getDate() + Number(dias));
  return d.toISOString().slice(0, 10);
}

module.exports = { gerar, dataMais, normaliza, TIPOS };
