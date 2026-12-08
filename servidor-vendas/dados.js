// Banco de dados do servidor de vendas: um arquivo JSON simples (sem dependências).
// Guarda os planos/preços, o token do Mercado Pago, a senha do admin, os cupons e as vendas.
// Gravação atômica (tmp + rename) para não corromper se faltar energia.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ARQUIVO = process.env.DADOS_FILE || path.join(__dirname, 'dados.json');

// Senha do admin: scrypt com sal, igual ao padrão do sistema do caixa.
function hashSenha(senha) {
  const sal = crypto.randomBytes(16);
  const dk = crypto.scryptSync(String(senha), sal, 32);
  return sal.toString('hex') + ':' + dk.toString('hex');
}
function confereSenha(senha, hash) {
  if (!hash || !hash.includes(':')) return false;
  const [salHex, dkHex] = hash.split(':');
  const dk = crypto.scryptSync(String(senha), Buffer.from(salHex, 'hex'), 32);
  const alvo = Buffer.from(dkHex, 'hex');
  return dk.length === alvo.length && crypto.timingSafeEqual(dk, alvo);
}

function padrao() {
  return {
    config: {
      empresa: 'Caixa Boate',
      // Preços em centavos (R$ 5.000,00 e R$ 300,00). A dona do produto pode mudar no painel.
      planos: {
        vitalicio: { nome: 'Vitalício', tipo: 'completa', preco: 500000, dias: null, ativo: true },
        mensal: { nome: 'Mensal', tipo: 'mensal', preco: 30000, dias: 30, ativo: true },
      },
      mp_token: '',          // Access Token de produção do Mercado Pago (fica só aqui no servidor)
      admin_hash: '',        // senha do painel de administrador
      contato_whatsapp: '',  // opcional, mostrado ao cliente
      // Notificação por e-mail (Cloudflare Email Sending). Token fica só aqui no servidor.
      cloudflare_token: '',  // API Token da Cloudflare
      cloudflare_conta: '8fae71e5360ed415ea094ed3a56dced3', // Account ID (pode trocar no painel)
      email_remetente: 'vendas@email.sistemaboate.com.br',  // remetente (domínio email.sistemaboate.com.br)
      site_url: 'https://vendas.sistemaboate.com.br',       // endereço da página de compra (usado nos e-mails)
    },
    cupons: {},  // CODIGO -> { tipo:'percentual'|'fixo', valor, ativo, usos, max_usos, validade }
    vendas: [],  // histórico de compras e ativações geradas
  };
}

function ler() {
  try {
    const d = JSON.parse(fs.readFileSync(ARQUIVO, 'utf8'));
    // completa chaves que faltarem (versões antigas)
    const p = padrao();
    d.config = { ...p.config, ...(d.config || {}) };
    d.config.planos = { ...p.config.planos, ...(d.config.planos || {}) };
    d.cupons = d.cupons || {};
    d.vendas = d.vendas || [];
    return d;
  } catch {
    return padrao();
  }
}

function salvar(d) {
  const tmp = ARQUIVO + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2));
  fs.renameSync(tmp, ARQUIVO);
  return d;
}

// Lê, deixa a função mexer, e salva. Retorna o que a função retornar.
function atualizar(fn) {
  const d = ler();
  const r = fn(d);
  salvar(d);
  return r;
}

module.exports = { ler, salvar, atualizar, hashSenha, confereSenha, ARQUIVO, padrao };
