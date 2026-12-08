// Servidor de vendas do Caixa Boate (roda em vendas.sistemaboate.com.br).
// Mostra a página de compra, cria o pagamento no Mercado Pago, confirma CONSULTANDO a API
// (sem webhook) e, quando aprova, gera a ativação daquela máquina e mostra ao cliente.
//
// Sem dependências externas: só o Node. Se não houver token do Mercado Pago configurado,
// entra em "modo simulação" (aprova sozinho em alguns segundos) para testes.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ativacao = require('./ativacao');
const mp = require('./mercadopago');
const dados = require('./dados');
const email = require('./email');

const PUBLICO = path.join(__dirname, 'public');
const PORTA = Number(process.env.PORT || 3800);
const SIMULA_SEGUNDOS = Number(process.env.SIMULA_SEGUNDOS || 8);

const ESTATICOS = {
  '/': 'compra.html',
  '/compra': 'compra.html',
  '/admin': 'admin.html',
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

function enviar(res, status, obj, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(obj));
}

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let c = '';
    req.on('data', (d) => { c += d; if (c.length > 20000) { reject(new Error('Pedido grande demais.')); req.destroy(); } });
    req.on('end', () => { try { resolve(c ? JSON.parse(c) : {}); } catch { reject(new Error('Pedido inválido.')); } });
  });
}

const brl = (cent) => (cent / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// ---------- cupom ----------
function aplicarCupom(d, codigo, preco) {
  if (!codigo) return { desconto: 0, cupom: null };
  const cod = String(codigo).toUpperCase().trim();
  const c = d.cupons[cod];
  if (!c || !c.ativo) throw new Error('Cupom inválido.');
  if (c.validade && new Date().toISOString().slice(0, 10) > c.validade) throw new Error('Cupom vencido.');
  if (c.max_usos && (c.usos || 0) >= c.max_usos) throw new Error('Cupom esgotado.');
  const desconto = c.tipo === 'percentual' ? Math.round((preco * Number(c.valor)) / 100) : Math.min(preco, Math.round(Number(c.valor)));
  return { desconto: Math.max(0, Math.min(preco, desconto)), cupom: cod };
}

// ---------- compra ----------
async function comprar(d, body) {
  const planoId = String(body.plano || '');
  const plano = d.config.planos[planoId];
  if (!plano || !plano.ativo) throw new Error('Escolha um plano válido.');
  const maq = ativacao.normaliza(body.codigo_maquina);
  if (!/^[2-9A-HJ-NP-Z]{20}$/.test(maq)) throw new Error('Código da máquina inválido. Ele aparece na tela de ativação do programa (20 letras/números).');
  const { desconto, cupom } = aplicarCupom(d, body.cupom, plano.preco);
  const valorFinal = Math.max(0, plano.preco - desconto);

  const venda = {
    id: crypto.randomUUID(),
    criado_em: new Date().toISOString(),
    plano: planoId, plano_nome: plano.nome, tipo: plano.tipo, dias: plano.dias,
    codigo_maquina: maq, cupom,
    preco: plano.preco, desconto, valor_final: valorFinal,
    email: String(body.email || '').slice(0, 120),
    status: 'pendente', mp_id: null, ativacao: null, validade: null,
  };

  const token = d.config.mp_token || process.env.MP_TOKEN || '';
  if (token) {
    const pag = await mp.criarPagamentoPix({ token, valor: valorFinal, descricao: `Caixa Boate — ${plano.nome}`, email: venda.email, referencia: venda.id });
    venda.mp_id = pag.id;
    venda.qr_code = pag.qr_code;
    venda.qr_code_base64 = pag.qr_code_base64;
    venda.simulado = false;
  } else {
    // Modo simulação (sem token configurado): aprova sozinho em alguns segundos, para testes.
    venda.simulado = true;
    venda.aprova_em = Date.now() + SIMULA_SEGUNDOS * 1000;
    venda.qr_code = 'SIMULACAO-SEM-MERCADO-PAGO';
    venda.qr_code_base64 = '';
  }
  d.vendas.push(venda);
  return venda;
}

function gerarAtivacaoVenda(venda) {
  const validade = venda.dias ? ativacao.dataMais(venda.dias) : '';
  const codigo = ativacao.gerar(venda.codigo_maquina, venda.tipo, validade);
  venda.ativacao = codigo;
  venda.validade = validade || null;
  venda.status = 'aprovado';
  venda.aprovado_em = new Date().toISOString();
  return codigo;
}

// Consulta o status da venda: pergunta ao Mercado Pago (ou simula) e, se aprovou, gera a ativação.
async function status(d, vendaId) {
  const venda = d.vendas.find((v) => v.id === vendaId);
  if (!venda) throw new Error('Venda não encontrada.');
  if (venda.status === 'aprovado') return { status: 'aprovado', ativacao: venda.ativacao, validade: venda.validade, valor: venda.valor_final };

  let aprovado = false;
  if (venda.simulado) {
    aprovado = Date.now() >= venda.aprova_em;
  } else {
    const token = d.config.mp_token || process.env.MP_TOKEN || '';
    const r = await mp.consultar({ token, id: venda.mp_id });
    venda.mp_status = r.status;
    aprovado = r.status === 'approved';
    if (r.status === 'rejected' || r.status === 'cancelled') venda.status = 'recusado';
  }
  if (aprovado) {
    gerarAtivacaoVenda(venda);
    if (venda.cupom && d.cupons[venda.cupom]) d.cupons[venda.cupom].usos = (d.cupons[venda.cupom].usos || 0) + 1;
    // Avisa o cliente por e-mail com o código de ativação (não quebra a venda se o e-mail falhar).
    if (!venda.email_enviado) {
      try { const r = await email.notificarAtivacao(d.config, venda); if (r.enviado) venda.email_enviado = true; }
      catch (e) { venda.email_erro = e.message; }
    }
    return { status: 'aprovado', ativacao: venda.ativacao, validade: venda.validade, valor: venda.valor_final };
  }
  return { status: venda.status === 'recusado' ? 'recusado' : 'pendente' };
}

function servirEstatico(res, pathname) {
  let arquivo = ESTATICOS[pathname];
  if (!arquivo && /^\/[\w.-]+\.(html|js|css|png|svg)$/.test(pathname)) arquivo = pathname.slice(1);
  if (!arquivo) return false;
  const full = path.join(PUBLICO, arquivo);
  if (!full.startsWith(PUBLICO) || !fs.existsSync(full)) return false;
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(full));
  return true;
}

