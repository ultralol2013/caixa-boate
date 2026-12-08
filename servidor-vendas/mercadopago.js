// Mercado Pago — cria o pagamento (Pix) e confirma CONSULTANDO a API (sem webhook).
// O Access Token de produção fica só no servidor (no banco ou na variável MP_TOKEN).
const crypto = require('crypto');

const BASE = 'https://api.mercadopago.com';

async function req(token, metodo, caminho, corpo, extraHeaders = {}) {
  const r = await fetch(BASE + caminho, {
    method: metodo,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const texto = await r.text();
  let dados = {};
  try { dados = texto ? JSON.parse(texto) : {}; } catch { dados = { raw: texto }; }
  if (!r.ok) {
    const msg = dados && (dados.message || dados.error) ? (dados.message || dados.error) : `Mercado Pago respondeu ${r.status}`;
    const e = new Error(msg);
    e.status = r.status;
    e.detalhe = dados;
    throw e;
  }
  return dados;
}

// Cria um pagamento Pix. Retorna o id e os dados do QR Code para mostrar ao cliente.
async function criarPagamentoPix({ token, valor, descricao, email, referencia }) {
  const r = await req(token, 'POST', '/v1/payments', {
    transaction_amount: Number((valor / 100).toFixed(2)), // centavos -> reais
    description: descricao,
    payment_method_id: 'pix',
    external_reference: referencia || undefined,
    payer: { email: email || 'comprador@exemplo.com' },
  }, { 'X-Idempotency-Key': crypto.randomUUID() });
  const td = (r.point_of_interaction && r.point_of_interaction.transaction_data) || {};
  return {
    id: String(r.id),
    status: r.status, // 'pending' até pagar
    qr_code: td.qr_code || '',              // texto "copia e cola" do Pix
    qr_code_base64: td.qr_code_base64 || '', // imagem do QR (base64 PNG)
    ticket_url: td.ticket_url || '',
  };
}

// Consulta o status de um pagamento. Retorna 'approved', 'pending', 'rejected', etc.
async function consultar({ token, id }) {
  const r = await req(token, 'GET', '/v1/payments/' + encodeURIComponent(id));
  return { id: String(r.id), status: r.status, status_detail: r.status_detail };
}

module.exports = { criarPagamentoPix, consultar };
