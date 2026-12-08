// Envio de e-mails do servidor de vendas, usando a API de Email Sending da Cloudflare.
// O token da Cloudflare fica só no servidor (cadastrado no painel de admin), nunca no código.
//
// Mensagens enviadas:
//  - Ativação: quando a compra é aprovada, manda o código de ativação para o cliente.
//  - Vencimento: avisa quando o plano mensal está perto de vencer e quando venceu.

// Permite injetar um "fetch" nos testes; por padrão usa o global do Node 18+.
function _fetch() { return globalThis.fetch; }

const fmtData = (iso) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('/') : iso || '');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function configurado(cfg) {
  return !!(cfg && cfg.cloudflare_token && cfg.cloudflare_conta && cfg.email_remetente);
}

// Envia um e-mail. Lança erro com mensagem amigável se algo faltar ou a API recusar.
async function enviar({ token, conta, from, to, subject, html, text }, fetchFn = _fetch()) {
  if (!token) throw new Error('E-mail não configurado: falta o token da Cloudflare.');
  if (!conta) throw new Error('E-mail não configurado: falta o Account ID da Cloudflare.');
  if (!from) throw new Error('E-mail não configurado: falta o remetente.');
  if (!to || !/.+@.+\..+/.test(to)) throw new Error('E-mail do destinatário inválido.');
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(conta)}/email/sending/send`;
  const r = await fetchFn(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to, from, subject, html, text }),
  });
  let d = {};
  try { d = await r.json(); } catch { /* algumas respostas podem não ter corpo */ }
  if (!r.ok || d.success === false) {
    const msg = (d.errors && d.errors[0] && d.errors[0].message) || `Erro ${r.status} ao enviar o e-mail.`;
    throw new Error(msg);
  }
  return d;
}

// ---------- modelos de e-mail ----------
function modeloAtivacao(venda, empresa) {
  const vinc = venda.validade
    ? `Seu plano é <b>mensal</b> e vale até <b>${fmtData(venda.validade)}</b>. Perto de vencer, o próprio programa avisa para renovar.`
    : 'Seu plano é <b>vitalício</b> — não vence.';
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#222">
    <h2 style="color:#6b21a8">Pagamento confirmado! 🎉</h2>
    <p>Obrigado pela compra do <b>${esc(empresa)}</b>.</p>
    <p>Copie o <b>código de ativação</b> abaixo e cole no programa, na tela <b>“Ativação do sistema”</b>:</p>
    <pre style="background:#f3f0fa;border:1px solid #e3dcf2;border-radius:8px;padding:12px;white-space:pre-wrap;word-break:break-all;font-size:13px">${esc(venda.ativacao)}</pre>
    <p>${vinc}</p>
    <p style="color:#777;font-size:13px">Guarde este e-mail. Se precisar, é só colar o código de novo.</p>
  </div>`;
  const text = `Pagamento confirmado!\n\nCódigo de ativação (cole na tela "Ativação do sistema"):\n\n${venda.ativacao}\n\n${venda.validade ? 'Plano mensal — vale até ' + fmtData(venda.validade) + '.' : 'Plano vitalício — não vence.'}`;
  return { subject: `${empresa}: seu código de ativação`, html, text };
}

function modeloVencimento(venda, empresa, dias, siteUrl) {
  const vencido = dias <= 0;
  const quando = fmtData(venda.validade);
  const linhaPrazo = vencido
    ? `Seu plano mensal <b>venceu em ${quando}</b>.`
    : `Seu plano mensal vence em <b>${dias} dia(s)</b> (em ${quando}).`;
  const comoRenovar = `Para renovar, abra o programa e clique em <b>“Renovar plano mensal”</b>${siteUrl ? `, ou acesse <a href="${esc(siteUrl)}">${esc(siteUrl)}</a>` : ''}. O pagamento é por Pix e a renovação é na hora (+30 dias).`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#222">
    <h2 style="color:${vencido ? '#b91c1c' : '#b45309'}">${vencido ? 'Seu plano venceu' : 'Seu plano está vencendo'}</h2>
    <p>${linhaPrazo}</p>
    <p>${comoRenovar}</p>
    ${vencido ? '<p style="color:#b91c1c">Depois de alguns dias sem pagamento, o sistema é bloqueado. Renove para não parar.</p>' : ''}
    <p style="color:#777;font-size:13px">${esc(empresa)}</p>
  </div>`;
  const text = `${vencido ? 'Seu plano mensal venceu em ' + quando + '.' : 'Seu plano mensal vence em ' + dias + ' dia(s) (em ' + quando + ').'}\n\nPara renovar, abra o programa e clique em "Renovar plano mensal"${siteUrl ? ', ou acesse ' + siteUrl : ''}. Pix, renovação na hora (+30 dias).`;
  return { subject: vencido ? `${empresa}: seu plano venceu — renove` : `${empresa}: seu plano vence em ${dias} dia(s)`, html, text };
}

// ---------- notificações de alto nível ----------
async function notificarAtivacao(cfg, venda, fetchFn) {
  if (!configurado(cfg) || !venda.email) return { enviado: false, motivo: 'sem_config_ou_email' };
  const m = modeloAtivacao(venda, cfg.empresa || 'Caixa Boate');
  await enviar({ token: cfg.cloudflare_token, conta: cfg.cloudflare_conta, from: cfg.email_remetente, to: venda.email, ...m }, fetchFn);
  return { enviado: true };
}

async function notificarVencimento(cfg, venda, dias, fetchFn) {
  if (!configurado(cfg) || !venda.email) return { enviado: false, motivo: 'sem_config_ou_email' };
  const m = modeloVencimento(venda, cfg.empresa || 'Caixa Boate', dias, cfg.site_url);
  await enviar({ token: cfg.cloudflare_token, conta: cfg.cloudflare_conta, from: cfg.email_remetente, to: venda.email, ...m }, fetchFn);
  return { enviado: true };
}

module.exports = { enviar, configurado, modeloAtivacao, modeloVencimento, notificarAtivacao, notificarVencimento };