// ---------- painel do administrador (Jhou) ----------
const sessoesAdmin = new Map();           // token -> { expira }
const SESSAO_ADMIN_HORAS = 12;
const tentativasLogin = new Map();        // ip -> [timestamps]

function ipDe(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
}
function loginBloqueado(ip) {
  const agora = Date.now();
  const lista = (tentativasLogin.get(ip) || []).filter((t) => agora - t < 15 * 60 * 1000);
  tentativasLogin.set(ip, lista);
  return lista.length >= 8;  // 8 tentativas por 15 min
}
function registrarTentativa(ip) {
  const lista = tentativasLogin.get(ip) || [];
  lista.push(Date.now());
  tentativasLogin.set(ip, lista);
}
function lerCookie(req, nome) {
  const c = req.headers.cookie || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + nome + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function tokenAdmin(req) {
  const t = lerCookie(req, 'admin');
  if (!t) return null;
  const s = sessoesAdmin.get(t);
  if (!s || Date.now() > s.expira) { if (s) sessoesAdmin.delete(t); return null; }
  return t;
}
const seguroHttps = () => (process.env.COOKIE_SEGURO === '1' ? '; Secure' : '');

// Esconde o token do Mercado Pago: nunca devolve o valor, só se está configurado e os últimos dígitos.
function mascarar(token) {
  if (!token) return '';
  const t = String(token);
  return t.length <= 6 ? '••••' : '••••' + t.slice(-4);
}

// Monta o estado que o painel mostra (sem segredos).
function estadoAdmin(d) {
  const vendas = [...d.vendas].sort((a, b) => (b.criado_em || '').localeCompare(a.criado_em || ''));
  const aprovadas = vendas.filter((v) => v.status === 'aprovado');
  const receita = aprovadas.reduce((s, v) => s + (v.valor_final || 0), 0);
  return {
    empresa: d.config.empresa,
    contato_whatsapp: d.config.contato_whatsapp || '',
    planos: d.config.planos,
    mp_configurado: !!(d.config.mp_token || process.env.MP_TOKEN),
    mp_mascara: mascarar(d.config.mp_token),
    mp_por_ambiente: !d.config.mp_token && !!process.env.MP_TOKEN,  // veio de variável de ambiente
    email_configurado: email.configurado(d.config),
    email_mascara: mascarar(d.config.cloudflare_token),
    cloudflare_conta: d.config.cloudflare_conta || '',
    email_remetente: d.config.email_remetente || '',
    site_url: d.config.site_url || '',
    chave_ativacao_ok: !!(process.env.PRIVATE_KEY_PEM || process.env.PRIVATE_KEY_FILE),
    cupons: d.cupons,
    resumo: { total_vendas: vendas.length, aprovadas: aprovadas.length, receita, receita_texto: brl(receita) },
    vendas: vendas.slice(0, 200).map((v) => ({
      id: v.id, criado_em: v.criado_em, aprovado_em: v.aprovado_em || null,
      plano_nome: v.plano_nome, tipo: v.tipo, status: v.status,
      codigo_maquina: v.codigo_maquina, email: v.email || '', cupom: v.cupom || '',
      valor_final: v.valor_final, valor_texto: brl(v.valor_final),
      validade: v.validade || null, ativacao: v.ativacao || null, simulado: !!v.simulado, manual: !!v.manual,
    })),
  };
}

function exigeAdmin(req, res) {
  if (!tokenAdmin(req)) { enviar(res, 401, { erro: 'Faça login no painel.' }); return false; }
  return true;
}

async function rotaAdmin(req, res, url) {
  const p = url.pathname;

  // estado da senha (o painel usa para saber se é a primeira vez)
  if (req.method === 'GET' && p === '/api/admin/sessao') {
    const d = dados.ler();
    return enviar(res, 200, { logado: !!tokenAdmin(req), tem_senha: !!d.config.admin_hash, empresa: d.config.empresa });
  }

  if (req.method === 'POST' && p === '/api/admin/login') {
    const ip = ipDe(req);
    if (loginBloqueado(ip)) return enviar(res, 429, { erro: 'Muitas tentativas. Espere alguns minutos.' });
    const body = await lerCorpo(req);
    const senha = String(body.senha || '');
    if (senha.length < 6) return enviar(res, 400, { erro: 'A senha precisa ter ao menos 6 caracteres.' });
    const d = dados.ler();
    if (!d.config.admin_hash) {
      // primeira vez: esta senha vira a senha do painel
      d.config.admin_hash = dados.hashSenha(senha);
      dados.salvar(d);
    } else if (!dados.confereSenha(senha, d.config.admin_hash)) {
      registrarTentativa(ip);
      return enviar(res, 401, { erro: 'Senha incorreta.' });
    }
    const token = crypto.randomBytes(24).toString('hex');
    sessoesAdmin.set(token, { expira: Date.now() + SESSAO_ADMIN_HORAS * 3600 * 1000 });
    return enviar(res, 200, { ok: true }, { 'Set-Cookie': `admin=${token}; HttpOnly; SameSite=Strict; Path=/${seguroHttps()}; Max-Age=${SESSAO_ADMIN_HORAS * 3600}` });
  }

  if (req.method === 'POST' && p === '/api/admin/logout') {
    const t = lerCookie(req, 'admin'); if (t) sessoesAdmin.delete(t);
    return enviar(res, 200, { ok: true }, { 'Set-Cookie': 'admin=; HttpOnly; Path=/; Max-Age=0' });
  }

  if (req.method === 'GET' && p === '/api/admin/estado') {
    if (!exigeAdmin(req, res)) return;
    return enviar(res, 200, estadoAdmin(dados.ler()));
  }

  // troca a senha do painel
  if (req.method === 'POST' && p === '/api/admin/senha') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const nova = String(body.nova || '');
    if (nova.length < 6) return enviar(res, 400, { erro: 'A nova senha precisa ter ao menos 6 caracteres.' });
    const d = dados.ler();
    if (d.config.admin_hash && !dados.confereSenha(String(body.atual || ''), d.config.admin_hash)) return enviar(res, 401, { erro: 'Senha atual incorreta.' });
    d.config.admin_hash = dados.hashSenha(nova);
    dados.salvar(d);
    return enviar(res, 200, { ok: true });
  }

  // salva o token do Mercado Pago (fica só no servidor)
  if (req.method === 'POST' && p === '/api/admin/mp-token') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const d = dados.ler();
    d.config.mp_token = String(body.token || '').trim();
    dados.salvar(d);
    return enviar(res, 200, { ok: true, mp_configurado: !!(d.config.mp_token || process.env.MP_TOKEN), mp_mascara: mascarar(d.config.mp_token) });
  }

  // salva empresa/contato
  if (req.method === 'POST' && p === '/api/admin/empresa') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const d = dados.ler();
    if (body.empresa != null) d.config.empresa = String(body.empresa).slice(0, 80);
    if (body.contato_whatsapp != null) d.config.contato_whatsapp = String(body.contato_whatsapp).slice(0, 40);
    dados.salvar(d);
    return enviar(res, 200, { ok: true });
  }

  // edita um plano (preço em reais -> centavos, nome, ativo)
  if (req.method === 'POST' && p === '/api/admin/plano') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const id = String(body.id || '');
    const d = dados.ler();
    const plano = d.config.planos[id];
    if (!plano) return enviar(res, 400, { erro: 'Plano não encontrado.' });
    if (body.preco_reais != null) {
      const reais = Number(String(body.preco_reais).replace(',', '.'));
      if (!isFinite(reais) || reais < 0) return enviar(res, 400, { erro: 'Preço inválido.' });
      plano.preco = Math.round(reais * 100);
    }
    if (body.nome != null) plano.nome = String(body.nome).slice(0, 40);
    if (body.ativo != null) plano.ativo = body.ativo === true || body.ativo === '1' || body.ativo === 1;
    dados.salvar(d);
    return enviar(res, 200, { ok: true, planos: d.config.planos });
  }

  // cria ou atualiza um cupom
  if (req.method === 'POST' && p === '/api/admin/cupom') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const cod = String(body.codigo || '').toUpperCase().trim();
    if (!/^[A-Z0-9]{3,20}$/.test(cod)) return enviar(res, 400, { erro: 'Código do cupom: 3 a 20 letras/números, sem espaço.' });
    const tipo = body.tipo === 'fixo' ? 'fixo' : 'percentual';
    const valor = tipo === 'percentual' ? Math.max(1, Math.min(100, Math.round(Number(body.valor) || 0)))
                                         : Math.max(1, Math.round((Number(String(body.valor).replace(',', '.')) || 0) * 100));
    if (!valor) return enviar(res, 400, { erro: 'Informe o valor do desconto.' });
    const validade = body.validade && /^\d{4}-\d{2}-\d{2}$/.test(body.validade) ? body.validade : '';
    const d = dados.ler();
    const antigo = d.cupons[cod] || {};
    d.cupons[cod] = {
      tipo, valor, validade,
      ativo: body.ativo != null ? (body.ativo === true || body.ativo === '1') : (antigo.ativo !== false),
      max_usos: body.max_usos != null ? Math.max(0, Math.round(Number(body.max_usos) || 0)) : (antigo.max_usos || 0),
      usos: antigo.usos || 0,
    };
    dados.salvar(d);
    return enviar(res, 200, { ok: true, cupons: d.cupons });
  }

  // liga/desliga um cupom
  if (req.method === 'POST' && p === '/api/admin/cupom-ativo') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const cod = String(body.codigo || '').toUpperCase().trim();
    const d = dados.ler();
    if (!d.cupons[cod]) return enviar(res, 400, { erro: 'Cupom não encontrado.' });
    d.cupons[cod].ativo = body.ativo === true || body.ativo === '1';
    dados.salvar(d);
    return enviar(res, 200, { ok: true, cupons: d.cupons });
  }

  // remove um cupom
  if (req.method === 'POST' && p === '/api/admin/cupom-remover') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const cod = String(body.codigo || '').toUpperCase().trim();
    const d = dados.ler();
    delete d.cupons[cod];
    dados.salvar(d);
    return enviar(res, 200, { ok: true, cupons: d.cupons });
  }

  // gera uma ativação manual (ex.: cliente pagou por fora / suporte)
  if (req.method === 'POST' && p === '/api/admin/ativacao-manual') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const maq = ativacao.normaliza(body.codigo_maquina);
    if (!/^[2-9A-HJ-NP-Z]{20}$/.test(maq)) return enviar(res, 400, { erro: 'Código da máquina inválido (20 letras/números).' });
    const planoId = String(body.plano || 'vitalicio');
    const d = dados.ler();
    const plano = d.config.planos[planoId];
    if (!plano) return enviar(res, 400, { erro: 'Plano não encontrado.' });
    const validade = plano.dias ? ativacao.dataMais(plano.dias) : '';
    const codigo = ativacao.gerar(maq, plano.tipo, validade);
    const venda = {
      id: crypto.randomUUID(), criado_em: new Date().toISOString(), aprovado_em: new Date().toISOString(),
      plano: planoId, plano_nome: plano.nome, tipo: plano.tipo, dias: plano.dias,
      codigo_maquina: maq, cupom: null, preco: plano.preco, desconto: 0, valor_final: 0,
      email: String(body.email || '').slice(0, 120), status: 'aprovado', mp_id: null,
      ativacao: codigo, validade: validade || null, manual: true, simulado: false,
    };
    if (venda.email) {
      try { const r = await email.notificarAtivacao(d.config, venda); if (r.enviado) venda.email_enviado = true; }
      catch (e) { venda.email_erro = e.message; }
    }
    d.vendas.push(venda);
    dados.salvar(d);
    return enviar(res, 200, { ok: true, ativacao: codigo, validade: validade || null, email_enviado: !!venda.email_enviado });
  }

  // salva as configurações de e-mail (Cloudflare): token, conta, remetente e site
  if (req.method === 'POST' && p === '/api/admin/email') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const d = dados.ler();
    if (body.token != null) d.config.cloudflare_token = String(body.token).trim();
    if (body.conta != null) d.config.cloudflare_conta = String(body.conta).trim();
    if (body.remetente != null) d.config.email_remetente = String(body.remetente).trim();
    if (body.site_url != null) d.config.site_url = String(body.site_url).trim();
    dados.salvar(d);
    return enviar(res, 200, { ok: true, email_configurado: email.configurado(d.config), email_mascara: mascarar(d.config.cloudflare_token) });
  }

  // envia um e-mail de teste para conferir se a Cloudflare está configurada certa
  if (req.method === 'POST' && p === '/api/admin/email-teste') {
    if (!exigeAdmin(req, res)) return;
    const body = await lerCorpo(req);
    const para = String(body.para || '').trim();
    const d = dados.ler();
    try {
      await email.enviar({
        token: d.config.cloudflare_token, conta: d.config.cloudflare_conta, from: d.config.email_remetente, to: para,
        subject: `${d.config.empresa || 'Caixa Boate'}: e-mail de teste`,
        html: '<p>Este é um <b>e-mail de teste</b> do sistema de vendas. Se você recebeu, a configuração está correta. ✅</p>',
        text: 'E-mail de teste do sistema de vendas. Se você recebeu, está tudo certo.',
      });
      return enviar(res, 200, { ok: true });
    } catch (e) { return enviar(res, 400, { erro: e.message }); }
  }

  return null;  // não é rota de admin
}

async function atender(req, res) {
  const url = new URL(req.url, 'http://local');
  try {
    if (req.method === 'GET' && servirEstatico(res, url.pathname)) return;

    if (url.pathname.startsWith('/api/admin/')) {
      const r = await rotaAdmin(req, res, url);
      if (r !== null) return;  // rotaAdmin já respondeu
    }

    if (req.method === 'GET' && url.pathname === '/api/planos') {
      const d = dados.ler();
      const planos = Object.entries(d.config.planos)
        .filter(([, p]) => p.ativo)
        .map(([id, p]) => ({ id, nome: p.nome, preco: p.preco, preco_texto: brl(p.preco), mensal: !!p.dias }));
      // CORS liberado: a página de venda (sistemaboate.com.br) lê os preços daqui (vendas.sistemaboate.com.br).
      return enviar(res, 200, { planos, empresa: d.config.empresa, contato: d.config.contato_whatsapp || '', mp_configurado: !!(d.config.mp_token || process.env.MP_TOKEN) }, { 'Access-Control-Allow-Origin': '*' });
    }

    if (req.method === 'POST' && url.pathname === '/api/comprar') {
      const body = await lerCorpo(req);
      const d = dados.ler();
      const venda = await comprar(d, body);
      dados.salvar(d);
      return enviar(res, 200, {
        venda_id: venda.id, valor_final: venda.valor_final, valor_texto: brl(venda.valor_final),
        desconto: venda.desconto, desconto_texto: brl(venda.desconto),
        qr_code: venda.qr_code, qr_code_base64: venda.qr_code_base64, simulado: !!venda.simulado,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const d = dados.ler();
      const r = await status(d, url.searchParams.get('venda'));
      dados.salvar(d);
      return enviar(res, 200, r);
    }

    enviar(res, 404, { erro: 'Não encontrado.' });
  } catch (e) {
    enviar(res, 400, { erro: e.message });
  }
}

// Checa os planos mensais e avisa por e-mail quem está perto de vencer (1 a 3 dias) e quem venceu.
// Cada aviso é enviado uma única vez (marca na venda), para não encher a caixa de entrada do cliente.
async function verificarVencimentos(d = dados.ler(), fetchFn) {
  if (!email.configurado(d.config)) return { enviados: 0 };
  const hoje = new Date().toISOString().slice(0, 10);
  const atualPorMaquina = new Map();
  for (const v of d.vendas) {
    if (v.status !== 'aprovado' || v.tipo !== 'mensal' || !v.validade || !v.email) continue;
    const atual = atualPorMaquina.get(v.codigo_maquina);
    if (!atual || (v.aprovado_em || '') > (atual.aprovado_em || '')) atualPorMaquina.set(v.codigo_maquina, v);
  }
  let enviados = 0;
  for (const v of atualPorMaquina.values()) {
    const dias = Math.ceil((Date.parse(v.validade + 'T23:59:59') - Date.now()) / 86400000);
    try {
      if (dias > 0 && dias <= 3 && !v.aviso_venc_enviado) {
        await email.notificarVencimento(d.config, v, dias, fetchFn); v.aviso_venc_enviado = hoje; enviados++;
      } else if (dias <= 0 && !v.aviso_vencido_enviado) {
        await email.notificarVencimento(d.config, v, dias, fetchFn); v.aviso_vencido_enviado = hoje; enviados++;
      }
    } catch (e) { v.aviso_email_erro = e.message; }
  }
  if (enviados) dados.salvar(d);
  return { enviados };
}

function iniciar(porta = PORTA) {
  return new Promise((resolve) => {
    const s = http.createServer(atender);
    s.listen(porta, () => {
      // Agendador diário dos avisos de vencimento por e-mail (unref: não segura o processo nos testes).
      if (process.env.SEM_AGENDADOR !== '1') {
        const tick = () => verificarVencimentos().catch(() => {});
        const t1 = setTimeout(tick, 10000); if (t1.unref) t1.unref();
        const t2 = setInterval(tick, 12 * 3600 * 1000); if (t2.unref) t2.unref();
        s._agendador = t2;
      }
      resolve(s);
    });
  });
}

if (require.main === module) {
  iniciar().then((s) => console.log('Servidor de vendas no ar na porta', s.address().port));
}

module.exports = { iniciar, atender, comprar, status, aplicarCupom, gerarAtivacaoVenda, verificarVencimentos };
