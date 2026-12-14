/* Tela do Caixa Boate (sem frameworks). */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

const FORMAS = { dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Débito', credito: 'Crédito' };
const CATS = { bar: 'BAR', quarto: 'QUARTO/SAÍDA', pg: 'PG', taxa: 'TAXA DE SERVIÇO', taxa_cliente: 'TAXA DE SERVIÇO (só cliente)',
  acrescimo: 'ACRÉSCIMO DO PAGAMENTO', acrescimo_cliente: 'ACRÉSCIMO DO PAGAMENTO (só cliente)' };
const CAT_LISTA = ['bar', 'quarto', 'pg'];
// Linha da taxa de serviço (porcentagem do cliente) para comanda e comprovante.
const nomeTaxa = (c) => `Taxa de serviço (${String(c.taxa_perc).replace('.', ',')}%)`;
// Linha do acréscimo da forma de pagamento (Pix, débito, crédito) para comanda e comprovante.
const nomeAcrescimo = (forma, perc) => `Acréscimo ${FORMAS[forma] || forma} (${String(perc).replace('.', ',')}%)`;
const STATUS_DIF = { correto: 'Caixa correto', sobra: 'Sobra', falta: 'Falta' };

const estado = { usuario: null, config: {}, tela: 'comandas', comandaId: null, caixaId: null, meninaId: null, meninaCaixa: null, historicoId: null, modoComanda: 'digitar' };
const ehDona = () => estado.usuario && estado.usuario.perfil === 'admin';
const pixAtivo = () => estado.config.pix_ativo === '1';
// Formas de pagamento que aparecem nas telas (Pix só quando ligado nas Configurações).
const formasUI = () => Object.fromEntries(Object.entries(FORMAS).filter(([k]) => k !== 'pix' || pixAtivo()));
const TIPO_MOV = { retirada: 'Retirada', suprimento: 'Suprimento', repasse: 'Pagamento à menina', recebimento_menina: 'Recebido de menina' };

// ---------- utilidades ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function brl(c) {
  return (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
// "1.234,56" / "200" / "12.5" -> centavos
function paraCentavos(txt) {
  let s = String(txt ?? '').trim().replace(/[R$\s]/g, '');
  if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) throw new Error('Valor inválido: ' + txt);
  return Math.round(n * 100);
}
function emReais(c) {
  return (Number(c || 0) / 100).toFixed(2).replace('.', ',');
}
function dataHora(iso) {
  return iso ? new Date(iso).toLocaleString('pt-BR') : '';
}
function hora(iso) {
  return iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
}
function aviso(msg, tipo = 'ok') {
  const el = $('#aviso');
  el.textContent = msg;
  el.className = 'aviso ' + tipo;
  clearTimeout(aviso.t);
  aviso.t = setTimeout(() => el.classList.add('escondido'), 4000);
}
async function api(nome, args) {
  const r = await window.caixa.api(nome, args);
  if (!r.ok) throw new Error(r.erro);
  return r.data;
}
async function tenta(fn) {
  try {
    return await fn();
  } catch (e) {
    aviso(e.message, 'erro');
    return undefined;
  }
}
function abrirModal(html) {
  $('#modal-conteudo').innerHTML = html;
  $('#modal').classList.remove('escondido');
  const primeiro = $('#modal-conteudo input:not([type=checkbox]), #modal-conteudo select');
  if (primeiro) primeiro.focus();
  return $('#modal-conteudo');
}
function fecharModal() {
  $('#modal').classList.add('escondido');
  $('#modal-conteudo').innerHTML = '';
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#modal').classList.contains('escondido')) fecharModal();
});
function form(el) {
  const d = {};
  for (const i of $$('[name]', el)) {
    if (i.type === 'radio') { if (i.checked) d[i.name] = i.value; continue; }
    d[i.name] = i.type === 'checkbox' ? i.checked : i.value;
  }
  return d;
}
function logoHtml() {
  const c = estado.config;
  return `<div class="marca">${c.empresa_logo ? `<img src="${esc(c.empresa_logo)}" alt="">` : ''}<strong>${esc(c.empresa_nome || 'Caixa')}</strong></div>`;
}
function cartao(rotulo, valor, extra = '') {
  return `<div class="cartao"><div class="rotulo">${rotulo}</div><div class="num">${valor}</div>${extra}</div>`;
}
// Confirmação em dois cliques sem abrir caixa de diálogo do sistema.
function confirmaNaTela(btn, texto) {
  if (btn.dataset.confirmar === '1') return true;
  btn.dataset.confirmar = '1';
  const orig = btn.textContent;
  btn.textContent = texto;
  setTimeout(() => { btn.dataset.confirmar = ''; btn.textContent = orig; }, 3000);
  return false;
}
function etiquetaStatus(s) {
  if (!s) return '';
  return `<span class="etiqueta ${s === 'correto' ? 'ok' : s === 'falta' ? 'erro' : 'alerta'}">${STATUS_DIF[s]}</span>`;
}
function etiquetaCaixa(s) {
  return { aberto: '<span class="etiqueta ok">aberto</span>', fechado: '<span class="etiqueta alerta">aguardando conferência</span>', conferido: '<span class="etiqueta">conferido</span>' }[s] || s;
}


// ---------- tempo do quarto / saída: contagem, apito e alertas em qualquer tela ----------
const tempos = { dados: null, buscaEm: 0, notificados: new Set(), ultimoApito: 0, audio: null, timer: null };

function opcoesTempo() {
  return String(estado.config.tempo_opcoes || '30,60').split(',').map(Number).filter((n) => n > 0);
}
function nomeTempo(min) {
  if (min % 60 === 0) return min === 60 ? '1 hora' : `${min / 60} horas`;
  return min > 60 ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}` : `${min} min`;
}
function relogio(seg) {
  const neg = seg < 0;
  const s = Math.abs(Math.round(seg));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return `${neg ? '-' : ''}${h ? h + ':' + String(m).padStart(2, '0') : m}:${ss}`;
}
// Apito alto gerado no próprio programa (não precisa de internet nem de arquivo de som).
function apitar() {
  try {
    if (!tempos.audio) tempos.audio = new (window.AudioContext || window.webkitAudioContext)();
    const ctx = tempos.audio;
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime + 0.05;
    for (let i = 0; i < 4; i++) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      o.frequency.setValueAtTime(i % 2 ? 2400 : 3000, t0 + i * 0.35);
      g.gain.setValueAtTime(0.0001, t0 + i * 0.35);
      g.gain.exponentialRampToValueAtTime(0.9, t0 + i * 0.35 + 0.02);
      g.gain.setValueAtTime(0.9, t0 + i * 0.35 + 0.25);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.35 + 0.3);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + i * 0.35);
      o.stop(t0 + i * 0.35 + 0.32);
    }
  } catch {}
}
function ondeEsta(t) {
  const nome = t.menina_nome || 'Cliente sem menina';
  return t.quarto_tipo === 'saida' ? `${esc(nome)} está na rua (saída)` : `${esc(nome)} está no quarto${t.quarto_ident ? ' ' + esc(t.quarto_ident) : ''}`;
}
function situacaoTempo(t, avisoMin) {
  const restante = (new Date(t.fim_previsto).getTime() - Date.now()) / 1000;
  let etapa = null;
  if (restante <= 0 && t.aviso_confirmado !== 'fim') etapa = 'fim';
  else if (restante > 0 && restante <= avisoMin * 60 && !t.aviso_confirmado) etapa = 'antes';
  return { restante, etapa };
}
async function buscarTempos() {
  if (!estado.usuario) return;
  try {
    tempos.dados = await api('emAndamento');
    tempos.buscaEm = Date.now();
  } catch {}
  desenharTempos();
}
function desenharTempos() {
  const caixaLat = $('#tempos-lateral');
  const alertas = $('#alertas-tempo');
  if (!estado.usuario || !tempos.dados) {
    if (alertas) { alertas.innerHTML = ''; alertas.dataset.html = ''; }
    return;
  }
  const { lista, aviso_min: avisoMin } = tempos.dados;
  const itens = lista.map((t) => ({ t, ...situacaoTempo(t, avisoMin) }));
  if (caixaLat) {
    // Só refaz a lista quando muda (para não perder cliques); o relógio é atualizado à parte.
    const html = itens.length
      ? `<div class="rotulo" style="margin:10px 4px 4px">Em andamento</div>${itens.map(({ t, restante }) => `
        <button class="tempo-item ${restante <= 0 ? 'acabou' : restante <= avisoMin * 60 ? 'quase' : ''}" data-tempo="${t.id}" title="Clique para prorrogar ou encerrar">
          <span>${t.quarto_tipo === 'saida' ? 'Rua' : 'Q' + esc(t.quarto_ident || '')} · ${esc(t.menina_nome || '—')}</span>
          <b data-rel="${t.id}"></b></button>`).join('')}`
      : '';
    if (caixaLat.dataset.html !== html) {
      caixaLat.dataset.html = html;
      caixaLat.innerHTML = html;
      $$('[data-tempo]', caixaLat).forEach((b) => (b.onclick = () => modalTempo(Number(b.dataset.tempo))));
    }
    for (const { t, restante } of itens) {
      const b = $(`[data-rel="${t.id}"]`, caixaLat);
      if (b) b.textContent = restante <= 0 ? 'acabou' : relogio(restante);
    }
  }
  const ativos = itens.filter((x) => x.etapa);
  if (alertas) {
    const html = ativos.map(({ t, etapa, restante }) => `
      <div class="alerta-tempo ${etapa}">
        <div class="txt">${etapa === 'fim'
          ? `${t.quarto_tipo === 'saida' ? '🔔 Já deu o tempo! ' : '🔔 O tempo acabou! '}${ondeEsta(t)}. <b>Avise ela agora.</b>`
          : `⏰ ${ondeEsta(t)}: <b>faltam ${Math.max(1, Math.ceil(restante / 60))} minuto(s)</b>. Avise ela.`}</div>
        <div class="acoes">
          <button class="btn primario" data-avisada="${t.id}" data-etapa="${etapa}">Avisada</button>
          <button class="btn" data-mais="${t.id}">+ Mais tempo</button>
          <button class="btn" data-encerra="${t.id}">${t.quarto_tipo === 'saida' ? 'Voltou' : 'Saiu do quarto'}</button>
        </div>
      </div>`).join('');
    if (alertas.dataset.html !== html) {
      alertas.dataset.html = html;
      alertas.innerHTML = html;
      $$('[data-avisada]', alertas).forEach((b) => (b.onclick = () => acaoTempo('confirmarAvisoTempo', { item_id: Number(b.dataset.avisada), etapa: b.dataset.etapa })));
      $$('[data-mais]', alertas).forEach((b) => (b.onclick = () => modalMaisTempo(Number(b.dataset.mais))));
      $$('[data-encerra]', alertas).forEach((b) => (b.onclick = () => acaoTempo('encerrarTempo', { item_id: Number(b.dataset.encerra) })));
    }
  }
  // Apito: na hora que o alerta aparece e de novo a cada 20 segundos enquanto ninguém confirmar.
  let novo = false;
  for (const { t, etapa, restante } of ativos) {
    const faltam = Math.max(1, Math.ceil(restante / 60));
    const chave = `${t.id}:${etapa}:${t.fim_previsto}`;
    if (!tempos.notificados.has(chave)) {
      tempos.notificados.add(chave);
      novo = true;
      const nome = t.menina_nome || 'Cliente';
      const onde = t.quarto_tipo === 'saida' ? 'na rua' : `no quarto ${t.quarto_ident || ''}`.trim();
      window.caixa.alertaTempo({
        titulo: etapa === 'fim' ? 'O tempo acabou' : `Faltam ${faltam} minuto(s)`,
        texto: etapa === 'fim' ? `${nome} está ${onde}. O tempo dela acabou. Avise ela.` : `${nome} está ${onde}. Faltam ${faltam} minuto(s). Avise ela.`,
      });
    }
  }
  if (ativos.length && (novo || Date.now() - tempos.ultimoApito > 20000)) {
    tempos.ultimoApito = Date.now();
    apitar();
  }
}
async function acaoTempo(nome, args) {
  await tenta(async () => {
    tempos.dados = await api(nome, args);
    desenharTempos();
  });
}
function modalTempo(itemId) {
  const t = tempos.dados && tempos.dados.lista.find((x) => x.id === itemId);
  if (!t) return;
  const restante = (new Date(t.fim_previsto).getTime() - Date.now()) / 1000;
  const el = abrirModal(`<h2>${ondeEsta(t)}</h2>
    <p>Entrou às ${dataHora(t.criado_em)} · tempo ${nomeTempo(t.tempo_min)} · comanda ${esc(t.comanda_numero)}</p>
    <p class="num">${restante <= 0 ? 'Tempo acabou há ' + relogio(-restante) : 'Faltam ' + relogio(restante)}</p>
    <div class="linha"><button class="btn" id="mais">+ Mais tempo</button>
      <button class="btn primario" id="enc">${t.quarto_tipo === 'saida' ? 'Voltou da rua' : 'Saiu do quarto'}</button>
      <button class="btn" id="cancela">Fechar</button></div>`);
  $('#cancela', el).onclick = fecharModal;
  $('#mais', el).onclick = () => modalMaisTempo(t.id);
  $('#enc', el).onclick = async () => { await acaoTempo('encerrarTempo', { item_id: t.id }); fecharModal(); };
}
// Mais tempo: escolhe o tempo e já lança o valor do quarto/saída e do PG a mais (ou só o tempo, sem cobrar).
function modalMaisTempo(itemId) {
  const t = tempos.dados && tempos.dados.lista.find((x) => x.id === itemId);
  if (!t) return;
  const saida = t.quarto_tipo === 'saida';
  const el = abrirModal(`<h2>Mais tempo · ${ondeEsta(t)}</h2>
    <form id="f-mais" class="grade">
      <div class="grade g2">
        <label>Tempo a mais<select name="tempo_sel">${opcoesTempo().map((m) => `<option value="${m}">${nomeTempo(m)}</option>`).join('')}<option value="outro">Outro (minutos)…</option></select></label>
        <label id="mais-outro" class="escondido">Minutos<input name="tempo_outro" type="number" min="1" max="1440" placeholder="Ex.: 15"></label>
        <label>Valor ${saida ? 'da saída' : 'do quarto'}<input name="valor_quarto" placeholder="0,00"></label>
        ${t.menina_nome ? '<label>Valor do PG<input name="valor_pg" placeholder="0,00"></label>' : ''}
      </div>
      <p class="rotulo">Os valores entram na comanda ${esc(t.comanda_numero)}, cada um na sua conta (QUARTO/SAÍDA e PG), e são recebidos quando a comanda for fechada. Se ela já foi fechada, o sistema abre a comanda ${esc(t.comanda_numero)}-T para o tempo a mais.</p>
      <div class="linha">
        <button class="btn primario">Lançar mais tempo</button>
        <button type="button" class="btn" id="so-tempo">Só o tempo, sem cobrar</button>
        <button type="button" class="btn" id="cancela">Cancelar</button>
      </div>
    </form>`);
  const f = $('#f-mais', el);
  $('[name=tempo_sel]', f).onchange = (e) => $('#mais-outro', el).classList.toggle('escondido', e.target.value !== 'outro');
  $('#cancela', el).onclick = fecharModal;
  const minutos = () => { const d = form(f); return d.tempo_sel === 'outro' ? Number(d.tempo_outro) || 0 : Number(d.tempo_sel); };
  const enviar = (cobrar) => tenta(async () => {
    const d = form(f);
    const vQ = cobrar && d.valor_quarto && d.valor_quarto.trim() ? paraCentavos(d.valor_quarto) : 0;
    const vP = cobrar && d.valor_pg && d.valor_pg.trim() ? paraCentavos(d.valor_pg) : 0;
    if (cobrar && !vQ && !vP) throw new Error('Digite o valor ou use "Só o tempo, sem cobrar".');
    const r = await api('prorrogarTempo', { item_id: t.id, minutos: minutos(), valor_quarto: vQ, valor_pg: vP });
    tempos.dados = r;
    fecharModal();
    desenharTempos();
    const cl = r.comandaLancada;
    aviso(cl ? `Mais ${nomeTempo(minutos())} lançado na comanda ${cl.numero}${cl.nova ? ' (nova)' : ''}.` : `Mais ${nomeTempo(minutos())}, sem cobrança.`);
    if (cl && estado.tela === 'comandas') { estado.comandaId = cl.id; telaComanda(cl.id); }
  });
  f.onsubmit = (e) => { e.preventDefault(); enviar(true); };
  $('#so-tempo', el).onclick = () => enviar(false);
}
function iniciarTempos() {
  if (tempos.timer) return;
  tempos.timer = setInterval(() => {
    if (!estado.usuario) return;
    if (Date.now() - tempos.buscaEm > 15000) buscarTempos();
    else desenharTempos();
  }, 1000);
}

// ---------- login ----------
async function telaLogin() {
  estado.config = await api('marca');
  $('#app').innerHTML = `
    <div class="login"><form class="cartao" id="f-login">
      ${logoHtml()}
      <label>Usuário<input name="login" autocomplete="username" required></label>
      <label>Senha<input name="senha" type="password" autocomplete="current-password" required></label>
      <button class="btn primario grande">Entrar</button>
      <span class="rotulo">Primeiro acesso: usuário <b>admin</b>, senha <b>admin</b>.</span>
    </form></div>`;
  $('[name=login]').focus();
  $('#f-login').onsubmit = (e) => {
    e.preventDefault();
    tenta(async () => {
      const u = await api('login', form(e.target));
      estado.usuario = u;
      estado.config = await api('configuracao');
      estado.tela = 'comandas';
      render();
      if (u.senhaPadrao) aviso('Troque a senha padrão em "Minha senha".', 'erro');
    });
  };
}

// ---------- layout ----------
const MENU = [
  ['comandas', 'Comandas'],
  ['caixa', 'Caixa'],
  ['estoque', 'Estoque do bar'],
  ['conferencia', 'Conferência', true],
  ['relatorios', 'Relatórios'],
  ['meninas', 'Meninas'],
  ['gerente', 'Comissão do gerente'],
  ['produtos', 'Produtos'],
  ['auditoria', 'Auditoria', true],
  ['config', 'Configurações', true],
  ['usuarios', 'Usuários', true],
  ['senha', 'Minha senha'],
];

function render() {
  const admin = ehDona();
  $('#app').innerHTML = `
    <div class="layout">
      <aside class="lateral">
        ${logoHtml()}
        ${MENU.filter(([, , soDona]) => admin || !soDona)
          .map(([id, nome]) => `<button class="nav ${estado.tela === id ? 'ativo' : ''}" data-tela="${id}">${nome}</button>`)
          .join('')}
        <div id="tempos-lateral"></div>
        <div class="rodape-lateral">
          ${estado.licenca && estado.licenca.dias_restantes !== null && estado.licenca.dias_restantes <= 7 ? `<span class="etiqueta alerta">Licença vence em ${estado.licenca.dias_restantes} dia(s)</span>` : ''}
          <span>${esc(estado.usuario.nome)} (${estado.usuario.suporte ? 'manutenção' : admin ? 'dona' : 'gerente'})</span>
          <button class="btn peq" id="sair">Sair</button>
        </div>
      </aside>
      <main class="conteudo" id="tela"></main>
      <div id="barra-atualizacao" class="barra-atualizacao escondido"></div>
      <div id="alertas-tempo" class="alertas-tempo"></div>
    </div>`;
  $$('.nav').forEach((b) => (b.onclick = () => ir(b.dataset.tela)));
  $('#sair').onclick = async () => {
    await api('logout');
    estado.usuario = null;
    telaLogin();
  };
  TELAS[estado.tela]();
  iniciarTempos();
  buscarTempos();
  barraAtualizacao();
}

function ir(tela) {
  estado.tela = tela;
  estado.comandaId = null;
  estado.caixaId = null;
  estado.meninaId = null;
  estado.meninaCaixa = null;
  estado.historicoId = null;
  render();
}

// ---------- caixa ----------
async function telaCaixa() {
  const el = $('#tela');
  const cx = await api('caixaAtual');
  if (!cx) {
    el.innerHTML = `
      <h1>Caixa fechado</h1>
      <form class="cartao linha" id="f-abrir" style="max-width:480px">
        <label style="flex:1">Troco inicial em dinheiro<input name="valor" placeholder="0,00"></label>
        <button class="btn primario">Abrir caixa</button>
      </form>`;
    $('#f-abrir').onsubmit = (e) => {
      e.preventDefault();
      tenta(async () => {
        await api('abrirCaixa', { valor_inicial: paraCentavos(form(e.target).valor) });
        aviso('Caixa aberto.');
        telaCaixa();
      });
    };
    return;
  }
  const t = cx.totais;
  el.innerHTML = `
    <div class="linha entre"><h1>Caixa aberto</h1>
      <span class="rotulo">Aberto por ${esc(cx.usuario_nome)} em ${dataHora(cx.aberto_em)}</span></div>
    <h3>Faturamento da casa</h3>
    <div class="grade g4">
      ${cartao('BAR', brl(t.bar))}
      ${cartao('QUARTO/SAÍDA', brl(t.quarto), cx.quartoSaida ? `<div class="rotulo">${cx.quartoSaida.quarto.qtd} quarto(s) ${brl(cx.quartoSaida.quarto.total)} · ${cx.quartoSaida.saida.qtd} saída(s) ${brl(cx.quartoSaida.saida.total)}</div>` : '')}
      ${cartao('TOTAL DA CASA', brl(t.casa))}
      ${cartao('PG (das meninas)', brl(t.pg), `<div class="rotulo">Fora do faturamento · recebido no balcão: ${brl(t.total)}</div>`)}
    </div>
    ${t.taxa || t.taxa_cliente || t.acrescimo || t.acrescimo_cliente || cx.totalRecebidoMeninas ? `<div class="grade g4" style="margin-top:10px">
      ${t.taxa ? cartao('Taxa de serviço', brl(t.taxa), '<div class="rotulo">Já somada no TOTAL DA CASA</div>') : ''}
      ${t.taxa_cliente ? cartao('Taxa de serviço (só do cliente)', brl(t.taxa_cliente), '<div class="rotulo">Fora do faturamento e do relatório · o dinheiro está no caixa</div>') : ''}
      ${t.acrescimo ? cartao('Acréscimo Pix/cartão', brl(t.acrescimo), '<div class="rotulo">Já somado no TOTAL DA CASA</div>') : ''}
      ${t.acrescimo_cliente ? cartao('Acréscimo Pix/cartão (só do cliente)', brl(t.acrescimo_cliente), '<div class="rotulo">Fora do faturamento e do relatório · o dinheiro está no caixa</div>') : ''}
      ${cx.totalRecebidoMeninas ? cartao('Recebido de meninas', brl(cx.totalRecebidoMeninas), '<div class="rotulo">Dívidas pagas à casa · não é venda do bar</div>') : ''}
    </div>` : ''}
    <h3 style="margin-top:16px">Cartão e meninas</h3>
    <div class="grade g3">
      ${cartao('Cartão (débito + crédito)', brl(t.cartao), `<div class="rotulo">Débito ${brl(t.debito)} · Crédito ${brl(t.credito)}${pixAtivo() || t.pix ? ' · Pix ' + brl(t.pix) : ''}</div>`)}
      ${cartao('A pagar às meninas (noite)', brl(cx.meninas.total), `<div class="rotulo">PG ${brl(cx.meninas.pg)} · Comissões ${brl(cx.meninas.comissao)} · Pago ${brl(cx.meninas.pago)}</div>`)}
      ${cartao('Comandas', `${cx.comandas.fechadas} fechadas`, `<div class="rotulo">${cx.comandas.abertas} abertas, ${cx.comandas.canceladas} canceladas</div>`)}
    </div>
    ${ehDona() ? `<h3 style="margin-top:16px">Somente a dona vê</h3>
    <div class="grade g3">
      ${cartao('Dinheiro recebido', brl(t.dinheiro))}
      ${cartao('Dinheiro esperado na gaveta', brl(cx.dona.esperado), `<div class="rotulo">Troco ${brl(cx.valor_inicial)} + dinheiro + suprimentos − retiradas</div>`)}
      ${cartao('Retiradas + pagos em dinheiro', brl(cx.totalRetiradas + cx.totalRepassesDinheiro), `<div class="rotulo">Retiradas ${brl(cx.totalRetiradas)} · Meninas ${brl(cx.totalRepassesDinheiro)}</div>`)}
    </div>` : ''}
    <div class="linha" style="margin:16px 0">
      <button class="btn" data-mov="retirada">− Retirada / despesa</button>
      <button class="btn" data-mov="suprimento">+ Suprimento</button>
      <button class="btn" id="pagar-menina">Pagar menina</button>
      <span style="flex:1"></span>
      <button class="btn" id="ir-estoque">Contar estoque</button>
      <button class="btn primario" id="fechar-caixa">Fechar caixa</button>
    </div>
    <div class="cartao"><h2>Retiradas, suprimentos e pagamentos</h2>${tabelaMovimentos(cx.movimentos, false)}</div>`;
  $$('[data-mov]').forEach((b) => (b.onclick = () => modalMovimento(b.dataset.mov)));
  $('#pagar-menina').onclick = () => modalPagarMenina(telaCaixa);
  $('#ir-estoque').onclick = () => ir('estoque');
  $('#fechar-caixa').onclick = () => modalFecharCaixa(cx);
}

function tabelaMovimentos(movs, comCorrecao) {
  if (!movs.length) return '<p class="rotulo">Nenhum lançamento.</p>';
  return `<table><tr><th>Hora</th><th>Tipo</th><th>Categoria</th><th>Motivo</th><th>Responsável</th><th class="d">Valor</th>${comCorrecao ? '<th></th>' : ''}</tr>${movs
    .map((m) => `<tr class="${m.cancelado ? 'cancelado' : ''}"><td>${hora(m.criado_em)}</td><td>${TIPO_MOV[m.tipo] || m.tipo}${m.tipo === 'repasse' && m.forma !== 'dinheiro' ? ' (fora da gaveta)' : ''}${m.tipo === 'recebimento_menina' && m.forma !== 'dinheiro' ? ` (${FORMAS[m.forma] || m.forma})` : ''}</td>
      <td>${esc(m.tipo === 'repasse' || m.tipo === 'recebimento_menina' ? m.menina_nome : m.categoria || '')}</td>
      <td>${esc(m.descricao)}</td><td>${esc(m.usuario_nome)}</td><td class="d">${m.tipo === 'suprimento' || m.tipo === 'recebimento_menina' ? '+' : '−'}${brl(m.valor)}</td>
      ${comCorrecao && m.tipo !== 'recebimento_menina' ? `<td class="d"><button class="btn peq" data-corr-mov="${m.id}">Corrigir</button></td>` : comCorrecao ? '<td></td>' : ''}</tr>`)
    .join('')}</table>`;
}

async function modalMovimento(tipo) {
  const cats = tipo === 'retirada' ? await api('categoriasRetirada') : [];
  const el = abrirModal(`
    <h2>${tipo === 'retirada' ? 'Retirada de dinheiro / despesa' : 'Suprimento (colocar dinheiro na gaveta)'}</h2>
    <form id="f-mov" class="grade">
      ${tipo === 'retirada' ? `<label>Categoria da despesa<select name="categoria" required><option value="">Escolha…</option>${cats.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>` : ''}
      <label>Valor<input name="valor" placeholder="0,00" required></label>
      <label>Motivo (obrigatório)<input name="descricao" required placeholder="${tipo === 'retirada' ? 'Ex.: pagamento do DJ' : 'Ex.: troco extra'}"></label>
      <div class="linha"><button class="btn primario">Registrar</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
    </form>`);
  $('#cancela', el).onclick = fecharModal;
  $('#f-mov', el).onsubmit = (e) => {
    e.preventDefault();
    tenta(async () => {
      const d = form(e.target);
      await api('movimento', { tipo, valor: paraCentavos(d.valor), descricao: d.descricao, categoria: d.categoria });
      fecharModal();
      aviso('Registrado.');
      telaCaixa();
    });
  };
}

async function modalPagarMenina(depois, meninaId) {
  const lista = (await api('resumoMeninas')).filter((m) => m.geral.saldo > 0);
  if (!lista.length) return aviso('Nenhuma menina tem saldo a receber.', 'erro');
  const el = abrirModal(`
    <h2>Pagar menina</h2>
    <form id="f-pag" class="grade">
      <label>Menina<select name="menina_id" required><option value="">Escolha…</option>${lista
        .map((m) => `<option value="${m.id}" data-saldo="${m.geral.saldo}" ${m.id === meninaId || lista.length === 1 ? 'selected' : ''}>${esc(m.nome)} (saldo ${brl(m.geral.saldo)})</option>`).join('')}</select></label>
      <label>Valor<input name="valor" placeholder="0,00" required></label>
      <label>Como foi pago<select name="forma"><option value="dinheiro">Dinheiro da gaveta</option><option value="outro">Outro meio (não sai da gaveta)</option></select></label>
      <label>Observação<input name="obs"></label>
      <div class="linha"><button class="btn primario">Registrar pagamento</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
    </form>`);
  const sel = $('[name=menina_id]', el);
  const preenche = () => { const o = sel.selectedOptions[0]; if (o && o.dataset.saldo) $('[name=valor]', el).value = emReais(o.dataset.saldo); };
  sel.onchange = preenche;
  preenche();
  $('#cancela', el).onclick = fecharModal;
  $('#f-pag', el).onsubmit = (e) => {
    e.preventDefault();
    tenta(async () => {
      const d = form(e.target);
      await api('pagarMenina', { menina_id: Number(d.menina_id), valor: paraCentavos(d.valor), forma: d.forma, obs: d.obs });
      fecharModal();
      aviso('Pagamento registrado.');
      if (depois) depois();
    });
  };
}

// Fechamento cego: nenhuma informação de esperado ou diferença aparece aqui.
async function modalFecharCaixa(cx) {
  if (cx.comandas.abertas) return aviso(`Ainda há ${cx.comandas.abertas} comanda(s) aberta(s).`, 'erro');
  // Contagem das bebidas é obrigatória para fechar.
  const estoque = await api('estoqueCaixa', {});
  const semContar = estoque.filter((l) => l.contado == null);
  const divergentes = estoque.filter((l) => l.diferenca != null && l.diferenca !== 0);
  if (semContar.length) {
    const m = abrirModal(`<h2>Conte as bebidas primeiro</h2>
      <p>Para fechar o caixa é preciso contar todas as bebidas do bar. Falta contar:</p>
      <ul>${semContar.map((l) => `<li>${esc(l.nome)}</li>`).join('')}</ul>
      <div class="linha"><button class="btn primario" id="ir-cont">Ir contar bebidas</button><button type="button" class="btn" id="cancela">Cancelar</button></div>`);
    $('#cancela', m).onclick = fecharModal;
    $('#ir-cont', m).onclick = () => { fecharModal(); ir('estoque'); };
    return;
  }
  const t = cx.totais;
  const el = abrirModal(`
    <h2>Fechar caixa</h2>
    <table>
      <tr><td>BAR</td><td class="d">${brl(t.bar)}</td></tr>
      <tr><td>QUARTO/SAÍDA</td><td class="d">${brl(t.quarto)}</td></tr>
      ${t.taxa ? `<tr><td>Taxa de serviço</td><td class="d">${brl(t.taxa)}</td></tr>` : ''}
      ${t.acrescimo ? `<tr><td>Acréscimo Pix/cartão</td><td class="d">${brl(t.acrescimo)}</td></tr>` : ''}
      <tr><td><b>TOTAL DA CASA</b></td><td class="d"><b>${brl(t.casa)}</b></td></tr>
      <tr><td>PG (das meninas)</td><td class="d">${brl(t.pg)}</td></tr>
      ${t.taxa_cliente ? `<tr><td>Taxa de serviço (só do cliente)</td><td class="d">${brl(t.taxa_cliente)}</td></tr>` : ''}
      ${t.acrescimo_cliente ? `<tr><td>Acréscimo Pix/cartão (só do cliente)</td><td class="d">${brl(t.acrescimo_cliente)}</td></tr>` : ''}
      ${cx.totalRecebidoMeninas ? `<tr><td>Recebido de meninas (dívidas)</td><td class="d">${brl(cx.totalRecebidoMeninas)}</td></tr>` : ''}
      <tr><td>Total recebido no balcão</td><td class="d">${brl(t.total)}</td></tr>
      <tr><td>Cartão</td><td class="d">${brl(t.cartao)}</td></tr>
      ${pixAtivo() || t.pix ? `<tr><td>Pix</td><td class="d">${brl(t.pix)}</td></tr>` : ''}
      <tr><td>Retiradas registradas</td><td class="d">${brl(cx.totalRetiradas)}</td></tr>
      <tr><td>Pago às meninas</td><td class="d">${brl(cx.totalRepasses)}</td></tr>
    </table>
    ${divergentes.length ? `<div class="cartao" style="border-color:var(--alerta)">
      <b>Atenção: a contagem das bebidas não bateu com o estoque.</b>
      <table style="margin-top:6px"><tr><th>Bebida</th><th class="d">Diferença</th></tr>
      ${divergentes.map((l) => `<tr><td>${esc(l.nome)}</td><td class="d ${l.diferenca < 0 ? 'negativo' : 'positivo'}">${l.diferenca > 0 ? 'sobrou +' + l.diferenca : 'faltou ' + l.diferenca}</td></tr>`).join('')}</table>
      <label class="check" style="margin-top:8px"><input type="checkbox" id="conf-est"> Confere a contagem e confirmo a diferença acima</label>
    </div>` : ''}
    <p>Conte todo o dinheiro da gaveta e informe o valor encontrado.</p>
    <form id="f-fechar" class="grade">
      <label>Dinheiro contado<input name="contado" placeholder="0,00" required></label>
      <div class="grade g2">
        <label>Valor colocado no envelope<input name="envelope" placeholder="igual ao contado"></label>
        <label>Identificação do envelope<input name="envelope_id" required placeholder="Ex.: 23/11 - nº 15"></label>
      </div>
      <label>Observação<textarea name="obs" rows="2"></textarea></label>
      <label class="check"><input type="checkbox" id="imp" checked> Imprimir relatório do fechamento</label>
      <div class="linha"><button class="btn primario">Finalizar fechamento</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
    </form>`);
  $('#cancela', el).onclick = fecharModal;
  $('#f-fechar', el).onsubmit = (e) => {
    e.preventDefault();
    const conf = $('#conf-est', el);
    if (divergentes.length && !(conf && conf.checked)) return aviso('Confirme a diferença das bebidas (ou corrija a contagem) para fechar.', 'erro');
    tenta(async () => {
      const d = form(e.target);
      const r = await api('fecharCaixa', {
        valor_contado: paraCentavos(d.contado),
        valor_envelope: d.envelope.trim() ? paraCentavos(d.envelope) : null,
        envelope_id: d.envelope_id,
        obs: d.obs,
        confirmar_estoque: divergentes.length ? true : undefined,
      });
      const imprimir = $('#imp', el).checked;
      fecharModal();
      aviso('Caixa fechado. Entregue o envelope para a dona e imprima as filipetas em Meninas.');
      if (imprimir) await imprimirFechamento(r);
      ir('meninas');
    });
  };
}

// ---------- comandas ----------
async function telaComandas() {
  if (estado.comandaId) return telaComanda(estado.comandaId);
  const el = $('#tela');
  const cx = await api('caixaAtual');
  if (!cx) {
    el.innerHTML = `<h1>Comandas</h1><div class="cartao"><p>O caixa está fechado.</p><button class="btn primario" id="ir-caixa">Abrir caixa</button></div>`;
    $('#ir-caixa').onclick = () => ir('caixa');
    return;
  }
  const lista = await api('listarComandas', { status: 'aberta' });
  const leitor = estado.modoComanda === 'leitor';
  el.innerHTML = `
    <div class="linha entre"><h1>Comandas abertas</h1>
      <button class="btn" id="etiquetas">Imprimir códigos de barras</button></div>
    <div class="cartao entrada-comanda">
      <div class="abas">
        <button type="button" class="aba ${leitor ? '' : 'ativo'}" data-modo="digitar">⌨ Digitar o número</button>
        <button type="button" class="aba ${leitor ? 'ativo' : ''}" data-modo="leitor">▌▍▌ Ler código de barras</button>
      </div>
      <form id="f-nova" class="linha">
        ${leitor
          ? `<input name="codigo" placeholder="Passe o código de barras da comanda no leitor…" autocomplete="off" required style="flex:1;font-size:18px">`
          : `<input name="numero" placeholder="Nº da comanda" autocomplete="off" required style="width:160px">
             <input name="cliente" placeholder="Cliente / mesa (opcional)">`}
        <button class="btn primario">Abrir comanda</button>
      </form>
      <p class="rotulo" style="margin:8px 0 0">${leitor
        ? 'O campo fica pronto para o leitor. Se a comanda já estiver aberta, o sistema entra nela; se não, abre uma nova.'
        : 'Digite o número e aperte Enter. Se a comanda já estiver aberta, o sistema entra nela.'}</p>
    </div>
    <div class="comandas">${
      lista.length
        ? lista.map((c) => `<button class="comanda-card" data-id="${c.id}"><div class="n">${esc(c.numero)}</div><div class="rotulo">${esc(c.cliente || '')}</div><div>${brl(c.subtotal)}</div>${c.pago_antes ? `<div class="rotulo">programa pago: ${brl(c.pago_antes)}</div>` : ''}</button>`).join('')
        : '<p class="rotulo">Nenhuma comanda aberta.</p>'
    }</div>`;
  const campo = $(leitor ? '[name=codigo]' : '[name=numero]');
  campo.focus();
  if (leitor) {
    // No modo leitor o campo volta a ficar pronto sozinho (a menos que a pessoa esteja usando outra coisa).
    campo.onblur = () => setTimeout(() => {
      if (document.body.contains(campo) && $('#modal').classList.contains('escondido') && !/^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '')) campo.focus();
    }, 150);
  }
  $$('.aba[data-modo]').forEach((b) => (b.onclick = () => { estado.modoComanda = b.dataset.modo; telaComandas(); }));
  $('#etiquetas').onclick = modalEtiquetasComanda;
  $$('.comanda-card').forEach((b) => (b.onclick = () => { estado.comandaId = Number(b.dataset.id); telaComandas(); }));
  $('#f-nova').onsubmit = (e) => {
    e.preventDefault();
    entrarNaComanda(form(e.target));
  };
}

// Digitou o número ou passou o código de barras: entra na comanda aberta ou abre uma nova.
async function entrarNaComanda(dados) {
  return tenta(async () => {
    const c = await api('entrarComanda', dados);
    aviso(c.existente ? `Comanda ${c.numero} (já estava aberta).` : `Comanda ${c.numero} aberta.`);
    if (estado.tela !== 'comandas') {
      estado.tela = 'comandas';
      estado.comandaId = c.id;
      render();
    } else {
      estado.comandaId = c.id;
      telaComandas();
    }
  });
}

// Leitor de código de barras USB: funciona como um teclado que digita muito rápido e aperta Enter.
// Fora de um campo de texto, uma leitura assim em qualquer tela abre a comanda.
const leitorBarras = { buf: '', ultimo: 0 };
document.addEventListener('keydown', (e) => {
  if (!estado.usuario || !$('#tela')) return;
  const ativo = document.activeElement;
  if (ativo && (/^(INPUT|SELECT|TEXTAREA)$/.test(ativo.tagName) || ativo.isContentEditable)) { leitorBarras.buf = ''; return; }
  if (!$('#modal').classList.contains('escondido')) return;
  const t = performance.now();
  if (t - leitorBarras.ultimo > 80) leitorBarras.buf = '';
  leitorBarras.ultimo = t;
  if (e.key === 'Enter') {
    const lido = leitorBarras.buf;
    leitorBarras.buf = '';
    if (lido.length >= 1) {
      e.preventDefault();
      entrarNaComanda({ codigo: lido });
    }
    return;
  }
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) leitorBarras.buf += e.key;
});

function modalEtiquetasComanda(de, ate) {
  const el = abrirModal(`<h2>Imprimir códigos de barras das comandas</h2>
    <form id="f" class="grade">
      <p class="rotulo">Imprime um cartão com o número e o código de barras de cada comanda, para colar ou grampear na comanda de papel.</p>
      <div class="grade g2">
        <label>Da comanda nº<input name="de" type="number" min="1" value="${Number(de) || 1}" required></label>
        <label>Até a comanda nº<input name="ate" type="number" min="1" value="${Number(ate) || Number(de) || 50}" required></label>
      </div>
      <div class="linha"><button class="btn primario">Imprimir</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
    </form>`);
  $('#cancela', el).onclick = fecharModal;
  $('#f', el).onsubmit = (e) => {
    e.preventDefault();
    const d = form(e.target);
    const a = Math.floor(Number(d.de));
    const b = Math.floor(Number(d.ate));
    if (!(a >= 1 && b >= a)) return aviso('Confira os números (o "até" precisa ser maior ou igual ao "da").', 'erro');
    if (b - a >= 200) return aviso('Imprima no máximo 200 comandas por vez.', 'erro');
    fecharModal();
    const nums = [];
    for (let n = a; n <= b; n++) nums.push(String(n));
    tenta(() => imprimirCodigosComanda(nums));
  };
}

function tabelaItens(c, aberta) {
  const bloco = (cat) => {
    const itens = c.itens.filter((i) => i.categoria === cat);
    if (!itens.length) return '';
    return `<tr><th colspan="4">${CATS[cat]}</th></tr>${itens
      .map((i) => `<tr class="${i.cancelado ? 'cancelado' : ''}"><td>${esc(i.descricao)}</td><td class="d">${i.qtd}</td><td class="d">${brl(i.total)}</td>
        <td class="d">${aberta && !i.cancelado ? `<button class="btn peq perigo" data-cancela="${i.id}">✕</button>` : ''}</td></tr>`)
      .join('')}`;
  };
  return `<table><tr><th>Item</th><th class="d">Qtd</th><th class="d">Total</th><th></th></tr>${CAT_LISTA.map(bloco).join('')}</table>
    <table style="margin-top:10px">
      <tr><td>BAR</td><td class="d">${brl(c.bar)}</td></tr>
      <tr><td>QUARTO/SAÍDA</td><td class="d">${brl(c.quarto)}</td></tr>
      ${c.pg ? `<tr><td>PG</td><td class="d">${brl(c.pg)}</td></tr>` : ''}
      ${c.taxa ? `<tr><td>Subtotal</td><td class="d">${brl(c.subtotal)}</td></tr><tr><td>${nomeTaxa(c)}</td><td class="d">${brl(c.taxa)}</td></tr>` : ''}
      ${c.acrescimo ? `<tr><td>${nomeAcrescimo(c.acr_forma, c.acr_perc)}</td><td class="d">${brl(c.acrescimo)}</td></tr>` : ''}
      <tr><td><b>TOTAL</b></td><td class="d num">${brl(c.total)}</td></tr>
      ${aberta && textoAcrescimos(c) ? `<tr><td colspan="2" class="rotulo">${textoAcrescimos(c)}</td></tr>` : ''}
    </table>`;
}

// Aviso das porcentagens de cada forma para a comanda ainda aberta (ex.: "No fechamento: Pix +10% · Débito +20%").
function textoAcrescimos(c) {
  if (!c.acr_modo || c.acr_modo === 'desligado') return '';
  const l = (c.acr_percs || []).filter((p) => p.perc > 0).map((p) => `${FORMAS[p.forma]} +${String(p.perc).replace('.', ',')}%`);
  return l.length ? `No pagamento: ${l.join(' · ')}` : '';
}

async function telaComanda(id) {
  const el = $('#tela');
  const [c, produtos, meninas] = await Promise.all([api('comanda', id), api('listarProdutos'), api('listarMeninas')]);
  const aberta = c.status === 'aberta';
  el.innerHTML = `
    <div class="linha entre">
      <div class="linha"><button class="btn" id="voltar">← Voltar</button><h1 style="margin:0">Comanda ${esc(c.numero)} ${c.cliente ? '· ' + esc(c.cliente) : ''}</h1>
        <span class="etiqueta ${c.status === 'fechada' ? 'ok' : c.status === 'cancelada' ? 'erro' : ''}">${c.status}</span></div>
      <div class="linha"><button class="btn" id="imprimir-barras" title="Imprime o número e o código de barras desta comanda">Código de barras</button>
      ${aberta ? '<button class="btn perigo" id="cancelar-comanda">Cancelar comanda</button>' : '<button class="btn" id="imprimir">Imprimir comprovante</button>'}</div>
    </div>
    <div class="grade g2" style="margin-top:14px;align-items:start">
      <div class="grade">
        ${aberta ? `
        <div class="cartao">
          <h2>BAR</h2>
          <div class="linha" style="margin-bottom:8px"><input id="busca" placeholder="Buscar produto (nome ou parte do nome)…" autocomplete="off" style="flex:1"><input id="qtd" type="number" min="1" value="1" style="width:70px" title="Quantidade"></div>
          <div class="linha" style="margin-bottom:8px">
            <label style="flex:1">Comissão para a menina (opcional)<select id="com-menina"><option value="">— sem comissão —</option>${meninas.map((m) => `<option value="${m.id}">${esc(m.nome)}</option>`).join('')}</select></label>
            <label>Comissão por unidade<input id="com-valor" placeholder="do cadastro" style="width:110px"></label>
          </div>
          <div class="rotulo" id="busca-info" style="margin-bottom:4px"></div>
          <div class="lista-produtos" id="lista-produtos"></div>
          <form class="linha" id="f-avulso" style="margin-top:10px">
            <input name="descricao" placeholder="Outro item do bar" style="flex:1" required>
            <input name="valor" placeholder="0,00" style="width:110px" required>
            <button class="btn">Lançar</button>
          </form>
        </div>
        <form class="cartao grade" id="f-pgq">
          <h2>PG + QUARTO/SAÍDA</h2>
          <div class="grade g2">
            <label>Menina<select name="menina_id"><option value="">Escolha…</option>${meninas.map((m) => `<option value="${m.id}">${esc(m.nome)}</option>`).join('')}</select></label>
            <label>Quarto ou saída<select name="tipo"><option value="quarto">QUARTO (quarto da casa)</option><option value="saida">SAÍDA (saiu para a rua)</option></select></label>
            <label>Quarto nº<input name="quarto" placeholder="Ex.: 3"></label>
            <label>Tempo<select name="tempo_sel">${opcoesTempo().map((m) => `<option value="${m}">${nomeTempo(m)}</option>`).join('')}<option value="outro">Outro (minutos)…</option><option value="0">Sem controle de tempo</option></select></label>
            <label id="tempo-outro" class="escondido">Minutos<input name="tempo_outro" type="number" min="1" max="1440" placeholder="Ex.: 45"></label>
            <label>Valor do PG<input name="valor_pg" placeholder="0,00"></label>
            <label><span id="rot-valor-q">Valor do quarto</span><input name="valor_quarto" value="${Number(estado.config.quarto_valor_padrao) ? emReais(estado.config.quarto_valor_padrao) : ''}" placeholder="0,00"></label>
          </div>
          <span class="rotulo">Lança o PG e o quarto (ou a saída) juntos, cada um na sua conta. Para lançar só um dos dois, deixe o valor do outro em branco. O tempo começa a contar ao lançar o quarto/saída e o sistema apita quando estiver acabando.</span>
          <button class="btn primario">Lançar</button>
        </form>` : ''}
      </div>
      <div class="cartao">
        <h2>Itens</h2>
        ${tabelaItens(c, aberta)}
        ${c.recebimentos.length ? `<h3 style="margin-top:12px">Recebido</h3><table>${c.recebimentos
          .map((r) => `<tr><td>${CATS[r.categoria]}</td><td>${FORMAS[r.forma]}</td><td class="d">${brl(r.valor)}</td></tr>`).join('')}</table>` : ''}
        ${(c.pagos_antes || []).length ? `<h3 style="margin-top:12px">Programa pago antes</h3><table>${c.pagos_antes.map((p) => `
          <tr><td>${p.itens.filter((i) => !i.cancelado).map((i) => esc(i.descricao)).join('<br>')}<br><span class="rotulo">${hora(p.fechada_em)} · ${p.recebimentos.map((r) => `${FORMAS[r.forma]} ${brl(r.valor)}`).join(' + ')}</span></td>
            <td class="d">${brl(p.total)}</td><td class="d"><button class="btn peq" data-imp-prog="${p.id}">Imprimir</button></td></tr>`).join('')}
          <tr><td><b>Já pago</b></td><td class="d"><b>${brl(c.pago_antes)}</b></td><td></td></tr></table>
          <p class="rotulo">Já recebido. Não entra de novo no fechamento desta comanda.</p>` : ''}
        ${aberta && estado.config.programa_antes !== '0' && c.pg + c.quarto > 0 ? `<button class="btn grande" id="pagar-programa" style="width:100%;margin-top:14px">Pagar o programa agora (PG + quarto/saída: ${brl(c.pg + c.quarto)})</button>
          <p class="rotulo" style="margin:4px 0 0">Opcional. Recebe agora o programa; a comanda continua aberta só com a bebida para pagar no fim.</p>` : ''}
        ${aberta ? `<button class="btn primario grande" id="pagar" style="width:100%;margin-top:14px">${c.subtotal === 0 && (c.pagos_antes || []).length ? 'Fechar comanda (nada a receber)' : 'Fechar e receber'}</button>` : ''}
      </div>
    </div>`;

  $('#voltar').onclick = () => { estado.comandaId = null; telaComandas(); };
  $('#imprimir-barras').onclick = () => tenta(() => imprimirCodigosComanda([c.numero]));
  $$('[data-imp-prog]').forEach((b) => (b.onclick = () => {
    const p = c.pagos_antes.find((x) => x.id === Number(b.dataset.impProg));
    if (p) tenta(() => imprimirComanda(p));
  }));
  if (!aberta) {
    $('#imprimir').onclick = () => imprimirComanda(c);
    return;
  }
  // Busca de produtos: ignora maiúsculas e acentos, acha qualquer parte do nome (várias palavras em qualquer ordem).
  // Setas ↑/↓ escolhem, Enter lança, Esc limpa.
  const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let selecionado = 0;
  let filtrados = [];
  const destacar = (nome, termos) => {
    if (!termos.length) return esc(nome);
    const base = semAcento(nome);
    const marcas = new Array(nome.length).fill(false);
    for (const t of termos) {
      let i = base.indexOf(t);
      while (i >= 0) { for (let k = i; k < i + t.length; k++) marcas[k] = true; i = base.indexOf(t, i + t.length); }
    }
    let html = '';
    let aberto = false;
    for (let k = 0; k < nome.length; k++) {
      if (marcas[k] && !aberto) { html += '<mark>'; aberto = true; }
      if (!marcas[k] && aberto) { html += '</mark>'; aberto = false; }
      html += esc(nome[k]);
    }
    return html + (aberto ? '</mark>' : '');
  };
  const lancarProduto = (produtoId) => tenta(async () => {
    const menina = $('#com-menina').value;
    const com = $('#com-valor').value.trim();
    await api('adicionarProduto', {
      comanda_id: id, produto_id: produtoId, qtd: Number($('#qtd').value) || 1,
      menina_id: menina ? Number(menina) : null, comissao: menina && com ? paraCentavos(com) : null,
    });
    estado.focoBusca = true;
    telaComanda(id);
  });
  const marcarSelecionado = () => {
    $$('#lista-produtos [data-p]').forEach((b, i) => b.classList.toggle('sel', i === selecionado));
    const b = $$('#lista-produtos [data-p]')[selecionado];
    if (b) b.scrollIntoView({ block: 'nearest' });
  };
  const desenhaProdutos = () => {
    const termos = semAcento($('#busca').value).split(/\s+/).filter(Boolean);
    filtrados = produtos.filter((p) => {
      const alvo = semAcento(`${p.nome} ${p.categoria || ''}`);
      return termos.every((t) => alvo.includes(t));
    });
    // Quem começa com o que foi digitado aparece primeiro
    if (termos.length) filtrados.sort((a, b) => Number(!semAcento(a.nome).startsWith(termos[0])) - Number(!semAcento(b.nome).startsWith(termos[0])) || a.nome.localeCompare(b.nome, 'pt-BR'));
    selecionado = 0;
    $('#busca-info').textContent = !produtos.length ? '' : termos.length
      ? `${filtrados.length} de ${produtos.length} produto(s) encontrados${filtrados.length ? ' · ↑ ↓ para escolher, Enter para lançar' : ''}`
      : `${produtos.length} produto(s) · digite para filtrar`;
    $('#lista-produtos').innerHTML = !produtos.length
      ? '<p class="rotulo">Nenhum produto. A dona cadastra em Produtos.</p>'
      : filtrados.length
        ? filtrados.map((p) => {
          const semEstoque = p.controla_estoque && p.estoque <= 0;
          return `<button class="produto-linha" data-p="${p.id}">
            <span class="nome">${destacar(p.nome, termos)}${p.comissao ? `<small>comissão ${brl(p.comissao)}</small>` : ''}</span>
            <span class="est ${semEstoque ? 'zero' : ''}">${p.controla_estoque ? (semEstoque ? 'sem estoque' : `estoque ${p.estoque}`) : ''}</span>
            <b>${brl(p.preco)}</b></button>`;
        }).join('')
        : `<p class="rotulo">Nenhum produto com "${esc($('#busca').value.trim())}". Confira a escrita ou lance como "Outro item do bar".</p>`;
    $$('#lista-produtos [data-p]').forEach((b, i) => {
      b.onclick = () => lancarProduto(Number(b.dataset.p));
      b.onmousemove = () => { if (selecionado !== i) { selecionado = i; marcarSelecionado(); } };
    });
    marcarSelecionado();
  };
  $('#busca').oninput = desenhaProdutos;
  $('#busca').onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!filtrados.length) return;
      selecionado = (selecionado + (e.key === 'ArrowDown' ? 1 : -1) + filtrados.length) % filtrados.length;
      marcarSelecionado();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtrados[selecionado] && $('#busca').value.trim()) lancarProduto(filtrados[selecionado].id);
    } else if (e.key === 'Escape') {
      $('#busca').value = '';
      desenhaProdutos();
    }
  };
  desenhaProdutos();
  if (estado.focoBusca) { estado.focoBusca = false; $('#busca').focus(); }

  const tipoQ = $('#f-pgq [name=tipo]');
  tipoQ.onchange = () => {
    const saida = tipoQ.value === 'saida';
    const n = $('#f-pgq [name=quarto]');
    n.disabled = saida;
    if (saida) n.value = '';
    n.placeholder = saida ? 'não se aplica' : 'Ex.: 3';
    $('#rot-valor-q').textContent = saida ? 'Valor da saída' : 'Valor do quarto';
  };
  $('#f-pgq [name=tempo_sel]').onchange = (e) => $('#tempo-outro').classList.toggle('escondido', e.target.value !== 'outro');
  $('#f-pgq').onsubmit = (e) => {
    e.preventDefault();
    tenta(async () => {
      const d = form(e.target);
      const vPg = d.valor_pg.trim() ? paraCentavos(d.valor_pg) : 0;
      const vQuarto = d.valor_quarto.trim() ? paraCentavos(d.valor_quarto) : 0;
      await api('lancarPGQuarto', { comanda_id: id, menina_id: d.menina_id ? Number(d.menina_id) : null, quarto: d.quarto, tipo: d.tipo, valor_pg: vPg, valor_quarto: vQuarto,
        tempo_min: d.tempo_sel === 'outro' ? Number(d.tempo_outro) || null : Number(d.tempo_sel) || 0 });
      buscarTempos();
      const nomeQ = d.tipo === 'saida' ? 'saída' : 'quarto';
      aviso(vPg && vQuarto ? `PG e ${nomeQ} lançados.` : vPg ? 'PG lançado.' : d.tipo === 'saida' ? 'Saída lançada.' : 'Quarto lançado.');
      telaComanda(id);
    });
  };
  $('#f-avulso').onsubmit = (e) => {
    e.preventDefault();
    tenta(async () => {
      const d = form(e.target);
      await api('adicionarAvulso', { comanda_id: id, descricao: d.descricao, valor: paraCentavos(d.valor) });
      telaComanda(id);
    });
  };
  $$('[data-cancela]').forEach((b) => (b.onclick = () => {
    if (!confirmaNaTela(b, 'Cancelar?')) return;
    tenta(async () => { await api('cancelarItem', { item_id: Number(b.dataset.cancela) }); telaComanda(id); });
  }));
  $('#cancelar-comanda').onclick = () => {
    const m = abrirModal(`<h2>Cancelar comanda ${esc(c.numero)}</h2>
      <form id="f" class="grade"><label>Motivo (obrigatório)<input name="motivo" required></label>
      <div class="linha"><button class="btn perigo">Cancelar comanda</button><button type="button" class="btn" id="volta">Voltar</button></div></form>`);
    $('#volta', m).onclick = fecharModal;
    $('#f', m).onsubmit = (e) => {
      e.preventDefault();
      tenta(async () => {
        await api('cancelarComanda', { comanda_id: id, motivo: form(e.target).motivo });
        fecharModal();
        aviso('Comanda cancelada.');
        estado.comandaId = null;
        telaComandas();
      });
    };
  };
  $('#pagar').onclick = () => {
    // O programa já foi pago antes e o cliente não bebeu: fecha sem receber nada.
    if (c.subtotal === 0 && (c.pagos_antes || []).length) {
      const b = $('#pagar');
      if (!confirmaNaTela(b, 'Confirmar: fechar sem receber mais nada?')) return;
      return tenta(async () => {
        await api('fecharComanda', { comanda_id: id, recebimentos: [] });
        aviso('Comanda fechada.');
        estado.comandaId = null;
        telaComandas();
      });
    }
    modalPagamento(c);
  };
  const pp = $('#pagar-programa');
  if (pp) pp.onclick = () => tenta(async () => {
    // Com mais de uma menina na comanda, pergunta de quem é o programa que vai ser pago agora.
    const progs = c.itens.filter((i) => !i.cancelado && (i.categoria === 'pg' || (i.categoria === 'quarto' && !i.programa_id)));
    if (progs.length <= 1) return modalPagamento(await api('previaPrograma', { comanda_id: id }), { programa: true });
    const m = abrirModal(`<h2>Pagar o programa agora</h2>
      <p class="rotulo">Marque o que o cliente vai pagar agora. O PG e o quarto lançados juntos vão juntos.</p>
      <form id="f" class="grade">${progs.map((i) => {
        const q = i.categoria === 'pg' ? c.itens.find((x) => !x.cancelado && x.programa_id === i.id) : null;
        return `<label class="check"><input type="checkbox" name="i${i.id}" data-item="${i.id}" checked> ${esc(i.descricao)}${q ? ' + ' + esc(q.descricao) : ''} · ${brl(i.total + (q ? q.total : 0))}</label>`;
      }).join('')}
      <div class="linha"><button class="btn primario">Continuar</button><button type="button" class="btn" id="cancela">Cancelar</button></div></form>`);
    $('#cancela', m).onclick = fecharModal;
    $('#f', m).onsubmit = (e) => {
      e.preventDefault();
      const ids = $$('[data-item]', m).filter((x) => x.checked).map((x) => Number(x.dataset.item));
      if (!ids.length) return aviso('Marque pelo menos um.', 'erro');
      tenta(async () => {
        const prev = await api('previaPrograma', { comanda_id: id, item_ids: ids });
        fecharModal();
        modalPagamento(prev, { programa: true });
      });
    };
  });
}

// Recebimento: BAR e QUARTO são pagos e registrados separadamente.
// A taxa de serviço (quando a dona ligou) vem num bloco próprio; o cliente pode recusar a taxa.
// opcoes.programa: recebe só o programa (PG + quarto/saída) agora; a comanda continua aberta com a bebida.
function modalPagamento(c, opcoes = {}) {
  if (c.acr_modo && c.acr_modo !== 'desligado') return modalPagamentoAcrescimo(c, opcoes);
  const programa = !!opcoes.programa;
  const linhas = [];
  let semTaxa = false;
  const valorCat = (cat) => (cat === 'taxa' ? (semTaxa ? 0 : c.taxa) : c[cat]);
  const cats = () => [...CAT_LISTA, 'taxa'].filter((cat) => valorCat(cat) > 0);
  for (const cat of cats()) linhas.push({ categoria: cat, forma: 'dinheiro', valor: valorCat(cat) });
  if (!linhas.length) return aviso('A comanda está vazia.', 'erro');
  const el = abrirModal(`<h2>${programa ? `Pagar o programa · comanda ${esc(c.numero)}` : `Receber comanda ${esc(c.numero)}`}</h2>
    ${programa ? `<p class="rotulo">${c.itens.map((i) => esc(i.descricao)).join(' · ')}<br>A bebida continua na comanda para pagar no fechamento.</p>` : ''}
    <p class="rotulo">O cartão é passado na maquininha. Aqui só registramos o valor e a forma.</p><div id="pg"></div>`);

  const desenha = () => {
    const blocos = cats().map((cat) => {
      const soma = linhas.filter((l) => l.categoria === cat).reduce((s, l) => s + l.valor, 0);
      const falta = valorCat(cat) - soma;
      return { cat, falta, html: `
        <div class="cartao grade">
          <div class="linha entre"><h2 style="margin:0">${cat === 'taxa' ? nomeTaxa(c).toUpperCase() : CATS[cat]}</h2><span class="num">${brl(valorCat(cat))}</span></div>
          <table>${linhas.map((l, i) => l.categoria !== cat ? '' : `<tr>
            <td><select data-forma="${i}">${Object.entries(formasUI()).map(([k, n]) => `<option value="${k}" ${k === l.forma ? 'selected' : ''}>${n}</option>`).join('')}</select></td>
            <td><input data-valor="${i}" value="${emReais(l.valor)}" style="width:120px"></td>
            <td class="d">${linhas.filter((x) => x.categoria === cat).length > 1 ? `<button class="btn peq perigo" data-rm="${i}">✕</button>` : ''}</td></tr>`).join('')}</table>
          <div class="linha entre"><button class="btn peq" data-add="${cat}">+ Dividir em outra forma</button>
            <span class="${falta === 0 ? 'positivo' : 'negativo'}">${falta === 0 ? 'Confere' : falta > 0 ? 'Faltam ' + brl(falta) : 'Passou ' + brl(-falta)}</span></div>
        </div>` };
    });
    const ok = blocos.every((b) => b.falta === 0);
    $('#pg', el).innerHTML = `${blocos.map((b) => b.html).join('')}
      ${c.taxa > 0 ? `<label class="check"><input type="checkbox" id="sem-taxa" ${semTaxa ? 'checked' : ''}> Cliente não quis pagar a taxa de serviço (${brl(c.taxa)})</label>` : ''}
      <div class="linha entre" style="margin-top:8px"><span class="rotulo">${programa ? 'Total do programa' : 'Total da comanda'}</span><span class="num">${brl(c.subtotal + valorCat('taxa'))}</span></div>
      <label class="check"><input type="checkbox" id="imp"> Imprimir comprovante</label>
      <div class="linha"><button class="btn primario grande" id="confirma" ${ok ? '' : 'disabled'}>Confirmar recebimento</button><button class="btn" id="cancela">Cancelar</button></div>`;

    $$('[data-forma]', el).forEach((s) => (s.onchange = () => { linhas[s.dataset.forma].forma = s.value; desenha(); }));
    $$('[data-valor]', el).forEach((inp) => (inp.onchange = () => {
      try { linhas[inp.dataset.valor].valor = paraCentavos(inp.value); } catch (e) { aviso(e.message, 'erro'); }
      desenha();
    }));
    $$('[data-rm]', el).forEach((b) => (b.onclick = () => { linhas.splice(Number(b.dataset.rm), 1); desenha(); }));
    $$('[data-add]', el).forEach((b) => (b.onclick = () => {
      const cat = b.dataset.add;
      const s = linhas.filter((l) => l.categoria === cat).reduce((t, l) => t + l.valor, 0);
      linhas.push({ categoria: cat, forma: 'debito', valor: Math.max(0, valorCat(cat) - s) });
      desenha();
    }));
    const st = $('#sem-taxa', el);
    if (st) st.onchange = () => {
      semTaxa = st.checked;
      for (let i = linhas.length - 1; i >= 0; i--) if (linhas[i].categoria === 'taxa') linhas.splice(i, 1);
      if (!semTaxa) linhas.push({ categoria: 'taxa', forma: 'dinheiro', valor: c.taxa });
      desenha();
    };
    $('#cancela', el).onclick = fecharModal;
    $('#confirma', el).onclick = () => tenta(async () => {
      const imprimir = $('#imp', el).checked;
      const recebimentos = linhas.filter((l) => l.categoria !== 'taxa' || !semTaxa);
      if (programa) {
        const r = await api('pagarPrograma', { comanda_id: c.id, item_ids: c.item_ids, recebimentos, sem_taxa: semTaxa });
        fecharModal();
        aviso('Programa pago. A comanda continua aberta com a bebida.');
        if (imprimir) await imprimirComanda(r.pago);
        telaComanda(c.id);
        return;
      }
      const r = await api('fecharComanda', { comanda_id: c.id, recebimentos, sem_taxa: semTaxa });
      fecharModal();
      aviso('Comanda fechada.');
      if (imprimir) await imprimirComanda(r);
      estado.comandaId = null;
      telaComandas();
    });
  };
  desenha();
}

// Recebimento com o acréscimo da forma de pagamento ligado: a comanda inteira numa forma só, e a porcentagem
// dessa forma (Pix, débito, crédito) é somada ao total cobrado do cliente.
function modalPagamentoAcrescimo(c, opcoes = {}) {
  const programa = !!opcoes.programa;
  let semTaxa = false;
  const percs = Object.fromEntries((c.acr_percs || []).map((p) => [p.forma, Number(p.perc) || 0]));
  const formas = Object.entries(formasUI());
  let forma = formas.length ? formas[0][0] : 'dinheiro';
  const taxaAtual = () => (semTaxa ? 0 : c.taxa);
  const base = () => c.bar + c.quarto + c.pg + taxaAtual();
  const acrescimo = () => Math.round((base() * (percs[forma] || 0)) / 100);
  if (base() <= 0) return aviso('A comanda está vazia.', 'erro');
  const el = abrirModal(`<h2>${programa ? `Pagar o programa · comanda ${esc(c.numero)}` : `Receber comanda ${esc(c.numero)}`}</h2>
    ${programa ? `<p class="rotulo">${c.itens.map((i) => esc(i.descricao)).join(' · ')}<br>A bebida continua na comanda para pagar no fechamento.</p>` : ''}
    <p class="rotulo">O cliente paga a comanda inteira numa forma só. A porcentagem da forma é somada ao total.</p><div id="pg"></div>`);
  const desenha = () => {
    const acr = acrescimo();
    const pc = percs[forma] || 0;
    $('#pg', el).innerHTML = `
      <div class="cartao grade">
        <label>Forma de pagamento
          <select id="forma">${formas.map(([k, n]) => `<option value="${k}" ${k === forma ? 'selected' : ''}>${n}${percs[k] ? ` (+${String(percs[k]).replace('.', ',')}%)` : ''}</option>`).join('')}</select>
        </label>
        <table>
          ${CAT_LISTA.filter((cat) => c[cat] > 0).map((cat) => `<tr><td>${CATS[cat]}</td><td class="d">${brl(c[cat])}</td></tr>`).join('')}
          ${taxaAtual() > 0 ? `<tr><td>${nomeTaxa(c)}</td><td class="d">${brl(taxaAtual())}</td></tr>` : ''}
          ${acr > 0 ? `<tr><td>${nomeAcrescimo(forma, pc)}</td><td class="d">${brl(acr)}</td></tr>` : ''}
          <tr><td><b>Total a cobrar</b></td><td class="d"><b class="num">${brl(base() + acr)}</b></td></tr>
        </table>
      </div>
      ${c.taxa > 0 ? `<label class="check"><input type="checkbox" id="sem-taxa" ${semTaxa ? 'checked' : ''}> Cliente não quis pagar a taxa de serviço (${brl(c.taxa)})</label>` : ''}
      <label class="check"><input type="checkbox" id="imp"> Imprimir comprovante</label>
      <div class="linha"><button class="btn primario grande" id="confirma">Confirmar recebimento de ${brl(base() + acr)}</button><button class="btn" id="cancela">Cancelar</button></div>`;
    $('#forma', el).onchange = (e) => { forma = e.target.value; desenha(); };
    const st = $('#sem-taxa', el);
    if (st) st.onchange = () => { semTaxa = st.checked; desenha(); };
    $('#cancela', el).onclick = fecharModal;
    $('#confirma', el).onclick = () => tenta(async () => {
      const imprimir = $('#imp', el).checked;
      const recebimentos = [...CAT_LISTA, 'taxa']
        .map((cat) => ({ categoria: cat, forma, valor: cat === 'taxa' ? taxaAtual() : c[cat] }))
        .filter((l) => l.valor > 0);
      if (acrescimo() > 0) recebimentos.push({ categoria: 'acrescimo', forma, valor: acrescimo() });
      if (programa) {
        const r = await api('pagarPrograma', { comanda_id: c.id, item_ids: c.item_ids, recebimentos, sem_taxa: semTaxa });
        fecharModal();
        aviso('Programa pago. A comanda continua aberta com a bebida.');
        if (imprimir) await imprimirComanda(r.pago);
        telaComanda(c.id);
        return;
      }
      const r = await api('fecharComanda', { comanda_id: c.id, recebimentos, sem_taxa: semTaxa });
      fecharModal();
      aviso('Comanda fechada.');
      if (imprimir) await imprimirComanda(r);
      estado.comandaId = null;
      telaComandas();
    });
  };
  desenha();
}

// ---------- estoque ----------
async function telaEstoque() {
  const el = $('#tela');
  const [cx, linhas, produtos] = await Promise.all([api('caixaAtual'), api('estoqueCaixa', {}), api('listarProdutos', { todos: true })]);
  const controlados = produtos.filter((p) => p.controla_estoque);
  el.innerHTML = `
    <div class="linha entre"><h1>Estoque do bar</h1>
      <div class="linha"><button class="btn" id="entrada">+ Entrada de produtos</button></div></div>
    <p class="rotulo">${cx ? 'Movimento do expediente atual (desde a abertura do caixa).' : 'O caixa está fechado. Mostrando o último expediente.'}</p>
    <div class="cartao">
      <table>
        <tr><th>Produto</th><th class="d">Inicial</th><th class="d">Entradas</th><th class="d">Vendidos</th><th class="d">Ajustes</th><th class="d">Restante</th><th class="d">Contado</th><th class="d">Diferença</th>${ehDona() ? '<th></th>' : ''}</tr>
        ${linhas.map((l) => `<tr><td>${esc(l.nome)}</td><td class="d">${l.inicial}</td><td class="d">${l.entradas}</td><td class="d">${l.vendidos}</td><td class="d">${l.ajustes || ''}</td>
          <td class="d"><b>${l.restante}</b></td>
          <td class="d">${cx ? `<input data-cont="${l.produto_id}" type="number" min="0" style="width:80px" value="${l.contado ?? ''}">` : (l.contado ?? '—')}</td>
          <td class="d ${l.diferenca < 0 ? 'negativo' : l.diferenca > 0 ? 'positivo' : ''}">${l.diferenca == null ? '—' : (l.diferenca > 0 ? '+' : '') + l.diferenca}</td>
          ${ehDona() ? `<td class="d"><button class="btn peq" data-ajuste="${l.produto_id}">Ajustar</button></td>` : ''}</tr>`).join('') || '<tr><td colspan="9" class="rotulo">Nenhum produto com controle de estoque.</td></tr>'}
      </table>
      ${cx && linhas.length ? '<div class="linha" style="margin-top:12px"><button class="btn primario" id="salvar-cont">Salvar contagem</button><span class="rotulo">Conte as garrafas e digite a quantidade. Pode ser feito no fechamento.</span></div>' : ''}
    </div>`;
  $('#entrada').onclick = () => {
    const m = abrirModal(`<h2>Entrada de produtos</h2>
      <form id="f" class="grade">
        <label>Produto<select name="produto_id" required><option value="">Escolha…</option>${produtos.filter((p) => p.ativo).map((p) => `<option value="${p.id}">${esc(p.nome)}</option>`).join('')}</select></label>
        <label>Quantidade que chegou<input name="qtd" type="number" min="1" required></label>
        <label>Observação (fornecedor, nota…)<input name="obs"></label>
        <div class="linha"><button class="btn primario">Registrar entrada</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', m).onclick = fecharModal;
    $('#f', m).onsubmit = (e) => {
      e.preventDefault();
      tenta(async () => {
        const d = form(e.target);
        await api('entradaEstoque', { produto_id: Number(d.produto_id), qtd: Number(d.qtd), obs: d.obs });
        fecharModal();
        aviso('Entrada registrada.');
        telaEstoque();
      });
    };
  };
  const btnCont = $('#salvar-cont');
  if (btnCont) btnCont.onclick = () => tenta(async () => {
    const itens = $$('[data-cont]').map((i) => ({ produto_id: Number(i.dataset.cont), contado: i.value }));
    await api('contarEstoque', { itens });
    aviso('Contagem salva.');
    telaEstoque();
  });
  $$('[data-ajuste]').forEach((b) => (b.onclick = () => {
    const p = controlados.find((x) => x.id === Number(b.dataset.ajuste));
    const m = abrirModal(`<h2>Ajustar estoque de ${esc(p.nome)}</h2>
      <form id="f" class="grade">
        <p>Estoque no sistema: <b>${p.estoque}</b></p>
        <label>Quantidade correta<input name="novo" type="number" required></label>
        <label>Motivo (obrigatório)<input name="motivo" required></label>
        <div class="linha"><button class="btn primario">Ajustar</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', m).onclick = fecharModal;
    $('#f', m).onsubmit = (e) => {
      e.preventDefault();
      tenta(async () => {
        const d = form(e.target);
        await api('ajustarEstoque', { produto_id: p.id, novo: Number(d.novo), motivo: d.motivo });
        fecharModal();
        telaEstoque();
      });
    };
  }));
}

// ---------- conferência (somente dona) ----------
async function telaConferencia() {
  if (estado.caixaId) return telaConferenciaCaixa(estado.caixaId);
  const caixas = await api('listarCaixas');
  const pendentes = caixas.filter((c) => c.status === 'fechado').length;
  $('#tela').innerHTML = `
    <div class="linha entre"><h1>Conferência dos fechamentos</h1>
      ${pendentes ? `<span class="etiqueta alerta">${pendentes} envelope(s) aguardando conferência</span>` : ''}</div>
    <div class="cartao"><table>
      <tr><th>#</th><th>Fechamento</th><th>Responsável</th><th>Envelope</th><th class="d">Esperado</th><th class="d">Declarado</th><th class="d">Conferido</th><th class="d">Diferença</th><th>Resultado</th><th>Situação</th><th></th></tr>
      ${caixas.map((c) => `<tr>
        <td>${c.id}</td><td>${dataHora(c.fechado_em) || '—'}</td><td>${esc(c.fechado_por_nome || c.usuario_nome)}</td><td>${esc(c.envelope_id || '')}</td>
        <td class="d">${brl(c.dona.esperado)}</td><td class="d">${c.dona.declarado == null ? '—' : brl(c.dona.declarado)}</td>
        <td class="d">${c.dona.conferido == null ? '—' : brl(c.dona.conferido)}</td>
        <td class="d ${c.dona.diferenca < 0 ? 'negativo' : c.dona.diferenca > 0 ? 'positivo' : ''}">${c.dona.diferenca == null ? '—' : brl(c.dona.diferenca)}</td>
        <td>${etiquetaStatus(c.dona.status)}</td><td>${etiquetaCaixa(c.status)}</td>
        <td class="d"><button class="btn peq" data-cx="${c.id}">Abrir</button></td></tr>`).join('') || '<tr><td colspan="11" class="rotulo">Nenhum caixa ainda.</td></tr>'}
    </table></div>`;
  $$('[data-cx]').forEach((b) => (b.onclick = () => { estado.caixaId = Number(b.dataset.cx); telaConferencia(); }));
}

async function telaConferenciaCaixa(id) {
  const [cx, comandas, estoque] = await Promise.all([api('resumoCaixa', id), api('comandasDoCaixa', { caixa_id: id }), api('estoqueCaixa', { caixa_id: id })]);
  const t = cx.totais;
  const d = cx.dona;
  const fechado = cx.status !== 'aberto';
  $('#tela').innerHTML = `
    <div class="linha entre">
      <div class="linha"><button class="btn" id="voltar">← Voltar</button><h1 style="margin:0">Caixa #${cx.id}</h1>${etiquetaCaixa(cx.status)}</div>
      <div class="linha"><button class="btn" id="imp">Imprimir relatório completo</button>${fechado ? `<button class="btn primario" id="conferir">${cx.conferido ? 'Refazer conferência' : 'Conferir envelope'}</button>` : ''}</div>
    </div>
    <p class="rotulo">Aberto em ${dataHora(cx.aberto_em)} por ${esc(cx.usuario_nome)}${cx.fechado_em ? ` · Fechado em ${dataHora(cx.fechado_em)} por ${esc(cx.fechado_por_nome)}` : ''}</p>
    <div class="grade g4">
      ${cartao('Dinheiro esperado', brl(d.esperado), d.esperado_no_fechamento != null && d.esperado_no_fechamento !== d.esperado ? `<div class="rotulo">No fechamento era ${brl(d.esperado_no_fechamento)} (houve correção)</div>` : '')}
      ${cartao('Declarado pela gerente', d.declarado == null ? '—' : brl(d.declarado))}
      ${cartao('Valor no envelope', cx.valor_envelope == null ? '—' : brl(cx.valor_envelope), `<div class="rotulo">Envelope: ${esc(cx.envelope_id || '—')}</div>`)}
      ${cartao('Conferido pela dona', d.conferido == null ? '—' : brl(d.conferido), d.conferido_em ? `<div class="rotulo">${dataHora(d.conferido_em)}</div>` : '')}
    </div>
    <div class="grade g4" style="margin-top:14px">
      ${cartao('Diferença (declarado − esperado)', d.diferenca == null ? '—' : `<span class="${d.diferenca < 0 ? 'negativo' : d.diferenca > 0 ? 'positivo' : ''}">${brl(d.diferenca)}</span>`, etiquetaStatus(d.status))}
      ${cartao('Diferença do envelope (conferido − envelope)', d.diferenca_envelope == null ? '—' : brl(d.diferenca_envelope))}
      ${cartao('Retiradas justificadas', brl(cx.totalRetiradas), cx.totalRepassesDinheiro ? `<div class="rotulo">+ ${brl(cx.totalRepassesDinheiro)} pagos às meninas em dinheiro</div>` : '')}
      ${cartao('Troco inicial', brl(cx.valor_inicial))}
    </div>
    ${cx.obs ? `<p>Obs. da gerente: ${esc(cx.obs)}</p>` : ''}${d.conferencia_obs ? `<p>Obs. da conferência: ${esc(d.conferencia_obs)}</p>` : ''}
    <div class="grade g2" style="margin-top:14px;align-items:start">
      <div class="cartao"><h2>Movimento</h2><table>
        <tr><th></th>${Object.values(formasUI()).map((f) => `<th class="d">${f}</th>`).join('')}<th class="d">Total</th></tr>
        ${[...CAT_LISTA, 'taxa', 'taxa_cliente', 'acrescimo', 'acrescimo_cliente'].filter((cat) => CAT_LISTA.includes(cat) || t[cat]).map((cat) => `<tr><td>${CATS[cat]}</td>${Object.keys(formasUI()).map((f) => `<td class="d">${brl(cx.porCategoria[cat][f])}</td>`).join('')}<td class="d"><b>${brl(t[cat])}</b></td></tr>`).join('')}
        <tr><td><b>Total</b></td>${Object.keys(formasUI()).map((f) => `<td class="d">${brl(t[f])}</td>`).join('')}<td class="d"><b>${brl(t.total)}</b></td></tr>
      </table>
      <p class="rotulo">Total da casa (BAR + QUARTO/SAÍDA${t.taxa ? ' + taxa de serviço' : ''}${t.acrescimo ? ' + acréscimo Pix/cartão' : ''}): <b>${brl(t.casa)}</b> · PG é das meninas e fica fora do faturamento.${t.taxa_cliente ? ` A taxa de serviço só do cliente (${brl(t.taxa_cliente)}) também fica fora do faturamento, mas o dinheiro está no caixa.` : ''}${t.acrescimo_cliente ? ` O acréscimo Pix/cartão só do cliente (${brl(t.acrescimo_cliente)}) também fica fora do faturamento, mas o dinheiro está no caixa.` : ''}${cx.totalRecebidoMeninas ? ` Recebido de meninas (dívidas pagas): ${brl(cx.totalRecebidoMeninas)}.` : ''}</p>
      <h3>Meninas</h3><table>
        <tr><td>PG (parte das meninas)</td><td class="d">${brl(cx.meninas.pg)}</td></tr>
        <tr><td>Comissões de bebidas</td><td class="d">${brl(cx.meninas.comissao)}</td></tr>
        <tr><td><b>Total a pagar</b></td><td class="d"><b>${brl(cx.meninas.total)}</b></td></tr>
        <tr><td>Pago na noite (em dinheiro: ${brl(cx.totalRepassesDinheiro)})</td><td class="d">${brl(cx.meninas.pago)}</td></tr>
      </table></div>
      <div class="cartao"><h2>Estoque de bebidas</h2>
        <p class="rotulo">Entrada, saída e a diferença da contagem feita no fechamento.</p>
        <table><tr><th>Bebida</th><th class="d">Inicial</th><th class="d">Entradas</th><th class="d">Saída (vendidos)</th><th class="d">Ajustes</th><th class="d">Restante</th><th class="d">Contado</th><th class="d">Diferença</th></tr>
        ${estoque.map((l) => `<tr><td>${esc(l.nome)}</td><td class="d">${l.inicial}</td><td class="d">${l.entradas}</td><td class="d">${l.vendidos}</td><td class="d">${l.ajustes || ''}</td><td class="d"><b>${l.restante}</b></td><td class="d">${l.contado ?? '—'}</td>
          <td class="d ${l.diferenca < 0 ? 'negativo' : l.diferenca > 0 ? 'positivo' : ''}">${l.diferenca == null ? '—' : l.diferenca === 0 ? 'bateu' : l.diferenca > 0 ? 'sobrou +' + l.diferenca : 'faltou ' + l.diferenca}</td></tr>`).join('') || '<tr><td colspan="8" class="rotulo">Nenhuma bebida com controle de estoque.</td></tr>'}</table></div>
    </div>
    <div class="cartao" style="margin-top:14px"><h2>Retiradas, suprimentos e pagamentos</h2>${tabelaMovimentos(cx.movimentos, true)}</div>
    <div class="cartao" style="margin-top:14px"><h2>Comandas</h2><table>
      <tr><th>Nº</th><th>Fechada</th><th>Situação</th><th>Recebimentos</th><th class="d">Total</th></tr>
      ${comandas.map((c) => `<tr><td>${esc(c.numero)}</td><td>${hora(c.fechada_em)}</td><td>${c.origem_id ? 'programa pago antes' : c.status}</td>
        <td>${c.recebimentos.map((r) => `${CATS[r.categoria]} ${FORMAS[r.forma]} ${brl(r.valor)} <button class="btn peq" data-corr-rec="${r.id}" data-forma="${r.forma}">Corrigir forma</button>`).join('<br>')}</td>
        <td class="d">${brl(c.total)}</td></tr>`).join('')}
    </table></div>`;
  $('#voltar').onclick = () => { estado.caixaId = null; telaConferencia(); };
  $('#imp').onclick = () => imprimirFechamento(cx);
  const conf = $('#conferir');
  if (conf) conf.onclick = () => {
    const m = abrirModal(`<h2>Conferir envelope ${esc(cx.envelope_id || '')}</h2>
      <p>Abra o envelope, conte o dinheiro e registre o valor encontrado.</p>
      <form id="f" class="grade">
        <label>Valor conferido no envelope<input name="valor" required placeholder="0,00"></label>
        <label>Observação<textarea name="obs" rows="2"></textarea></label>
        <div class="linha"><button class="btn primario">Registrar conferência</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', m).onclick = fecharModal;
    $('#f', m).onsubmit = (e) => {
      e.preventDefault();
      tenta(async () => {
        const v = form(e.target);
        await api('conferirEnvelope', { caixa_id: id, valor_conferido: paraCentavos(v.valor), obs: v.obs });
        fecharModal();
        aviso('Conferência registrada.');
        telaConferenciaCaixa(id);
      });
    };
  };
  $$('[data-corr-mov]').forEach((b) => (b.onclick = async () => {
    const mov = cx.movimentos.find((x) => x.id === Number(b.dataset.corrMov));
    const cats = await api('categoriasRetirada');
    const m = abrirModal(`<h2>Corrigir lançamento</h2>
      <form id="f" class="grade">
        <label>Valor<input name="valor" value="${emReais(mov.valor)}"></label>
        ${mov.tipo === 'retirada' ? `<label>Categoria<select name="categoria">${cats.map((c) => `<option ${c === mov.categoria ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>` : ''}
        <label>Descrição<input name="descricao" value="${esc(mov.descricao)}"></label>
        <label class="check"><input type="checkbox" name="cancelar" ${mov.cancelado ? 'checked' : ''}> Anular este lançamento</label>
        <label>Motivo da correção (obrigatório, fica na auditoria)<input name="motivo" required></label>
        <div class="linha"><button class="btn primario">Salvar correção</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', m).onclick = fecharModal;
    $('#f', m).onsubmit = (e) => {
      e.preventDefault();
      tenta(async () => {
        const v = form(e.target);
        await api('corrigirRetirada', { movimento_id: mov.id, valor: paraCentavos(v.valor), categoria: v.categoria, descricao: v.descricao, cancelar: v.cancelar, motivo: v.motivo });
        fecharModal();
        aviso('Correção registrada.');
        telaConferenciaCaixa(id);
      });
    };
  }));
  $$('[data-corr-rec]').forEach((b) => (b.onclick = () => {
    const m = abrirModal(`<h2>Corrigir forma de pagamento</h2>
      <form id="f" class="grade">
        <label>Forma correta<select name="forma">${Object.entries(formasUI()).map(([k, n]) => `<option value="${k}" ${k === b.dataset.forma ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label>Motivo da correção (obrigatório)<input name="motivo" required></label>
        <div class="linha"><button class="btn primario">Salvar correção</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', m).onclick = fecharModal;
    $('#f', m).onsubmit = (e) => {
      e.preventDefault();
      tenta(async () => {
        const v = form(e.target);
        await api('corrigirRecebimento', { recebimento_id: Number(b.dataset.corrRec), forma: v.forma, motivo: v.motivo });
        fecharModal();
        aviso('Correção registrada.');
        telaConferenciaCaixa(id);
      });
    };
  }));
}

// ---------- impressão ----------
function cabecalhoImpressao() {
  const c = estado.config;
  return `${c.empresa_logo ? `<img src="${esc(c.empresa_logo)}">` : ''}<div class="c"><b>${esc(c.empresa_nome)}</b>${c.empresa_doc ? '<br>' + esc(c.empresa_doc) : ''}</div><hr>`;
}
// Largura do papel da impressora (58 ou 80 mm), escolhida em Configurações > Impressora.
function larguraPapel() {
  return String(estado.config.impressora_largura) === '58' ? 58 : 80;
}
async function imprimirHtml(html) {
  const imp = $('#impressao');
  const largura = larguraPapel();
  imp.innerHTML = html;
  imp.className = 'papel' + largura + ' medindo';
  await Promise.all($$('img', imp).map((i) => (i.complete ? null : new Promise((ok) => { i.onload = i.onerror = ok; }))));
  // Altura do conteúdo em mm: a página sai do tamanho certo e a térmica não puxa papel em branco.
  const altura = (imp.getBoundingClientRect().height * 25.4) / 96;
  imp.className = 'papel' + largura;
  const r = await window.caixa.imprimir({
    impressora: estado.config.impressora_nome || '',
    largura,
    altura,
    silenciosa: estado.config.impressora_silenciosa !== '0',
  });
  if (r && !r.ok && r.motivo && !/cancel/i.test(r.motivo)) aviso('Não foi possível imprimir: ' + r.motivo, 'erro');
  return r;
}

// ---------- código de barras (Code 128, lido por qualquer leitor USB comum) ----------
const CODE128 = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
// Larguras das barras e espaços (em módulos) do texto, no conjunto B do Code 128.
function code128Modulos(txt) {
  const vals = [104];
  for (const ch of String(txt)) {
    const v = ch.charCodeAt(0) - 32;
    if (v < 0 || v > 94) throw new Error('O código de barras só aceita letras e números.');
    vals.push(v);
  }
  let soma = vals[0];
  for (let i = 1; i < vals.length; i++) soma += vals[i] * i;
  vals.push(soma % 103, 106);
  return vals.map((v) => CODE128[v]).join('');
}
// SVG do código de barras, em milímetros, cabendo na largura do papel.
function codigoBarrasSvg(txt, larguraMaxMm, alturaMm = 14) {
  const mods = code128Modulos(txt);
  const silencio = 10; // margem em branco que o leitor precisa dos dois lados
  const total = [...mods].reduce((t, w) => t + Number(w), 0) + silencio * 2;
  const modulo = Math.min(0.5, larguraMaxMm / total);
  let x = silencio;
  let barras = '';
  [...mods].forEach((w, i) => {
    const n = Number(w);
    if (i % 2 === 0) barras += `<rect x="${x}" y="0" width="${n}" height="1"/>`;
    x += n;
  });
  return `<svg class="barras" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} 1" preserveAspectRatio="none"
    style="width:${(total * modulo).toFixed(2)}mm;height:${alturaMm}mm" shape-rendering="crispEdges"><rect width="${total}" height="1" fill="#fff"/><g fill="#000">${barras}</g></svg>`;
}
// Cartões com número e código de barras das comandas (um embaixo do outro, com linha para cortar).
function imprimirCodigosComanda(numeros) {
  const largura = larguraPapel() === 58 ? 46 : 68;
  const cartoes = numeros.map((n) => `<div class="cartao-barras"><div class="c"><b>${esc(estado.config.empresa_nome || '')}</b></div>
    <div class="c">COMANDA</div><div class="c num-comanda">${esc(n)}</div>
    <div class="c">${codigoBarrasSvg(n, largura)}</div></div>`);
  return imprimirHtml(cartoes.join('<div class="corte"></div>'));
}
function imprimirComanda(c) {
  return imprimirHtml(`${cabecalhoImpressao()}
    <div>Comanda ${esc(c.numero)} ${c.cliente ? '· ' + esc(c.cliente) : ''}<br>${dataHora(c.fechada_em || c.aberta_em)}</div>
    ${c.origem_id ? '<div class="c"><b>PROGRAMA PAGO ANTES</b></div>' : ''}<hr>
    <table>${c.itens.filter((i) => !i.cancelado).map((i) => `<tr><td>${i.qtd}x ${esc(i.descricao)}</td><td class="d">${brl(i.total)}</td></tr>`).join('')}</table><hr>
    <table><tr><td>BAR</td><td class="d">${brl(c.bar)}</td></tr><tr><td>QUARTO/SAÍDA</td><td class="d">${brl(c.quarto)}</td></tr>
    ${c.pg ? `<tr><td>PG</td><td class="d">${brl(c.pg)}</td></tr>` : ''}
    ${c.taxa ? `<tr><td>${nomeTaxa(c)}</td><td class="d">${brl(c.taxa)}</td></tr>` : ''}
    ${c.acrescimo ? `<tr><td>${nomeAcrescimo(c.acr_forma, c.acr_perc)}</td><td class="d">${brl(c.acrescimo)}</td></tr>` : ''}
    <tr><td><b>TOTAL</b></td><td class="d"><b>${brl(c.total)}</b></td></tr></table>
    ${c.status === 'aberta' && textoAcrescimos(c) ? `<div>${textoAcrescimos(c)}</div>` : ''}<hr>
    <table>${Object.entries(c.recebimentos.reduce((t, r) => ({ ...t, [r.forma]: (t[r.forma] || 0) + r.valor }), {}))
      .map(([f, v]) => `<tr><td>${FORMAS[f]}</td><td class="d">${brl(v)}</td></tr>`).join('')}</table><hr>
    ${c.pago_antes ? `<div>Programa já pago antes: ${brl(c.pago_antes)} (não incluído acima)</div><hr>` : ''}
    <div class="c">Obrigado pela preferência!</div>`);
}
// Relatório final do fechamento. A parte da dona só existe quando os dados vieram com "dona".
async function imprimirFechamento(cx) {
  const t = cx.totais;
  const d = cx.dona;
  let estoque = [];
  try { estoque = await api('estoqueCaixa', { caixa_id: cx.id }); } catch {}
  return imprimirHtml(`${cabecalhoImpressao()}
    <div><b>FECHAMENTO DE CAIXA #${cx.id}</b><br>Abertura: ${dataHora(cx.aberto_em)}<br>Fechamento: ${dataHora(cx.fechado_em)}<br>Responsável: ${esc(cx.fechado_por_nome || '')}</div><hr>
    <b>FATURAMENTO DO ESTABELECIMENTO</b>
    <table><tr><td>BAR</td><td class="d">${brl(t.bar)}</td></tr><tr><td>QUARTO/SAÍDA</td><td class="d">${brl(t.quarto)}</td></tr>
    ${t.taxa ? `<tr><td>TAXA DE SERVIÇO</td><td class="d">${brl(t.taxa)}</td></tr>` : ''}
    ${t.acrescimo ? `<tr><td>ACRÉSCIMO PIX/CARTÃO</td><td class="d">${brl(t.acrescimo)}</td></tr>` : ''}
    <tr><td><b>TOTAL DA CASA</b></td><td class="d"><b>${brl(t.casa)}</b></td></tr></table>
    ${t.taxa_cliente ? `<table><tr><td>Taxa de serviço só do cliente (fora do faturamento)</td><td class="d">${brl(t.taxa_cliente)}</td></tr></table>` : ''}
    ${t.acrescimo_cliente ? `<table><tr><td>Acréscimo Pix/cartão só do cliente (fora do faturamento)</td><td class="d">${brl(t.acrescimo_cliente)}</td></tr></table>` : ''}
    ${cx.totalRecebidoMeninas ? `<table><tr><td>Recebido de meninas (dívidas pagas)</td><td class="d">${brl(cx.totalRecebidoMeninas)}</td></tr></table>` : ''}<hr>
    <b>VALORES DAS MENINAS</b>
    <table><tr><td>PG recebido</td><td class="d">${brl(t.pg)}</td></tr><tr><td>Comissões de bebidas</td><td class="d">${brl(cx.meninas.comissao)}</td></tr></table><hr>
    <b>FORMAS DE PAGAMENTO (tudo o que passou no balcão)</b>
    <table><tr><td>CARTÃO</td><td class="d">${brl(t.cartao)}</td></tr>${pixAtivo() || t.pix ? `<tr><td>PIX</td><td class="d">${brl(t.pix)}</td></tr>` : ''}
    ${t.dinheiro != null ? `<tr><td>DINHEIRO RECEBIDO</td><td class="d">${brl(t.dinheiro)}</td></tr><tr><td><b>TOTAL</b></td><td class="d"><b>${brl(t.total)}</b></td></tr>` : ''}</table><hr>
    <b>CONTROLE DO ENVELOPE</b>
    <table><tr><td>Dinheiro contado</td><td class="d">${brl(cx.valor_contado)}</td></tr>
    <tr><td>Valor no envelope</td><td class="d">${brl(cx.valor_envelope)}</td></tr>
    <tr><td>Retiradas registradas</td><td class="d">${brl(cx.totalRetiradas)}</td></tr>
    <tr><td>Envelope</td><td class="d">${esc(cx.envelope_id || '')}</td></tr></table>
    ${cx.movimentos.filter((m) => m.tipo === 'retirada' && !m.cancelado).map((m) => `<div>- ${esc(m.categoria)}: ${esc(m.descricao)} ${brl(m.valor)}</div>`).join('')}<hr>
    <b>RELATÓRIO DAS MENINAS</b>
    <table><tr><td>PG</td><td class="d">${brl(cx.meninas.pg)}</td></tr><tr><td>Comissões de bebidas</td><td class="d">${brl(cx.meninas.comissao)}</td></tr>
    <tr><td>Total a pagar</td><td class="d">${brl(cx.meninas.total)}</td></tr><tr><td>Já pago</td><td class="d">${brl(cx.meninas.pago)}</td></tr>
    <tr><td><b>Saldo pendente</b></td><td class="d"><b>${brl(cx.meninas.total - cx.meninas.pago)}</b></td></tr></table><hr>
    ${d ? `<b>INFORMAÇÕES EXCLUSIVAS DA DONA</b>
    <table><tr><td>Dinheiro esperado</td><td class="d">${brl(d.esperado)}</td></tr>
    <tr><td>Declarado pela gerente</td><td class="d">${d.declarado == null ? '—' : brl(d.declarado)}</td></tr>
    <tr><td>Conferido no envelope</td><td class="d">${d.conferido == null ? '—' : brl(d.conferido)}</td></tr>
    <tr><td>Diferença</td><td class="d">${d.diferenca == null ? '—' : brl(d.diferenca)}</td></tr>
    <tr><td>Status</td><td class="d">${d.status ? STATUS_DIF[d.status] : '—'}</td></tr></table><hr>` : ''}
    ${estoque.length ? `<b>ESTOQUE DE BEBIDAS</b>
    <table><tr><td>Bebida</td><td class="d">Saída</td><td class="d">Rest.</td><td class="d">Cont.</td><td class="d">Dif.</td></tr>
    ${estoque.map((l) => `<tr><td>${esc(l.nome)}</td><td class="d">${l.vendidos}</td><td class="d">${l.restante}</td><td class="d">${l.contado ?? '—'}</td><td class="d">${l.diferenca == null ? '—' : l.diferenca === 0 ? 'ok' : (l.diferenca > 0 ? '+' : '') + l.diferenca}</td></tr>`).join('')}</table><hr>` : ''}
    <br><div>Assinatura: ______________________</div>`);
}

// ---------- meninas ----------
// ---------- painel das meninas: endereço, QR e diagnóstico ----------
const TIPO_END = { principal: 'rede da casa', rede: 'rede local', outro: 'outra rede', remoto: 'acesso de casa (Tailscale)', virtual: 'virtual/VPN (não use)', sem_rede: 'sem conexão' };
function cartaoPainel(painel, semSenha) {
  const usaveis = (painel.enderecos || []).filter((e) => e.qr && e.tipo !== 'remoto');
  const e0 = usaveis[0];
  return `<div class="cartao linha" style="margin-bottom:14px;align-items:flex-start;flex-wrap:nowrap">
      ${e0 ? `<img id="painel-qr" src="${e0.qr}" alt="QR Code do painel" style="width:150px;height:150px;background:#fff;border-radius:8px;padding:6px">` : ''}
      <div class="grade" style="gap:6px;flex:1">
        <div class="linha entre"><h2 style="margin:0">Painel das meninas no celular</h2><button class="btn peq" id="painel-diag">Não abre no celular?</button></div>
        ${painel.ativo && e0
          ? `<div>Com o celular no <b>mesmo roteador</b> deste computador (Wi-Fi ou cabo), aponte a câmera para o QR Code ou digite:</div>
             <div class="num" style="font-size:20px" id="painel-url">${esc(e0.url)}</div>
             ${usaveis.length > 1 ? `<div class="rotulo">Este computador tem mais de um endereço. Se não abrir, toque em outro para trocar o QR Code:
               ${usaveis.map((e, i) => `<button class="btn peq" data-end="${i}">${esc(e.ip)} · ${esc(e.nome)}</button>`).join(' ')}</div>` : ''}
             <div class="rotulo">Cada menina entra com o código (ex.: M001) ou CPF e a senha do painel, cadastrada em Editar. ${semSenha ? `<b style="color:var(--alerta)">${semSenha} menina(s) ativa(s) ainda sem senha.</b>` : ''}</div>`
          : `<div class="rotulo">${painel.erro ? esc(painel.erro) : painel.ativo ? 'Este computador não está conectado a nenhuma rede.' : 'O painel está desligado nas Configurações.'}</div>`}
      </div>
    </div>`;
}
function ligarCartaoPainel(painel) {
  const usaveis = (painel.enderecos || []).filter((e) => e.qr && e.tipo !== 'remoto');
  $$('[data-end]').forEach((b) => (b.onclick = () => {
    const e = usaveis[Number(b.dataset.end)];
    $('#painel-qr').src = e.qr;
    $('#painel-url').textContent = e.url;
  }));
  $('#painel-diag').onclick = () => modalDiagnosticoPainel();
}

// ---------- painel COMPLETO no celular (dona e gerente): QR + endereço /sistema ----------
function cartaoPainelSistema(painel) {
  if (!painel || painel.oculto) return '';  // não aparece dentro do próprio painel do celular
  const usaveis = (painel.enderecos || []).filter((e) => e.qr && e.tipo !== 'remoto');
  const remotos = (painel.enderecos || []).filter((e) => e.tipo === 'remoto');
  const e0 = usaveis[0];
  return `<div class="cartao linha" style="margin-bottom:14px;align-items:flex-start;flex-wrap:nowrap;gap:16px">
      ${e0 ? `<img id="sis-qr" src="${e0.qr}" alt="QR Code do painel no celular" style="width:160px;height:160px;background:#fff;border-radius:8px;padding:6px">` : ''}
      <div class="grade" style="gap:6px;flex:1">
        <h2 style="margin:0">📱 Acessar o sistema pelo celular</h2>
        ${painel.ativo && e0
          ? `<div>Com o celular no <b>mesmo Wi-Fi</b> deste computador, aponte a câmera para o QR Code — ou digite no navegador:</div>
             <div class="num" style="font-size:20px" id="sis-url">${esc(e0.url)}</div>
             <div class="rotulo">Entre com o <b>seu usuário e senha</b> (os mesmos do computador). A dona vê tudo; a gerente vê o que tem permissão. Dá para abrir comandas, ver relatórios e acompanhar o movimento pelo celular.</div>
             ${usaveis.length > 1 ? `<div class="rotulo">Se não abrir, toque em outro endereço para trocar o QR Code:
               ${usaveis.map((e, i) => `<button class="btn peq" data-sisend="${i}">${esc(e.ip)} · ${esc(e.nome)}</button>`).join(' ')}</div>` : ''}`
          : `<div class="rotulo">${painel.erro ? esc(painel.erro) : painel.ativo === false ? 'O painel está desligado. Ligue em Configurações (“Painel no celular”).' : 'Este computador não está conectado a nenhuma rede.'}</div>`}
        <div class="cartao" style="margin-top:6px;padding:10px 12px">
          <div class="linha entre"><b>🏠 Acessar de casa (fora da boate)</b><button class="btn peq" id="sis-casa">Como configurar</button></div>
          ${painel.ativo && remotos.length
            ? `<div style="margin-top:4px">Com o Tailscale ligado no computador ou celular de casa, abra no navegador:</div>
               ${remotos.map((e) => `<div class="num" style="font-size:18px;user-select:all">${esc(e.url)}</div>`).join('')}`
            : '<div class="rotulo" style="margin-top:4px">Ainda não configurado. Precisa instalar o Tailscale (gratuito) neste computador e no aparelho de casa.</div>'}
        </div>
      </div>
    </div>`;
}

// Passo a passo do acesso de casa pelo Tailscale (rede privada criptografada; não abre porta no roteador).
function modalAcessoDeCasa(painel) {
  const remotos = ((painel && painel.enderecos) || []).filter((e) => e.tipo === 'remoto');
  const el = abrirModal(`<h2>Acessar o sistema de casa</h2>
    <p>Você usa <b>o mesmo sistema da boate</b>, ao vivo, pelo navegador de casa. Não precisa instalar o Caixa Boate em casa (seria outra cópia, com dados separados).</p>
    <p class="rotulo">Funciona pelo <b>Tailscale</b>, um aplicativo gratuito que cria uma ligação privada e criptografada entre os seus aparelhos. Ninguém de fora consegue entrar, e não precisa mexer no roteador.</p>
    <h3>Uma vez só, aqui no computador da boate</h3>
    <ol style="margin:4px 0 0 18px;padding:0">
      <li>Baixe e instale o Tailscale: <b>tailscale.com/download</b>.</li>
      <li>Abra o Tailscale e entre com uma conta (Google ou Microsoft) <b>da dona</b>. Use sempre essa mesma conta.</li>
      <li>Aqui no sistema, em Meninas, clique em <b>Não abre no celular?</b> e depois em <b>Liberar no firewall</b> (o Windows pede permissão: clique em Sim).</li>
      <li>Deixe este computador <b>ligado</b> e com o Caixa Boate aberto. Desligue a suspensão automática do Windows.</li>
    </ol>
    <h3 style="margin-top:10px">No computador ou celular de casa</h3>
    <ol style="margin:4px 0 0 18px;padding:0">
      <li>Instale o Tailscale (no celular, pela loja de aplicativos) e entre com <b>a mesma conta</b>.</li>
      <li>Abra o navegador e digite ${remotos.length ? remotos.map((e) => `<b style="user-select:all">${esc(e.url)}</b>`).join(' ou ') : 'o endereço que vai aparecer nesta tela (começa com <b>http://100.</b>) depois do passo 2 lá de cima'}.</li>
      <li>Entre com o seu usuário e senha de dona, os mesmos daqui.</li>
    </ol>
    <p class="rotulo" style="margin-top:10px">Dica: salve o endereço nos favoritos. Se não abrir, confira se o Tailscale está ligado (“Connected”) nos dois aparelhos e se este computador está ligado.</p>
    <div class="linha" style="margin-top:10px"><button class="btn" id="fechar">Fechar</button></div>`);
  $('#fechar', el).onclick = fecharModal;
}
function ligarCartaoPainelSistema(painel) {
  if (!painel || painel.oculto) return;
  const casa = $('#sis-casa');
  if (casa) casa.onclick = () => modalAcessoDeCasa(painel);
  const usaveis = (painel.enderecos || []).filter((e) => e.qr && e.tipo !== 'remoto');
  $$('[data-sisend]').forEach((b) => (b.onclick = () => {
    const e = usaveis[Number(b.dataset.sisend)];
    const img = $('#sis-qr'); const url = $('#sis-url');
    if (img) img.src = e.qr; if (url) url.textContent = e.url;
  }));
}
async function modalDiagnosticoPainel() {
  const el = abrirModal('<h2>Painel não abre no celular</h2><p class="rotulo">Verificando este computador…</p>');
  const d = await window.caixa.painelDiagnostico();
  if (d.erro && !d.testes) {
    el.innerHTML = `<h2>Painel</h2><p>${esc(d.erro)}</p><button class="btn" id="fechar">Fechar</button>`;
    $('#fechar', el).onclick = fecharModal;
    return;
  }
  const item = (ok, titulo, texto) => `<div class="cartao" style="margin:8px 0;padding:10px 12px"><b>${ok === true ? '<span class="etiqueta ok">ok</span>' : ok === false ? '<span class="etiqueta erro">problema</span>' : '<span class="etiqueta alerta">atenção</span>'} ${titulo}</b><div class="rotulo" style="margin-top:4px">${texto}</div></div>`;
  const resp = d.testes.filter((t) => t.responde);
  const principal = d.testes.find((t) => t.tipo === 'principal') || d.testes.find((t) => t.tipo === 'rede');
  const sis = d.sistema || {};
  const placaPrincipal = principal && (sis.roteadores || []).find((r) => r.ip === principal.ip);
  const perfil = placaPrincipal ? (sis.perfis || []).find((p) => p.placa === placaPrincipal.placa) : (sis.perfis || [])[0];
  const publica = perfil && perfil.categoria === 'Public';
  const bloqueios = (sis.regras || []).filter((r) => r.acao === 'Block' && r.ativa === 'True');
  const liberado = (sis.nossa || []).some((r) => r.acao === 'Allow' && r.ativa === 'True');
  const roteador = placaPrincipal && placaPrincipal.roteador;
  let html = '<h2>Painel não abre no celular</h2>';
  html += item(d.ativo && resp.length ? true : false, 'Painel ligado neste computador',
    !d.ativo ? `O painel está desligado ou não ligou. ${esc(d.erro || 'Ligue em Configurações.')}` : resp.length ? `Respondendo na porta ${d.porta}.` : 'O painel não respondeu. Feche e abra o programa de novo.');
  html += item(principal ? true : false, 'Endereço para o celular',
    principal
      ? `Use <b>${esc(principal.url)}</b> (placa "${esc(principal.nome)}"). Digite exatamente com <b>http://</b> no começo, não https.
        <button class="btn peq" id="abrir-pc">Testar no navegador deste computador</button>
        ${d.testes.length > 1 ? `<br>Outros endereços: ${d.testes.filter((t) => t !== principal).map((t) => `${esc(t.ip)} (${esc(t.nome)}, ${TIPO_END[t.tipo]})`).join(' · ')}` : ''}`
      : 'Não achei a placa de rede ligada ao roteador. Confira se o cabo está conectado.');
  if (d.windows) {
    if (sis.erro) html += item(null, 'Configurações do Windows', esc(sis.erro));
    else {
      html += item(publica ? null : true, 'Tipo de rede do Windows',
        perfil
          ? publica
            ? `A rede "${esc(perfil.rede)}" está como <b>Pública</b>. Nesse modo o Windows bloqueia os celulares, mesmo depois de clicar em Permitir. O botão "Liberar no firewall" resolve. Se preferir, mude para Privada em Configurações do Windows > Rede e Internet > ${esc(perfil.placa)} > Tipo de perfil de rede > Privada.`
            : `A rede "${esc(perfil.rede)}" está como Privada.`
          : 'Não foi possível ver o tipo de rede.');
      html += item(bloqueios.length ? false : liberado ? true : null, 'Firewall do Windows',
        bloqueios.length
          ? `Há ${bloqueios.length} regra(s) <b>bloqueando</b> este programa (${bloqueios.map((r) => `${esc(r.nome)}, perfil ${esc(r.perfil)}`).join('; ')}). Isso acontece quando a janela do Windows foi respondida só para um tipo de rede. Clique em "Liberar no firewall".`
          : liberado
            ? 'A porta do painel está liberada para a rede local.'
            : 'O painel ainda não tem liberação própria. Se o celular não abrir, clique em "Liberar no firewall".');
      const remoto = d.testes.find((t) => t.tipo === 'remoto');
      if (remoto) html += item(d.remoto_liberado ? true : false, 'Acesso de casa (Tailscale)',
        d.remoto_liberado
          ? `Liberado. De casa, com o Tailscale ligado, abra <b>${esc(remoto.url)}/sistema</b>.`
          : 'O Tailscale está instalado, mas o firewall ainda não aceita o acesso de casa. Clique em "Liberar no firewall".');
      html += `<div class="linha" style="margin:8px 0"><button class="btn primario" id="liberar">Liberar no firewall</button><span class="rotulo">O Windows vai pedir permissão de administrador: clique em Sim. Libera só a porta ${d.porta}, só para aparelhos da rede local e do Tailscale da casa.</span></div>`;
    }
  }
  html += item(null, 'Se ainda não abrir: o roteador e o celular',
    `<ol style="margin:4px 0 0 18px;padding:0">
      <li>No celular, confira se está no Wi-Fi da casa e <b>não</b> na rede de convidados ("guest" ou "visitantes"). Desligue os dados móveis e qualquer VPN.</li>
      ${roteador ? `<li>No celular, abra <b>http://${esc(roteador)}</b> (a página do roteador). Se ela abrir e o painel não, o problema é o firewall do computador. Se nem ela abrir, o celular está em outra rede.</li>` : ''}
      <li>Na configuração do roteador, desligue o <b>isolamento de clientes</b> (aparece como "Isolamento de AP", "AP Isolation", "Client Isolation" ou "Isolamento de Wi-Fi"). Ele impede o Wi-Fi de falar com o cabo.</li>
    </ol>`);
  html += `<details style="margin-top:8px"><summary class="rotulo">Comando manual (Prompt de Comando como administrador)</summary><pre style="white-space:pre-wrap;user-select:all">${esc(d.comando)}</pre></details>
    <div class="linha" style="margin-top:10px"><button class="btn" id="refazer">Verificar de novo</button><button class="btn" id="fechar">Fechar</button></div>`;
  el.innerHTML = html;
  $('#fechar', el).onclick = fecharModal;
  $('#refazer', el).onclick = modalDiagnosticoPainel;
  const ab = $('#abrir-pc', el);
  if (ab) ab.onclick = () => window.caixa.painelAbrirNoPC(principal.url);
  const lb = $('#liberar', el);
  if (lb) lb.onclick = async () => {
    lb.disabled = true;
    lb.textContent = 'Aguardando a permissão do Windows…';
    const r = await window.caixa.painelLiberarFirewall();
    aviso(r.ok ? 'Firewall liberado. Teste de novo no celular.' : r.erro, r.ok ? 'ok' : 'erro');
    modalDiagnosticoPainel();
  };
}

async function telaMeninas() {
  if (estado.historicoId) return telaHistoricoMenina(estado.historicoId);
  if (estado.meninaId) return telaExtratoMenina(estado.meninaId, estado.meninaCaixa);
  const [lista, pendentes, painel] = await Promise.all([api('resumoMeninas'), api('listarFilipetas', { status: 'pendente' }), window.caixa.painelInfo()]);
  const caixaRef = lista[0] && lista[0].caixa_id;
  const semSenha = lista.filter((m) => m.ativo && !m.tem_senha).length;
  $('#tela').innerHTML = `
    <div class="linha entre"><h1>Meninas</h1>
      <div class="linha"><button class="btn" id="removidas">Removidas</button><button class="btn" id="pagar">Pagar menina</button><button class="btn primario" id="nova">+ Cadastrar</button></div></div>
    ${cartaoPainel(painel, semSenha)}
    ${pendentes.length ? `<div class="cartao" style="margin-bottom:14px"><h2>Filipetas pendentes de entrega</h2><table>
      <tr><th>Expediente</th><th>Menina</th><th class="d">Total</th><th>Impressa</th><th></th></tr>
      ${pendentes.map((f) => `<tr><td>${dataHora(f.aberto_em)}</td><td>${esc(f.menina_nome)}</td><td class="d">${brl(f.total)}</td>
        <td>${f.impressoes ? f.impressoes + 'x' : '<span class="etiqueta alerta">não</span>'}</td>
        <td class="d"><button class="btn peq" data-fil="${f.menina_id}:${f.caixa_id}">Abrir</button></td></tr>`).join('')}
    </table></div>` : ''}
    <div class="cartao"><div class="linha entre"><h2 style="margin:0">Cadastro ${caixaRef ? `<span class="rotulo">· "Entrou hoje" é do expediente #${caixaRef}</span>` : ''}</h2>
      <label style="margin:0">Buscar por código ou nome<input id="busca-menina" placeholder="Ex.: M015" autocomplete="off" style="width:200px" value="${esc(estado.buscaMenina || '')}"></label></div>
      <table id="tab-meninas" style="margin-top:8px">
      <tr><th>Código</th><th>Nome</th><th>CPF</th><th>Painel</th><th class="d">Entrou hoje</th><th class="d">A receber</th><th class="d">Devendo</th><th>Filipeta</th><th>Situação</th><th></th></tr>
      ${lista.map((m) => `<tr data-busca="${esc(`${m.codigo || ''} ${m.nome}`.toUpperCase())}" data-codigo="${esc(String(m.codigo || '').toUpperCase())}" data-id="${m.id}"><td><b>${esc(m.codigo)}</b></td><td>${esc(m.nome)}</td><td>${esc(m.cpf || '')}</td><td>${m.tem_senha ? '<span class="etiqueta ok">com acesso</span>' : '<span class="etiqueta">sem senha</span>'}</td>
        <td class="d" title="PG ${brl(m.noite.pg)} · comissões ${brl(m.noite.comissao)}">${brl(m.noite.total)}</td>
        <td class="d">${m.geral.saldo > 0 ? `<b>${brl(m.geral.saldo)}</b>` : '—'}</td>
        <td class="d">${m.geral.saldo < 0 ? `<b class="negativo">${brl(-m.geral.saldo)}</b>` : '—'}</td>
        <td>${m.filipeta ? (m.filipeta.status === 'entregue' ? '<span class="etiqueta ok">entregue</span>' : '<span class="etiqueta alerta">pendente</span>') : '—'}</td>
        <td>${m.ativo ? '<span class="etiqueta ok">ativa</span>' : '<span class="etiqueta">inativa</span>'}</td>
        <td class="d"><button class="btn peq primario" data-consumo="${m.id}">+ Lançar consumo</button>
          ${m.geral.saldo < 0 ? `<button class="btn peq" data-receber="${m.id}">Receber pagamento</button>` : ''}
          <button class="btn peq" data-rel="${m.id}">Extrato da noite</button> <button class="btn peq" data-hist="${m.id}">Histórico</button>
          <button class="btn peq" data-acerto="${m.id}">Acertar conta</button> <button class="btn peq" data-ed="${m.id}">Editar</button> <button class="btn peq perigo" data-del="${m.id}">Remover</button></td></tr>`).join('') || '<tr><td colspan="10" class="rotulo">Nenhuma cadastrada.</td></tr>'}
    </table><p class="rotulo" id="busca-vazia" style="display:none">Nenhuma menina com esse código ou nome.</p></div>`;
  // Busca: filtra a lista enquanto digita; com Enter num código exato, abre o extrato dela.
  const busca = $('#busca-menina');
  const filtrar = () => {
    const q = busca.value.trim().toUpperCase();
    estado.buscaMenina = busca.value;
    let n = 0;
    $$('#tab-meninas tr[data-busca]').forEach((tr) => { const ok = !q || tr.dataset.busca.includes(q); tr.style.display = ok ? '' : 'none'; if (ok) n++; });
    $('#busca-vazia').style.display = q && !n ? '' : 'none';
  };
  busca.oninput = filtrar;
  busca.onkeydown = (ev) => {
    if (ev.key !== 'Enter') return;
    const q = busca.value.trim().toUpperCase();
    const tr = $$('#tab-meninas tr[data-codigo]').find((x) => x.dataset.codigo === q);
    if (tr) { estado.meninaId = Number(tr.dataset.id); estado.meninaCaixa = caixaRef; telaMeninas(); }
  };
  filtrar();
  const editar = (m = { ativo: 1 }) => {
    const el = abrirModal(`<h2>${m.id ? 'Editar' : 'Cadastrar'} menina</h2>
      <form id="f" class="grade">
        <label>Código ${m.id ? '' : '(deixe vazio para criar automático)'}<input name="codigo" value="${esc(m.codigo || '')}" placeholder="Ex.: 101, ANA, M015" maxlength="12" style="text-transform:uppercase"></label>
        <label>Nome / identificação<input name="nome" value="${esc(m.nome)}" required></label>
        <label>CPF<input name="cpf" value="${esc(m.cpf)}" placeholder="000.000.000-00"></label>
        <label>Senha do painel no celular ${m.tem_senha ? '(já cadastrada; preencha só para trocar)' : '(mínimo 4 caracteres)'}<input name="senha_painel" type="password" autocomplete="new-password"></label>
        ${m.tem_senha ? '<label class="check"><input type="checkbox" name="remover_senha"> Bloquear o acesso dela ao painel</label>' : ''}
        <label class="check"><input type="checkbox" name="ativo" ${m.ativo ? 'checked' : ''}> Ativa</label>
        <div class="linha"><button class="btn primario">Salvar</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', el).onclick = fecharModal;
    $('#f', el).onsubmit = (e) => { e.preventDefault(); tenta(async () => { await api('salvarMenina', { ...form(e.target), id: m.id }); fecharModal(); telaMeninas(); }); };
  };
  $('#nova').onclick = () => editar();
  $('#pagar').onclick = () => modalPagarMenina(telaMeninas);
  ligarCartaoPainel(painel);
  $$('[data-ed]').forEach((b) => (b.onclick = () => editar(lista.find((m) => m.id === Number(b.dataset.ed)))));
  $$('[data-del]').forEach((b) => (b.onclick = () => removerMenina(lista.find((m) => m.id === Number(b.dataset.del)))));
  $$('[data-acerto]').forEach((b) => (b.onclick = () => modalAcertarConta(lista.find((m) => m.id === Number(b.dataset.acerto)), telaMeninas)));
  $$('[data-consumo]').forEach((b) => (b.onclick = () => modalConsumoMenina(lista.find((m) => m.id === Number(b.dataset.consumo)), telaMeninas)));
  $$('[data-receber]').forEach((b) => (b.onclick = () => modalReceberMenina(lista.find((m) => m.id === Number(b.dataset.receber)), telaMeninas)));
  $$('[data-hist]').forEach((b) => (b.onclick = () => { estado.historicoId = Number(b.dataset.hist); telaMeninas(); }));
  $('#removidas').onclick = modalMeninasRemovidas;
  $$('[data-rel]').forEach((b) => (b.onclick = () => { estado.meninaId = Number(b.dataset.rel); estado.meninaCaixa = caixaRef; telaMeninas(); }));
  $$('[data-fil]').forEach((b) => (b.onclick = () => {
    const [mid, cid] = b.dataset.fil.split(':').map(Number);
    estado.meninaId = mid;
    estado.meninaCaixa = cid;
    telaMeninas();
  }));
}

// Remover menina: pede confirmação e só arquiva. O cadastro e todo o histórico continuam guardados e ela
// pode ser restaurada em "Removidas". Para só zerar o valor a receber, o caminho é "Acertar conta".
function removerMenina(m) {
  if (!m) return;
  const saldo = m.geral ? m.geral.saldo : 0;
  const el = abrirModal(`<h2>Remover ${esc(m.nome)} da lista?</h2>
    <div class="grade">
      <p><b>Quer só zerar o valor a receber dela?</b> Então não remova: use <b>Acertar conta</b>.</p>
      <button type="button" class="btn" id="ir-acerto">Ir para Acertar conta</button>
      <p>Remover tira ela da lista de meninas e das comandas e bloqueia o acesso ao painel do celular. <b>Nada é apagado</b>: o cadastro, o histórico, as comandas antigas e as filipetas ficam guardados, e dá para trazer ela de volta em <b>Removidas</b>.</p>
      <p class="rotulo">Se ela só vai ficar um tempo fora, use Editar e desmarque "Ativa".</p>
      ${saldo > 0 ? `<p class="etiqueta alerta">Ela ainda tem ${brl(saldo)} a receber. Pague ou acerte a conta antes de remover.</p>` : ''}
      ${saldo < 0 ? `<p class="etiqueta alerta">Ela ainda deve ${brl(-saldo)} à casa. Acerte a conta antes de remover.</p>` : ''}
      <label>Para confirmar, digite REMOVER<input id="conf-txt" autocomplete="off"></label>
      <label>Motivo (opcional)<input id="motivo"></label>
      <div class="linha"><button class="btn perigo" id="confirma" ${saldo ? 'disabled' : ''}>Sim, remover da lista</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
    </div>`);
  $('#cancela', el).onclick = fecharModal;
  $('#ir-acerto', el).onclick = () => { fecharModal(); modalAcertarConta(m, telaMeninas); };
  $('#confirma', el).onclick = () => tenta(async () => {
    if ($('#conf-txt', el).value.trim().toUpperCase() !== 'REMOVER') throw new Error('Digite REMOVER para confirmar.');
    await api('excluirMenina', { id: m.id, motivo: $('#motivo', el).value });
    fecharModal();
    aviso(`${m.nome} saiu da lista. O histórico continua em "Removidas".`);
    telaMeninas();
  });
}

// Acertar conta: lançar dívida/consumo (gerente ou dona), crédito e zerar saldo (só a dona). Não mexe na gaveta
// e não apaga nada: tudo aparece no histórico dela e pode ser desfeito pela dona.
async function modalAcertarConta(m, depois) {
  if (!m) return;
  const saldo = (m.geral || { saldo: 0 }).saldo;
  const dona = ehDona();
  const el = abrirModal(`<h2>Acertar conta de ${esc(m.nome)}</h2>
    <p>Saldo agora: <b class="${saldo < 0 ? 'negativo' : ''}">${saldo < 0 ? 'ela deve ' + brl(-saldo) + ' à casa' : brl(saldo) + ' a receber'}</b></p>
    <p class="rotulo">Nada aqui apaga a menina nem mexe na gaveta. Tudo fica no histórico dela. Para pagar a ela, use "Pagar menina"; para ela pagar o que deve, use "Receber pagamento".</p>
    <form id="f-div" class="cartao grade" style="margin-top:10px">
      <h3 style="margin:0">Lançar dívida (vale, multa…)</h3>
      <p class="rotulo">Para comida e bebida, use "+ Lançar consumo" na lista. Desconta do que ela tem a receber. Se passar, ela fica devendo e o valor sai das próximas noites.</p>
      <label>O que ela está devendo<input name="descricao" placeholder="Ex.: vale de R$ 50…" required></label>
      <label>Valor<input name="valor" placeholder="0,00" required></label>
      <div class="linha"><button class="btn primario">Lançar dívida</button></div>
    </form>
    ${dona ? `<form id="f-zerar" class="cartao grade" style="margin-top:10px">
      <h3 style="margin:0">${saldo < 0 ? 'Perdoar dívida (zerar)' : 'Zerar saldo'}</h3>
      <p class="rotulo">${saldo > 0 ? `Tira os ${brl(saldo)} a receber (ex.: já foi pago por fora, valor lançado errado).` : saldo < 0 ? `Perdoa a dívida de ${brl(-saldo)}.` : 'O saldo já está zerado.'} Dá para desfazer no histórico.</p>
      <label>Motivo<input name="motivo" placeholder="Ex.: pago por fora em 10/12" required ${saldo ? '' : 'disabled'}></label>
      <div class="linha"><button class="btn perigo" ${saldo ? '' : 'disabled'}>Zerar saldo</button></div>
    </form>
    <form id="f-cred" class="cartao grade" style="margin-top:10px">
      <h3 style="margin:0">Lançar crédito a favor dela</h3>
      <label>Descrição<input name="descricao" placeholder="Ex.: programa que ficou de fora" required></label>
      <label>Valor<input name="valor" placeholder="0,00" required></label>
      <div class="linha"><button class="btn">Lançar crédito</button></div>
    </form>` : '<p class="rotulo" style="margin-top:10px">Zerar o saldo ou lançar crédito: somente a dona.</p>'}
    <div class="linha" style="margin-top:10px"><button type="button" class="btn" id="cancela">Fechar</button></div>`);
  $('#cancela', el).onclick = fecharModal;
  const pronto = (msg) => { fecharModal(); aviso(msg); if (depois) depois(); };
  $('#f-div', el).onsubmit = (e) => { e.preventDefault(); tenta(async () => {
    const d = form(e.target);
    await api('lancarDividaMenina', { menina_id: m.id, valor: paraCentavos(d.valor), descricao: d.descricao });
    pronto('Dívida lançada.');
  }); };
  const z = $('#f-zerar', el);
  if (z) z.onsubmit = (e) => { e.preventDefault(); tenta(async () => {
    await api('acertarSaldoMenina', { menina_id: m.id, motivo: form(e.target).motivo });
    pronto(`Saldo de ${m.nome} zerado. O cadastro e o histórico continuam.`);
  }); };
  const c = $('#f-cred', el);
  if (c) c.onsubmit = (e) => { e.preventDefault(); tenta(async () => {
    const d = form(e.target);
    await api('lancarCreditoMenina', { menina_id: m.id, valor: paraCentavos(d.valor), descricao: d.descricao });
    pronto('Crédito lançado.');
  }); };
}

// Lançar consumo na conta da menina (salgado, miojo, bebida...): produto do cadastro ou item digitado.
// Data e hora são automáticas. Vira débito no saldo dela.
async function modalConsumoMenina(m, depois) {
  if (!m) return;
  const produtos = await api('listarProdutos');
  const el = abrirModal(`<h2>Lançar consumo · ${esc(m.nome)} <span class="rotulo">${esc(m.codigo || '')}</span></h2>
    <p class="rotulo">Data e hora são lançadas sozinhas (${new Date().toLocaleString('pt-BR')}). O valor desconta do que ela tem a receber; se passar, ela fica devendo.</p>
    <form id="f" class="grade">
      <label>Produto
        <select name="produto_id">
          ${produtos.map((p) => `<option value="${p.id}">${esc(p.nome)} · ${brl(p.preco)}${p.controla_estoque ? ` (estoque ${p.estoque})` : ''}</option>`).join('')}
          <option value="">Outro (digitar o que foi e o valor)</option>
        </select></label>
      <div class="grade g2">
        <label>Quantidade<input name="qtd" type="number" min="1" value="1" required></label>
        <label id="l-valor" style="display:none">Valor de cada um<input name="valor" placeholder="0,00"></label>
      </div>
      <label id="l-desc">Observação (opcional)<input name="descricao" placeholder="Ex.: miojo de frango"></label>
      <p>Total: <b id="tot">—</b></p>
      <div class="linha"><button class="btn primario">Lançar consumo</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
    </form>`);
  const f = $('#f', el);
  const atualiza = () => {
    const outro = !f.produto_id.value;
    $('#l-valor', el).style.display = outro ? '' : 'none';
    $('#l-desc', el).firstChild.textContent = outro ? 'O que ela consumiu' : 'Observação (opcional)';
    f.descricao.required = outro;
    const q = Math.max(0, Number(f.qtd.value) || 0);
    let unit = 0;
    if (outro) { try { unit = f.valor.value ? paraCentavos(f.valor.value) : 0; } catch { unit = 0; } } else unit = (produtos.find((p) => p.id === Number(f.produto_id.value)) || {}).preco || 0;
    $('#tot', el).textContent = unit && q ? brl(unit * q) : '—';
  };
  f.produto_id.onchange = atualiza; f.qtd.oninput = atualiza; f.valor.oninput = atualiza;
  atualiza();
  $('#cancela', el).onclick = fecharModal;
  f.onsubmit = (e) => { e.preventDefault(); tenta(async () => {
    const d = form(f);
    const outro = !d.produto_id;
    await api('lancarConsumoMenina', {
      menina_id: m.id, produto_id: outro ? null : Number(d.produto_id), qtd: Number(d.qtd),
      valor: outro ? paraCentavos(d.valor) : undefined, descricao: d.descricao,
    });
    fecharModal();
    aviso(`Consumo lançado na conta de ${m.nome}.`);
    if (depois) depois();
  }); };
}

// A menina paga à casa o que está devendo. Entra no caixa aberto como "Recebido de menina" (não é venda do bar).
async function modalReceberMenina(m, depois) {
  if (!m) return;
  const divida = m.geral && m.geral.saldo < 0 ? -m.geral.saldo : 0;
  if (!divida) return aviso(`${m.nome} não está devendo à casa.`, 'erro');
  const el = abrirModal(`<h2>Receber pagamento de ${esc(m.nome)}</h2>
    <p>Ela deve <b class="negativo">${brl(divida)}</b> à casa.</p>
    <p class="rotulo">O valor entra no caixa aberto como "Recebido de menina" (não conta como venda do bar). Em dinheiro, entra na gaveta.</p>
    <form id="f" class="grade">
      <div class="grade g2">
        <label>Valor recebido<input name="valor" value="${emReais(divida)}" required></label>
        <label>Forma<select name="forma">${Object.entries(formasUI()).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
      </div>
      <label>Observação (opcional)<input name="obs"></label>
      <div class="linha"><button class="btn primario">Confirmar recebimento</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
    </form>`);
  $('#cancela', el).onclick = fecharModal;
  $('#f', el).onsubmit = (e) => { e.preventDefault(); tenta(async () => {
    const d = form(e.target);
    const r = await api('receberPagamentoMenina', { menina_id: m.id, valor: paraCentavos(d.valor), forma: d.forma, obs: d.obs });
    fecharModal();
    aviso(r.saldo < 0 ? `Recebido. Ela ainda deve ${brl(-r.saldo)}.` : 'Recebido. A dívida dela foi quitada.');
    if (depois) depois();
  }); };
}

// Estornar um lançamento da conta da menina (fica riscado no histórico, com o motivo).
function modalEstornarAjuste(id, depois) {
  const el = abrirModal(`<h2>Estornar lançamento</h2><form id="f" class="grade">
    <p class="rotulo">Nada é apagado: a linha fica riscada no histórico, com o motivo. Consumo de produto volta ao estoque; pagamento recebido sai do caixa.</p>
    <label>Motivo<input name="motivo" required></label>
    <div class="linha"><button class="btn perigo">Estornar</button><button type="button" class="btn" id="cancela">Cancelar</button></div></form>`);
  $('#cancela', el).onclick = fecharModal;
  $('#f', el).onsubmit = (e) => { e.preventDefault(); tenta(async () => {
    await api('cancelarAjusteMenina', { id, motivo: form(e.target).motivo });
    fecharModal();
    aviso('Lançamento estornado.');
    if (depois) depois();
  }); };
}

async function modalMeninasRemovidas() {
  const lista = await api('listarMeninasArquivadas');
  const el = abrirModal(`<h2>Meninas removidas</h2>
    <p class="rotulo">Saíram da lista, mas o cadastro e o histórico estão guardados.</p>
    <table><tr><th>Código</th><th>Nome</th><th>CPF</th><th>Removida em</th><th></th></tr>
    ${lista.map((m) => `<tr><td>${esc(m.codigo)}</td><td>${esc(m.nome)}</td><td>${esc(m.cpf || '')}</td><td>${dataHora(m.excluida_em)}</td>
      <td class="d"><button class="btn peq" data-h="${m.id}">Histórico</button> <button class="btn peq" data-r="${m.id}">Restaurar</button></td></tr>`).join('') || '<tr><td colspan="5" class="rotulo">Nenhuma.</td></tr>'}
    </table>
    <div class="linha" style="margin-top:10px"><button type="button" class="btn" id="cancela">Fechar</button></div>`);
  $('#cancela', el).onclick = fecharModal;
  $$('[data-h]', el).forEach((b) => (b.onclick = () => { fecharModal(); estado.historicoId = Number(b.dataset.h); telaMeninas(); }));
  $$('[data-r]', el).forEach((b) => (b.onclick = () => tenta(async () => {
    await api('restaurarMenina', { id: Number(b.dataset.r) });
    fecharModal();
    aviso('Menina de volta na lista. Se ela usa o painel do celular, cadastre uma senha nova em Editar.');
    telaMeninas();
  })));
}

// Histórico detalhado: o que aconteceu em cada dia, com PG, comissões, quartos, pagamentos, dívidas e acertos.
const TIPO_HIST = { pg: 'PG (programa)', comissao: 'Comissão de bebida', quarto: 'Quarto', saida: 'Saída', pagamento: 'Pagamento a ela', divida: 'Dívida', consumo: 'Consumo', recebido: 'Ela pagou à casa', credito: 'Crédito', acerto: 'Acerto' };
function diaBR(d) {
  const [a, m, dd] = d.split('-');
  const sem = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'][new Date(Number(a), Number(m) - 1, Number(dd)).getDay()];
  return `${dd}/${m}/${a} (${sem})`;
}
function saldoTxt(v) {
  return v < 0 ? `<span class="negativo">deve ${brl(-v)}</span>` : brl(v);
}
async function telaHistoricoMenina(meninaId) {
  const ini = new Date();
  ini.setDate(ini.getDate() - 30);
  const per = estado.historicoPeriodo || { de: hojeISO(ini), ate: hojeISO() };
  const de = new Date(per.de + 'T00:00:00');
  const ate = new Date(per.ate + 'T00:00:00');
  ate.setDate(ate.getDate() + 1);
  const h = await api('historicoMenina', { menina_id: meninaId, de: de.toISOString(), ate: ate.toISOString() });
  const t = h.totais;
  const dona = ehDona();
  const valorLinha = (l) => (l.tipo === 'quarto' || l.tipo === 'saida' ? '<span class="rotulo">da casa</span>' : (l.valor < 0 ? `<span class="negativo">−${brl(-l.valor)}</span>` : brl(l.valor)));
  $('#tela').innerHTML = `
    <div class="linha entre">
      <div class="linha"><button class="btn" id="voltar">← Voltar</button><h1 style="margin:0">Histórico de ${esc(h.menina.nome)}</h1>
        <span class="rotulo">${esc(h.menina.codigo || '')}${h.menina.excluida ? ' · removida da lista' : ''}</span></div>
      <button class="btn" id="imprimir">Imprimir resumo</button>
    </div>
    <form id="f-per" class="cartao linha" style="margin:14px 0">
      <label>De<input type="date" name="de" value="${per.de}"></label>
      <label>Até<input type="date" name="ate" value="${per.ate}"></label>
      <button class="btn primario">Ver</button>
    </form>
    <div class="grade g4">
      ${cartao(`PG (${t.qtd_pg} programa${t.qtd_pg === 1 ? '' : 's'})`, brl(t.pg), `<div class="rotulo">Cobrado do cliente: ${brl(t.pg_cliente)}</div>`)}
      ${cartao('Comissões de bebida', brl(t.comissao))}
      ${cartao('Quartos / saídas', `${t.quartos} / ${t.saidas}`, `<div class="rotulo">Valor da casa: ${brl(t.quarto_valor)}</div>`)}
      ${cartao('Pago a ela no período', brl(t.pago))}
      ${cartao('Consumos e dívidas', brl(t.consumos + t.dividas), t.recebido ? `<div class="rotulo">Ela pagou à casa: ${brl(t.recebido)}</div>` : '')}
      ${cartao('Acertos e créditos', brl(t.acertos + t.creditos))}
      ${cartao('Saldo antes do período', saldoTxt(h.saldo_anterior))}
      ${cartao('Saldo hoje', saldoTxt(h.geral.saldo), '<div class="rotulo">Positivo = a casa deve a ela</div>')}
    </div>
    <div class="cartao" style="margin-top:14px"><h2>Resumo por dia</h2><table>
      <tr><th>Dia</th><th class="d">PG</th><th class="d">Parte dela</th><th class="d">Comissões</th><th class="d">Quartos/saídas</th><th class="d">Consumo/dívidas</th><th class="d">Pago</th><th class="d">Acertos</th><th class="d">Saldo no fim do dia</th></tr>
      ${h.dias.map((d) => `<tr><td><a href="#" data-dia="${d.dia}" style="color:inherit">${diaBR(d.dia)}</a></td><td class="d">${d.qtd_pg}</td><td class="d">${brl(d.pg)}</td><td class="d">${brl(d.comissao)}</td>
        <td class="d">${d.quartos + d.saidas}</td><td class="d">${d.dividas + d.consumos ? brl(d.dividas + d.consumos) : '—'}${d.recebido ? `<div class="rotulo">pagou ${brl(d.recebido)}</div>` : ''}</td><td class="d">${d.pago ? brl(d.pago) : '—'}</td>
        <td class="d">${d.acertos + d.creditos ? brl(d.acertos + d.creditos) : '—'}</td><td class="d"><b>${saldoTxt(d.saldo_acumulado)}</b></td></tr>`).join('') || '<tr><td colspan="9" class="rotulo">Nada neste período.</td></tr>'}
    </table></div>
    ${h.pendentes.length ? `<div class="cartao" style="margin-top:14px"><h2>Em comanda ainda aberta (cliente ainda não pagou)</h2>
      <p class="rotulo">Entra no saldo dela quando a comanda for fechada.</p><table>
      <tr><th>Horário</th><th>Tipo</th><th>Descrição</th><th>Comanda</th><th class="d">Valor a receber</th></tr>
      ${h.pendentes.map((l) => `<tr><td>${dataHora(l.criado_em)}</td><td>${TIPO_HIST[l.tipo] || l.tipo}</td><td>${esc(l.descricao)}</td><td>${esc(l.comanda_numero)}</td><td class="d">${brl(l.valor)}</td></tr>`).join('')}
    </table></div>` : ''}
    ${h.dias.slice().reverse().map((d) => `<div class="cartao" style="margin-top:14px" id="dia-${d.dia}"><h2>${diaBR(d.dia)}</h2><table>
      <tr><th>Horário</th><th>Tipo</th><th>Descrição</th><th>Comanda</th><th class="d">Cobrado</th><th>Responsável</th><th class="d">Saldo dela</th><th></th></tr>
      ${d.linhas.map((l) => `<tr ${l.cancelado ? 'style="text-decoration:line-through;opacity:.6"' : ''}><td>${hora(l.criado_em)}</td><td>${TIPO_HIST[l.tipo] || l.tipo}</td>
        <td>${esc(l.descricao)}${l.cancelamento ? ` <span class="rotulo">(estornado por ${esc(l.cancelamento.por || '')} em ${dataHora(l.cancelamento.em)}: ${esc(l.cancelamento.motivo || '')})</span>` : ''}</td><td>${esc(l.comanda_numero || '')}</td>
        <td class="d">${l.valor_venda ? brl(l.valor_venda) : ''}</td><td>${esc(l.responsavel || '')}</td><td class="d">${valorLinha(l)}</td>
        <td class="d">${dona && l.origem === 'ajuste' && !l.cancelado ? `<button class="btn peq" data-desfaz="${l.id}">Estornar</button>` : ''}</td></tr>`).join('')}
    </table></div>`).join('')}`;
  $('#voltar').onclick = () => { estado.historicoId = null; estado.historicoPeriodo = null; telaMeninas(); };
  $('#f-per').onsubmit = (e) => { e.preventDefault(); estado.historicoPeriodo = form(e.target); telaMeninas(); };
  $$('[data-dia]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const x = document.getElementById('dia-' + a.dataset.dia); if (x) x.scrollIntoView(); }));
  $$('[data-desfaz]').forEach((b) => (b.onclick = () => modalEstornarAjuste(Number(b.dataset.desfaz), telaMeninas)));
  $('#imprimir').onclick = () => tenta(() => imprimirHtml(`${cabecalhoImpressao()}
    <div class="c"><b>${esc(h.menina.nome)}</b>${h.menina.codigo ? ' · ' + esc(h.menina.codigo) : ''}<br>Histórico de ${per.de.split('-').reverse().join('/')} a ${per.ate.split('-').reverse().join('/')}</div><hr>
    <table><tr><td>Saldo anterior</td><td class="d">${h.saldo_anterior < 0 ? '-' : ''}${brl(Math.abs(h.saldo_anterior))}</td></tr></table><hr>
    ${h.dias.map((d) => `<div><b>${diaBR(d.dia)}</b></div><table>
      ${d.qtd_pg ? `<tr><td>PG (${d.qtd_pg})</td><td class="d">${brl(d.pg)}</td></tr>` : ''}
      ${d.comissao ? `<tr><td>Comissões</td><td class="d">${brl(d.comissao)}</td></tr>` : ''}
      ${d.dividas + d.consumos ? `<tr><td>Consumo/dívidas</td><td class="d">-${brl(d.dividas + d.consumos)}</td></tr>` : ''}
      ${d.recebido ? `<tr><td>Pagou à casa</td><td class="d">${brl(d.recebido)}</td></tr>` : ''}
      ${d.pago ? `<tr><td>Pago</td><td class="d">-${brl(d.pago)}</td></tr>` : ''}
      ${d.acertos + d.creditos ? `<tr><td>Acertos</td><td class="d">${brl(d.acertos + d.creditos)}</td></tr>` : ''}
      <tr><td>Saldo</td><td class="d"><b>${d.saldo_acumulado < 0 ? '-' : ''}${brl(Math.abs(d.saldo_acumulado))}</b></td></tr></table>`).join('<hr>')}
    <hr><div>Impresso em ${new Date().toLocaleString('pt-BR')}</div>`));
}

async function telaExtratoMenina(meninaId, caixaId) {
  const caixas = await api('listarCaixas');
  const cid = caixaId || (caixas[0] && caixas[0].id);
  if (!cid) {
    $('#tela').innerHTML = '<h1>Relatório da menina</h1><p class="rotulo">Ainda não há expedientes.</p>';
    return;
  }
  const e = await api('extratoMenina', { menina_id: meninaId, caixa_id: cid });
  const fechado = e.caixa && e.caixa.status !== 'aberto';
  const dona = ehDona();
  // A gerente estorna só consumo e dívida do caixa aberto; a dona, qualquer lançamento.
  const podeEstornar = (a) => !a.cancelado && (dona || (!fechado && ['consumo', 'divida'].includes(a.tipo)));
  const ref = { id: e.menina.id, nome: e.menina.nome, codigo: e.menina.codigo, geral: e.geral };
  const f = e.filipeta;
  $('#tela').innerHTML = `
    <div class="linha entre">
      <div class="linha"><button class="btn" id="voltar">← Voltar</button><h1 style="margin:0">${esc(e.menina.nome)}</h1><span class="rotulo">${esc(e.menina.codigo || '')}</span></div>
      <div class="linha">
        <button class="btn primario" id="x-consumo">+ Lançar consumo</button>
        ${e.geral.saldo < 0 ? '<button class="btn" id="x-receber">Receber pagamento</button>' : ''}
        <label>Expediente<select id="sel-caixa">${caixas.map((c) => `<option value="${c.id}" ${c.id === cid ? 'selected' : ''}>#${c.id} · ${dataHora(c.aberto_em)}${c.status === 'aberto' ? ' (aberto)' : ''}</option>`).join('')}</select></label>
      </div>
    </div>
    <div class="grade g4" style="margin-top:14px">
      ${cartao('Entrou na noite', brl(e.resumo.total), `<div class="rotulo">PG (${e.resumo.qtd_pg}) ${brl(e.resumo.pg)} · comissões ${brl(e.resumo.comissao)}</div>`)}
      ${cartao('Débitos da noite', e.resumo.debitos ? `<span class="negativo">${brl(e.resumo.debitos)}</span>` : brl(0), `<div class="rotulo">Consumo e dívidas lançados${e.resumo.recebido ? ` · ela pagou ${brl(e.resumo.recebido)}` : ''}</div>`)}
      ${cartao('Saldo da noite', saldoTxt(e.resumo.saldo), e.resumo.pago ? `<div class="rotulo">Já descontado o pago nesta noite: ${brl(e.resumo.pago)}</div>` : '')}
      ${cartao(e.geral.saldo < 0 ? 'Devendo à casa (geral)' : 'Saldo geral a receber', e.geral.saldo < 0 ? `<span class="negativo">${brl(-e.geral.saldo)}</span>` : brl(e.geral.saldo), `<div class="rotulo">Todas as noites, já descontado o que foi pago</div>`)}
    </div>
    <div class="cartao" style="margin-top:14px">
      <div class="linha entre"><h2 style="margin:0">Lançamentos em ordem de horário</h2>
        <div class="linha">
          ${fechado ? '<button class="btn" id="imp-fil">Imprimir (opcional)</button>' : ''}
          ${f && f.status !== 'entregue' ? '<button class="btn" id="entregar">Marcar como entregue</button>' : ''}
        </div></div>
      <table style="margin-top:8px">
        <tr><th>Horário</th><th>Tipo</th><th>Descrição</th><th>Pagamento</th><th>Responsável</th><th class="d">Valor a receber</th><th></th></tr>
        ${e.lancamentos.map((l) => `<tr><td>${hora(l.criado_em)}</td><td>${l.tipo === 'pg' ? 'PG' : 'Comissão de bebida'}</td><td>${esc(l.descricao)} <span class="rotulo">· comanda ${esc(l.comanda_numero)} · op #${l.id}</span></td>
          <td>${(l.formas || '').split(',').filter(Boolean).map((x) => FORMAS[x]).join(' + ')}</td><td>${esc(l.responsavel || '')}</td><td class="d">${brl(l.valor_menina)}</td><td></td></tr>`).join('')}
        ${!e.lancamentos.length && !e.pagamentos.length && !(e.ajustes || []).length ? '<tr><td colspan="7" class="rotulo">Nenhum lançamento neste expediente.</td></tr>' : ''}
        ${e.pagamentos.map((p) => `<tr><td>${hora(p.criado_em)}</td><td>Pagamento</td><td>${esc(p.descricao)} ${p.forma !== 'dinheiro' ? '<span class="rotulo">(outro meio)</span>' : ''}</td><td></td><td>${esc(p.responsavel || '')}</td><td class="d negativo">−${brl(p.valor)}</td><td></td></tr>`).join('')}
        ${(e.ajustes || []).map((a) => `<tr ${a.cancelado ? 'style="text-decoration:line-through;opacity:.6"' : ''}><td>${hora(a.criado_em)}</td><td>${TIPO_HIST[a.tipo] || a.tipo}</td>
          <td>${esc(a.descricao)}${a.cancelado ? ` <span class="rotulo">(estornado por ${esc(a.cancelado_por_nome || '')} em ${dataHora(a.cancelado_em)}: ${esc(a.cancel_motivo || '')})</span>` : ''}</td>
          <td>${a.forma ? FORMAS[a.forma] || '' : ''}</td><td>${esc(a.responsavel || '')}</td><td class="d ${a.valor < 0 ? 'negativo' : ''}">${a.valor < 0 ? '−' : '+'}${brl(Math.abs(a.valor))}</td>
          <td class="d">${podeEstornar(a) ? `<button class="btn peq" data-estorno="${a.id}">Estornar</button>` : ''}</td></tr>`).join('')}
      </table>
      ${f ? `<p class="rotulo" style="margin-top:10px">Filipeta: ${f.status === 'entregue'
        ? `entregue em ${dataHora(f.entregue_em)} por ${esc(f.entregue_por_nome || '')}${f.ciencia ? ', com ciência da menina' : ''}`
        : 'pendente de entrega'}${f.impressoes ? ` · impressa ${f.impressoes}x (última ${dataHora(f.impressa_em)})` : ''}</p>` : ''}
    </div>`;
  $('#voltar').onclick = () => { estado.meninaId = null; estado.meninaCaixa = null; telaMeninas(); };
  $('#x-consumo').onclick = () => modalConsumoMenina(ref, telaMeninas);
  const xr = $('#x-receber');
  if (xr) xr.onclick = () => modalReceberMenina(ref, telaMeninas);
  $$('[data-estorno]').forEach((b) => (b.onclick = () => modalEstornarAjuste(Number(b.dataset.estorno), telaMeninas)));
  $('#sel-caixa').onchange = (ev) => { estado.meninaCaixa = Number(ev.target.value); telaMeninas(); };
  const imp = $('#imp-fil');
  if (imp) imp.onclick = () => tenta(async () => {
    const atual = await api('marcarFilipetaImpressa', { caixa_id: cid, menina_id: meninaId });
    await imprimirFilipeta(atual);
    telaMeninas();
  });
  const ent = $('#entregar');
  if (ent) ent.onclick = () => {
    const m = abrirModal(`<h2>Entregar filipeta de ${esc(e.menina.nome)}</h2>
      <form id="f" class="grade">
        <p>Total da noite: <b>${brl(e.resumo.total)}</b></p>
        <label class="check"><input type="checkbox" name="ciencia" checked> A menina conferiu e está ciente dos valores</label>
        <label>Observação<input name="obs"></label>
        <div class="linha"><button class="btn primario">Confirmar entrega</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', m).onclick = fecharModal;
    $('#f', m).onsubmit = (ev) => {
      ev.preventDefault();
      tenta(async () => {
        const d = form(ev.target);
        await api('entregarFilipeta', { caixa_id: cid, menina_id: meninaId, ciencia: d.ciencia, obs: d.obs });
        fecharModal();
        aviso('Filipeta entregue.');
        telaMeninas();
      });
    };
  };
}

function imprimirFilipeta(e) {
  const dataExp = e.caixa ? new Date(e.caixa.aberto_em).toLocaleDateString('pt-BR') : '';
  return imprimirHtml(`${cabecalhoImpressao()}
    <div class="c"><b>${esc(e.menina.nome)}</b>${e.menina.codigo ? ' · ' + esc(e.menina.codigo) : ''}<br>Expediente de ${dataExp}</div><hr>
    <table>${e.lancamentos.map((l) => `<tr><td>${hora(l.criado_em)}</td><td>${l.tipo === 'pg' ? 'PG' : 'Comissão bebida'}</td><td class="d">${brl(l.valor_menina)}</td></tr>`).join('')}</table><hr>
    <table>
      <tr><td>Total de PG (${e.resumo.qtd_pg})</td><td class="d">${brl(e.resumo.pg)}</td></tr>
      <tr><td>Total de comissões</td><td class="d">${brl(e.resumo.comissao)}</td></tr>
      <tr><td><b>TOTAL A RECEBER</b></td><td class="d"><b>${brl(e.resumo.total)}</b></td></tr>
      ${e.resumo.debitos ? `<tr><td>Consumo/dívidas</td><td class="d">-${brl(e.resumo.debitos)}</td></tr>` : ''}
      ${e.resumo.recebido ? `<tr><td>Pagou à casa</td><td class="d">${brl(e.resumo.recebido)}</td></tr>` : ''}
      ${e.resumo.pago ? `<tr><td>Já pago</td><td class="d">-${brl(e.resumo.pago)}</td></tr>` : ''}
      ${e.resumo.pago || e.resumo.ajustes ? `<tr><td><b>SALDO</b></td><td class="d"><b>${e.resumo.saldo < 0 ? '-' : ''}${brl(Math.abs(e.resumo.saldo))}</b></td></tr>` : ''}
    </table><hr>
    <div>Impresso em ${new Date().toLocaleString('pt-BR')}</div><br>
    <div>Assinatura: ______________________</div>`);
}

// ---------- produtos ----------
async function telaProdutos() {
  const lista = await api('listarProdutos', { todos: true });
  $('#tela').innerHTML = `
    <div class="linha entre"><h1>Produtos do bar</h1><button class="btn primario" id="novo">+ Cadastrar</button></div>
    <div class="cartao"><table><tr><th>Produto</th><th>Categoria</th><th class="d">Preço</th><th class="d">Comissão</th><th class="d">Estoque</th><th>Situação</th><th></th></tr>
      ${lista.map((p) => `<tr><td>${esc(p.nome)}</td><td>${esc(p.categoria)}</td><td class="d">${brl(p.preco)}</td><td class="d">${p.comissao ? brl(p.comissao) : '—'}</td><td class="d">${p.controla_estoque ? p.estoque : '—'}</td>
        <td>${p.ativo ? '<span class="etiqueta ok">ativo</span>' : '<span class="etiqueta">inativo</span>'}</td><td class="d"><button class="btn peq" data-ed="${p.id}">Editar</button></td></tr>`).join('') || '<tr><td colspan="7" class="rotulo">Nenhum produto.</td></tr>'}
    </table><p class="rotulo">Para mudar a quantidade em estoque use a tela Estoque do bar (entrada ou ajuste).</p></div>`;
  const editar = (p = { ativo: 1, preco: 0, estoque: 0, controla_estoque: 1 }) => {
    const el = abrirModal(`<h2>${p.id ? 'Editar' : 'Cadastrar'} produto</h2>
      <form id="f" class="grade">
        <label>Nome<input name="nome" value="${esc(p.nome)}" required></label>
        <div class="grade g2">
          <label>Categoria<input name="categoria" value="${esc(p.categoria)}" placeholder="Cerveja, Destilado…"></label>
          <label>Preço<input name="preco" value="${emReais(p.preco)}" required></label>
        </div>
        <label>Comissão da menina por unidade (deixe 0 se não tiver)<input name="comissao" value="${emReais(p.comissao || 0)}"></label>
        <div class="grade g2">
          <label class="check"><input type="checkbox" name="controla_estoque" ${p.controla_estoque ? 'checked' : ''}> Controlar estoque</label>
          ${p.id ? '' : '<label>Quantidade inicial<input name="estoque" type="number" min="0" value="0"></label>'}
        </div>
        <label class="check"><input type="checkbox" name="ativo" ${p.ativo ? 'checked' : ''}> Ativo</label>
        <div class="linha"><button class="btn primario">Salvar</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', el).onclick = fecharModal;
    $('#f', el).onsubmit = (e) => {
      e.preventDefault();
      tenta(async () => {
        const d = form(e.target);
        await api('salvarProduto', { ...d, id: p.id, preco: paraCentavos(d.preco), comissao: paraCentavos(d.comissao), estoque: Number(d.estoque) || 0 });
        fecharModal();
        telaProdutos();
      });
    };
  };
  $('#novo').onclick = () => editar();
  $$('[data-ed]').forEach((b) => (b.onclick = () => editar(lista.find((p) => p.id === Number(b.dataset.ed)))));
}

// ---------- relatórios ----------
function hojeISO(d = new Date()) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}
function periodo() {
  const d = form($('#f-rel'));
  const de = new Date(d.de + 'T00:00:00').toISOString();
  const fim = new Date(d.ate + 'T00:00:00');
  fim.setDate(fim.getDate() + 1);
  return { de, ate: fim.toISOString() };
}
async function telaRelatorios() {
  const el = $('#tela');
  el.innerHTML = `
    <h1>Relatórios</h1>
    <form id="f-rel" class="cartao linha" style="margin-bottom:14px">
      <label>De<input type="date" name="de" value="${hojeISO()}"></label>
      <label>Até<input type="date" name="ate" value="${hojeISO()}"></label>
      <button class="btn primario">Gerar</button>
      <span class="rotulo">Conta as comandas fechadas no período.</span>
    </form>
    <div id="rel"></div>`;
  const gerar = async () => {
    const p = periodo();
    const r = await api('relatorio', p);
    const perc = ehDona() ? await api('relatorioPorcentagens', p) : null;
    $('#rel').innerHTML = `
      <div class="grade g2" style="align-items:start">
        <div class="cartao"><h2>Faturamento do estabelecimento</h2><table>
          <tr><td>BAR</td><td class="d">${brl(r.bar)}</td></tr><tr><td>QUARTO/SAÍDA</td><td class="d">${brl(r.quarto)}</td></tr>
          ${r.taxa ? `<tr><td>Taxa de serviço</td><td class="d">${brl(r.taxa)}</td></tr>` : ''}
          ${r.acrescimo ? `<tr><td>Acréscimo Pix/cartão</td><td class="d">${brl(r.acrescimo)}</td></tr>` : ''}
          <tr><td><b>TOTAL DA CASA</b></td><td class="d"><b>${brl(r.casa)}</b></td></tr></table>
          <h3 style="margin-top:12px">Valores das meninas</h3><table>
          <tr><td>PG</td><td class="d">${brl(r.pg)}</td></tr><tr><td>Comissões de bebidas</td><td class="d">${brl(r.meninasTotal.comissao)}</td></tr></table>
          <p class="rotulo">${r.comandas} comanda(s) · recebido no balcão (casa + PG): ${brl(r.total)}</p></div>
        <div class="cartao"><h2>Formas de pagamento</h2><table>
          <tr><td>Cartão (débito + crédito)</td><td class="d">${brl(r.cartao)}</td></tr>
          <tr><td class="rotulo">  Débito</td><td class="d rotulo">${brl(r.debito)}</td></tr>
          <tr><td class="rotulo">  Crédito</td><td class="d rotulo">${brl(r.credito)}</td></tr>
          ${pixAtivo() || r.pix ? `<tr><td>Pix</td><td class="d">${brl(r.pix)}</td></tr>` : ''}
          ${r.dinheiro != null ? `<tr><td>Dinheiro</td><td class="d">${brl(r.dinheiro)}</td></tr><tr><td><b>TOTAL (casa + PG)</b></td><td class="d"><b>${brl(r.cartao + r.pix + r.dinheiro)}</b></td></tr>` : ''}
        </table></div>
        ${r.gerente ? `<div class="cartao"><h2>Comissão do gerente</h2><table>
          <tr><td>BAR</td><td class="d">${brl(r.bar)}</td></tr>
          <tr><td>− Comissões das meninas</td><td class="d">${brl(r.gerente.comissoes_meninas)}</td></tr>
          <tr><td>Base do BAR</td><td class="d">${brl(r.gerente.base_bar)}</td></tr>
          <tr><td>Comissão do BAR (${r.gerente.perc_bar}%)</td><td class="d">${brl(r.gerente.comissao_bar)}</td></tr>
          <tr><td>Comissão do QUARTO/SAÍDA (${r.gerente.perc_quarto}%)</td><td class="d">${brl(r.gerente.comissao_quarto)}</td></tr>
          <tr><td><b>TOTAL DO GERENTE</b></td><td class="d"><b>${brl(r.gerente.total)}</b></td></tr></table>
          <p class="rotulo">PG não entra na comissão do gerente.</p></div>` : ''}
        <div class="cartao"><h2>Bar: produtos vendidos</h2><table><tr><th>Produto</th><th class="d">Qtd</th><th class="d">Total</th></tr>
          ${r.produtos.map((p) => `<tr><td>${esc(p.descricao)}</td><td class="d">${p.qtd}</td><td class="d">${brl(p.total)}</td></tr>`).join('')}</table></div>
        <div class="cartao"><h2>QUARTO/SAÍDA</h2><table><tr><th>Tipo</th><th class="d">Operações</th><th class="d">Total</th></tr>
          <tr><td>QUARTO (no estabelecimento)</td><td class="d">${r.quartoSaida.quarto.qtd}</td><td class="d">${brl(r.quartoSaida.quarto.total)}</td></tr>
          <tr><td>SAÍDA (para a rua)</td><td class="d">${r.quartoSaida.saida.qtd}</td><td class="d">${brl(r.quartoSaida.saida.total)}</td></tr></table>
          <h3 style="margin-top:12px">Quartos por número</h3><table><tr><th>Quarto</th><th class="d">Usos</th><th class="d">Total</th></tr>
          ${r.quartos.map((q) => `<tr><td>${esc(q.nome)}</td><td class="d">${q.qtd}</td><td class="d">${brl(q.total)}</td></tr>`).join('')}</table></div>
        <div class="cartao"><h2>Meninas</h2><table><tr><th>Menina</th><th class="d">PG</th><th class="d">Valor PG</th><th class="d">Comissões</th><th class="d">Total</th><th class="d">Quartos</th><th class="d">Saídas</th></tr>
          ${r.meninas.map((m) => `<tr><td>${esc(m.nome)}</td><td class="d">${m.qtd_pg}</td><td class="d">${brl(m.pg)}</td><td class="d">${brl(m.comissao)}</td><td class="d">${brl(m.total)}</td><td class="d">${m.qtd_quarto}</td><td class="d">${m.qtd_saida}</td></tr>`).join('')}
          <tr><td><b>Total a pagar</b></td><td></td><td class="d">${brl(r.meninasTotal.pg)}</td><td class="d">${brl(r.meninasTotal.comissao)}</td><td class="d"><b>${brl(r.meninasTotal.total)}</b></td><td></td><td></td></tr>
          <tr><td colspan="4">Pago às meninas no período</td><td class="d">${brl(r.meninasTotal.pago)}</td></tr></table></div>
        <div class="cartao"><h2>Retiradas por categoria</h2><table><tr><th>Categoria</th><th class="d">Qtd</th><th class="d">Total</th></tr>
          ${r.retiradas.map((x) => `<tr><td>${esc(x.categoria)}</td><td class="d">${x.qtd}</td><td class="d">${brl(x.total)}</td></tr>`).join('')}</table></div>
        ${perc ? `<div class="cartao"><h2>Porcentagens (somente consulta)</h2>
          <p class="rotulo">Registradas à parte. Não entram no caixa e não descontam nada dos valores recebidos.</p>
          <table><tr><th>Categoria</th><th>Forma</th><th class="d">%</th><th class="d">Recebido</th><th class="d">Porcentagem</th></tr>
          ${perc.linhas.map((l) => `<tr><td>${CATS[l.categoria]}</td><td>${FORMAS[l.forma]}</td><td class="d">${l.perc}%</td><td class="d">${brl(l.valor)}</td><td class="d">${brl(l.porcentagem)}</td></tr>`).join('')}
          <tr><td colspan="4"><b>Total</b></td><td class="d"><b>${brl(perc.total)}</b></td></tr></table></div>` : ''}
      </div>`;
  };
  $('#f-rel').onsubmit = (e) => { e.preventDefault(); tenta(gerar); };
  tenta(gerar);
}

// ---------- comissão do gerente ----------
async function telaGerente() {
  const [gerentes, painelSis] = await Promise.all([api('listarGerentes'), window.caixa.painelSistemaInfo()]);
  const el = $('#tela');
  if (!gerentes.length) {
    el.innerHTML = '<h1>Comissão do gerente</h1>' + cartaoPainelSistema(painelSis) + '<div class="cartao"><p class="rotulo">Nenhum usuário com perfil Gerente. Cadastre em Usuários.</p></div>';
    ligarCartaoPainelSistema(painelSis);
    return;
  }
  const inicioMes = new Date(); inicioMes.setDate(1);
  el.innerHTML = `
    <h1>Comissão do gerente</h1>
    ${cartaoPainelSistema(painelSis)}
    <form id="f-rel" class="cartao linha" style="margin-bottom:14px">
      ${ehDona() ? `<label>Gerente<select name="gerente_id">${gerentes.map((g) => `<option value="${g.id}">${esc(g.nome)}</option>`).join('')}</select></label>` : ''}
      <label>De<input type="date" name="de" value="${hojeISO(inicioMes)}"></label>
      <label>Até<input type="date" name="ate" value="${hojeISO()}"></label>
      <button class="btn primario">Calcular</button>
    </form>
    <div id="res"></div>`;
  ligarCartaoPainelSistema(painelSis);
  const calcular = async () => {
    const f = form($('#f-rel'));
    const r = await api('comissaoGerente', { ...periodo(), gerente_id: f.gerente_id ? Number(f.gerente_id) : null });
    const p = r.periodo;
    $('#res').innerHTML = `
      <div class="grade g4">
        ${cartao(`Comissão do BAR (${r.config.perc_bar}%)`, brl(p.comissao_bar), `<div class="rotulo">Base ${brl(p.base_bar)} = BAR ${brl(p.bar)} − comissões das meninas ${brl(p.comissoes_meninas)}</div>`)}
        ${cartao(`Comissão do QUARTO/SAÍDA (${r.config.perc_quarto}%)`, brl(p.comissao_quarto), `<div class="rotulo">Sobre QUARTO/SAÍDA ${brl(p.quarto)}</div>`)}
        ${cartao('Total no período', brl(p.total), '<div class="rotulo">PG não entra</div>')}
        ${cartao('Pendente (todas as datas)', brl(r.geral.pendente), `<div class="rotulo">Gerado ${brl(r.geral.gerado)} · Pago ${brl(r.geral.pago)}</div>`)}
      </div>
      ${ehDona() ? '<div class="linha" style="margin:14px 0"><button class="btn primario" id="pagar-g">Registrar pagamento ao gerente</button></div>' : ''}
      <div class="grade g2" style="align-items:start;margin-top:14px">
        <div class="cartao"><h2>Por expediente</h2><table>
          <tr><th>Expediente</th><th class="d">Base BAR</th><th class="d">QUARTO/SAÍDA</th><th class="d">Comissão</th></tr>
          ${r.caixas.map((c) => `<tr><td>#${c.id} · ${dataHora(c.aberto_em)}</td><td class="d">${brl(c.base_bar)}</td><td class="d">${brl(c.quarto)}</td><td class="d">${brl(c.total)}</td></tr>`).join('') || '<tr><td colspan="4" class="rotulo">Nenhum expediente no período.</td></tr>'}
        </table></div>
        <div class="cartao"><h2>Pagamentos</h2><table>
          <tr><th>Data</th><th>Forma</th><th>Obs.</th><th class="d">Valor</th></tr>
          ${r.pagamentos.map((x) => `<tr><td>${dataHora(x.criado_em)}</td><td>${x.forma === 'dinheiro' ? 'Dinheiro da gaveta' : 'Outro meio'}</td><td>${esc(x.obs)}</td><td class="d">${brl(x.valor)}</td></tr>`).join('') || '<tr><td colspan="4" class="rotulo">Nenhum pagamento.</td></tr>'}
        </table></div>
      </div>
      <p class="rotulo">A porcentagem usada é a que está nas Configurações agora.</p>`;
    const b = $('#pagar-g');
    if (b) b.onclick = () => {
      const m = abrirModal(`<h2>Pagar ${esc(r.gerente.nome)}</h2>
        <form id="f" class="grade">
          <p>Pendente: <b>${brl(r.geral.pendente)}</b></p>
          <label>Valor<input name="valor" value="${emReais(Math.max(0, r.geral.pendente))}" required></label>
          <label>Como foi pago<select name="forma"><option value="outro">Outro meio (não sai da gaveta)</option><option value="dinheiro">Dinheiro da gaveta (precisa de caixa aberto)</option></select></label>
          <label>Observação<input name="obs"></label>
          <div class="linha"><button class="btn primario">Registrar</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
        </form>`);
      $('#cancela', m).onclick = fecharModal;
      $('#f', m).onsubmit = (ev) => {
        ev.preventDefault();
        tenta(async () => {
          const d = form(ev.target);
          await api('pagarGerente', { gerente_id: r.gerente.id, valor: paraCentavos(d.valor), forma: d.forma, obs: d.obs });
          fecharModal();
          aviso('Pagamento registrado.');
          calcular();
        });
      };
    };
  };
  $('#f-rel').onsubmit = (e) => { e.preventDefault(); tenta(calcular); };
  tenta(calcular);
}

// ---------- auditoria ----------
async function telaAuditoria() {
  const lista = await api('auditoria', { limite: 500 });
  $('#tela').innerHTML = `
    <h1>Auditoria</h1>
    <p class="rotulo">Tudo o que foi feito no sistema, por quem e quando. Este histórico não pode ser apagado pelo sistema.</p>
    <div class="cartao"><table><tr><th>Data</th><th>Usuário</th><th>Ação</th><th>Detalhes</th><th>Motivo</th></tr>
      ${lista.map((a) => `<tr><td style="white-space:nowrap">${dataHora(a.criado_em)}</td><td>${esc(a.usuario_nome)}</td><td>${esc(a.acao.replace(/_/g, ' '))}${a.entidade_id ? ' #' + a.entidade_id : ''}</td>
        <td><code style="font-size:12px;word-break:break-all">${esc(a.detalhes || '')}</code></td><td>${esc(a.motivo || '')}</td></tr>`).join('')}
    </table></div>`;
}

// ---------- configurações ----------
async function telaConfig() {
  const [c, painelSis] = await Promise.all([api('configuracao'), window.caixa.painelSistemaInfo()]);
  estado.config = c;
  let logo = c.empresa_logo;
  $('#tela').innerHTML = `
    <h1>Configurações</h1>
    ${cartaoPainelSistema(painelSis)}
    <form id="f-cfg" class="grade g2" style="align-items:start">
      <div class="cartao grade">
        <h2>Empresa</h2>
        <label>Nome da empresa<input name="empresa_nome" value="${esc(c.empresa_nome)}" required></label>
        <label>CNPJ / endereço (sai nos comprovantes)<input name="empresa_doc" value="${esc(c.empresa_doc)}"></label>
        <div class="linha"><div id="logo-prev" style="width:140px;height:80px;display:grid;place-items:center;border:1px dashed var(--borda);border-radius:8px"></div>
          <div class="grade"><button type="button" class="btn" id="logo-escolher">Escolher logotipo</button><button type="button" class="btn peq perigo" id="logo-tirar">Remover</button></div></div>
      </div>
      <div class="cartao grade">
        <h2>Porcentagens por forma de pagamento</h2>
        <p class="rotulo">Valem para tudo o que foi pago (bebida, quarto e PG). Ficam guardadas à parte para consulta no relatório de porcentagens.</p>
        <div class="grade g2">
          ${c.pix_ativo === '1' ? `<label>Pix (%)<input name="perc_pix" value="${esc(c.perc_pix)}"></label>` : ''}
          <label>Débito (%)<input name="perc_debito" value="${esc(c.perc_debito)}"></label>
          <label>Crédito (%)<input name="perc_credito" value="${esc(c.perc_credito)}"></label>
          <label>Dinheiro (%)<input name="perc_dinheiro" value="${esc(c.perc_dinheiro)}"></label>
        </div>
        <h3 style="margin:8px 0 0">Cobrar essa porcentagem do cliente?</h3>
        <label class="check"><input type="radio" name="acr_modo" value="desligado" ${!['cliente', 'relatorio'].includes(c.acr_modo) ? 'checked' : ''}> Não cobrar (só registro, como antes)</label>
        <label class="check"><input type="radio" name="acr_modo" value="cliente" ${c.acr_modo === 'cliente' ? 'checked' : ''}> Cobrar do cliente e NÃO mostrar no relatório</label>
        <label class="check"><input type="radio" name="acr_modo" value="relatorio" ${c.acr_modo === 'relatorio' ? 'checked' : ''}> Cobrar do cliente e mostrar no relatório (entra no faturamento da casa)</label>
        <p class="rotulo">Quando cobra, a comanda é paga numa forma só e a porcentagem da forma escolhida é somada ao total, em cima da comanda inteira (com taxa de serviço, se tiver). Ex.: comanda de R$ 100 no crédito com 30% = R$ 130. Aparece na comanda e no comprovante impresso. Em "não mostrar no relatório", o dinheiro entra no caixa, mas fica fora do faturamento e dos relatórios.</p>
      </div>
      <div class="cartao grade">
        <h2>Taxa de serviço (porcentagem do cliente)</h2>
        <p class="rotulo">Valor a mais cobrado do cliente quando fecha a comanda. Aparece na comanda e no comprovante.</p>
        <label class="check"><input type="radio" name="taxa_modo" value="desligada" ${!['cliente', 'relatorio'].includes(c.taxa_modo) ? 'checked' : ''}> Não cobrar</label>
        <label class="check"><input type="radio" name="taxa_modo" value="cliente" ${c.taxa_modo === 'cliente' ? 'checked' : ''}> Cobrar e mostrar só para o cliente (não entra no relatório nem no lucro)</label>
        <label class="check"><input type="radio" name="taxa_modo" value="relatorio" ${c.taxa_modo === 'relatorio' ? 'checked' : ''}> Cobrar e lançar no relatório e no lucro da casa</label>
        <div class="grade g2">
          <label>Porcentagem (%)<input name="taxa_perc" value="${esc(c.taxa_perc)}"></label>
          <label>Cobrar sobre
            <select name="taxa_base">
              <option value="tudo" ${!['bar', 'casa'].includes(c.taxa_base) ? 'selected' : ''}>A comanda inteira</option>
              <option value="casa" ${c.taxa_base === 'casa' ? 'selected' : ''}>BAR + QUARTO/SAÍDA (sem PG)</option>
              <option value="bar" ${c.taxa_base === 'bar' ? 'selected' : ''}>Só o BAR</option>
            </select></label>
        </div>
        <p class="rotulo">Na opção "só para o cliente", o dinheiro da taxa entra no caixa (conta no dinheiro esperado), mas fica fora do faturamento e dos relatórios.</p>
      </div>
      <div class="cartao grade">
        <h2>PG</h2>
        <label>Parte da menina em cada PG
          <select name="pg_modo">
            <option value="percentual" ${c.pg_modo !== 'fixo' ? 'selected' : ''}>Porcentagem do valor do PG</option>
            <option value="fixo" ${c.pg_modo === 'fixo' ? 'selected' : ''}>Valor fixo por PG</option>
          </select></label>
        <label>Valor (% ou R$, conforme a opção acima)<input name="pg_valor_menina" value="${c.pg_modo === 'fixo' ? emReais(c.pg_valor_menina) : esc(c.pg_valor_menina)}"></label>
        <label class="check"><input type="checkbox" name="pix_ativo" ${c.pix_ativo === '1' ? 'checked' : ''}> Aceitar Pix como forma de pagamento</label>
      </div>
      <div class="cartao grade">
        <h2>Comissão do gerente</h2>
        <p class="rotulo">Sobre o BAR já sem as comissões das meninas, e sobre QUARTO/SAÍDA. Nunca sobre PG.</p>
        <label class="check"><input type="checkbox" name="com_gerente_bebida_ativa" ${c.com_gerente_bebida_ativa === '1' ? 'checked' : ''}> Pagar comissão de bebida (sobre o BAR) à gerente</label>
        <div class="grade g2">
          <label>Sobre o BAR (%)<input name="com_gerente_bar" value="${esc(c.com_gerente_bar)}"></label>
          <label>Sobre QUARTO/SAÍDA (%)<input name="com_gerente_quarto" value="${esc(c.com_gerente_quarto)}"></label>
        </div>
        <p class="rotulo">A comissão sobre o BAR só é paga quando a caixa acima está marcada.</p>
      </div>
      <div class="cartao grade">
        <h2>Painel das meninas</h2>
        <label class="check"><input type="checkbox" name="painel_ativo" ${c.painel_ativo === '1' ? 'checked' : ''}> Ligar o painel no Wi-Fi da casa</label>
        <label>Porta<input name="painel_porta" value="${esc(c.painel_porta)}"></label>
        <p class="rotulo">Na primeira vez o Windows pode pedir para liberar o acesso à rede: clique em Permitir.</p>
      </div>
      <div class="cartao grade">
        <h2>Quarto / Saída</h2>
        <label>Valor sugerido do quarto (pode mudar na hora; vazio para não sugerir)<input name="quarto_valor_padrao" value="${Number(c.quarto_valor_padrao) ? emReais(c.quarto_valor_padrao) : ''}"></label>
        <label>Tempos para escolher no lançamento (minutos, separados por vírgula)<input name="tempo_opcoes" value="${esc(c.tempo_opcoes)}" placeholder="30, 60"></label>
        <label>Avisar quantos minutos antes de acabar<input name="tempo_aviso_min" type="number" min="1" max="60" value="${esc(c.tempo_aviso_min)}"></label>
        <label class="check"><input type="checkbox" name="programa_antes" ${c.programa_antes !== '0' ? 'checked' : ''}> Permitir pagar o programa antes (PG + quarto/saída na hora; a bebida fica para o fechamento)</label>
      </div>
      <div class="cartao grade">
        <h2>Impressora</h2>
        <label>Impressora
          <select name="impressora_nome" id="sel-impressora"><option value="">Impressora padrão do Windows</option>${c.impressora_nome ? `<option value="${esc(c.impressora_nome)}" selected>${esc(c.impressora_nome)}</option>` : ''}</select></label>
        <label>Largura do papel
          <select name="impressora_largura">
            <option value="80" ${c.impressora_largura !== '58' ? 'selected' : ''}>80 mm (térmica larga)</option>
            <option value="58" ${c.impressora_largura === '58' ? 'selected' : ''}>58 mm (térmica pequena)</option>
          </select></label>
        <label class="check"><input type="checkbox" name="impressora_silenciosa" ${c.impressora_silenciosa !== '0' ? 'checked' : ''}> Imprimir direto, sem abrir a janela de impressão</label>
        <div class="linha"><button type="button" class="btn" id="teste-impressao">Imprimir teste</button><button type="button" class="btn peq" id="atualizar-impressoras">Atualizar lista</button></div>
        <p class="rotulo">Instale antes o driver da impressora térmica no Windows. Use "Imprimir teste" para conferir e depois salve as configurações.</p>
      </div>
      <div class="cartao grade" id="cartao-licenca">
        <h2>Licença</h2>
        <p class="rotulo">Carregando…</p>
      </div>
      <div class="cartao grade" id="cartao-atualizacao"></div>
      <div class="cartao grade">
        <h2>Dados</h2>
        <button type="button" class="btn" id="backup">Fazer backup dos dados</button>
        <p class="rotulo">Salve o backup num pendrive com frequência.</p>
      </div>
      <div class="linha"><button class="btn primario grande">Salvar configurações</button></div>
    </form>`;
  const prev = () => ($('#logo-prev').innerHTML = logo ? `<img src="${esc(logo)}" style="max-width:130px;max-height:70px">` : '<span class="rotulo">sem logo</span>');
  prev();
  $('#logo-escolher').onclick = async () => {
    const r = await window.caixa.escolherLogo();
    if (!r) return;
    if (r.erro) return aviso(r.erro, 'erro');
    logo = r.dataUrl;
    prev();
  };
  $('#logo-tirar').onclick = () => { logo = ''; prev(); };
  $('#backup').onclick = async () => {
    const r = await window.caixa.backup();
    if (!r) return;
    if (r.erro) return aviso(r.erro, 'erro');
    aviso('Backup salvo em ' + r.arquivo);
  };
  const carregarImpressoras = async () => {
    const sel = $('#sel-impressora');
    const atual = sel.value;
    const lista = (await window.caixa.listarImpressoras()) || [];
    const nomes = new Set(lista.map((p) => p.name));
    sel.innerHTML = `<option value="">Impressora padrão do Windows</option>
      ${lista.map((p) => `<option value="${esc(p.name)}" ${p.name === atual ? 'selected' : ''}>${esc(p.displayName)}${p.isDefault ? ' (padrão)' : ''}</option>`).join('')}
      ${atual && !nomes.has(atual) ? `<option value="${esc(atual)}" selected>${esc(atual)} (não encontrada)</option>` : ''}`;
  };
  carregarImpressoras();
  $('#atualizar-impressoras').onclick = carregarImpressoras;
  $('#teste-impressao').onclick = () => tenta(async () => {
    const d = form($('#f-cfg'));
    const antes = estado.config;
    estado.config = { ...antes, impressora_nome: d.impressora_nome, impressora_largura: d.impressora_largura, impressora_silenciosa: d.impressora_silenciosa ? '1' : '0' };
    try {
      const r = await imprimirHtml(`${cabecalhoImpressao()}<div class="c"><b>TESTE DE IMPRESSÃO</b></div>
        <div class="c">Papel ${larguraPapel()} mm · ${dataHora(new Date().toISOString())}</div><hr>
        <table><tr><td>1x Cerveja</td><td class="d">R$ 15,00</td></tr><tr><td><b>TOTAL</b></td><td class="d"><b>R$ 15,00</b></td></tr></table><hr>
        <div class="c">${codigoBarrasSvg('123', larguraPapel() === 58 ? 46 : 68)}</div><div class="c">Se o leitor ler este código (123), está tudo certo.</div>`);
      if (r && r.ok) aviso('Teste enviado para a impressora.');
    } finally {
      estado.config = antes;
    }
  });
  desenharCardAtualizacao($('#cartao-atualizacao'));
  ligarCartaoPainelSistema(painelSis);
  window.caixa.licenca().then((st) => {
    estado.licenca = st;
    const fmt = (d) => d.split('-').reverse().join('/');
    $('#cartao-licenca').innerHTML = `<h2>Licença</h2>
      <p>${st.ativo ? '<span class="etiqueta ok">ativada</span>' : '<span class="etiqueta erro">inativa</span>'} ${esc(st.tipo_nome || '')}
        ${st.validade ? ` · vale até <b>${fmt(st.validade)}</b> (${st.dias_restantes} dia(s))` : ' · sem prazo'}</p>
      ${st.ativado_em ? `<p class="rotulo">Ativada em ${dataHora(st.ativado_em)}</p>` : ''}
      ${st.em_tolerancia ? `<p class="etiqueta alerta">Plano vencido — faltam ${st.dias_tolerancia} dia(s) para bloquear</p>` : ''}
      <label>Código desta máquina<input value="${esc(st.codigo_maquina)}" readonly style="font-family:Consolas,monospace"></label>
      ${st.tipo === 'mensal' ? '<button type="button" class="btn primario" id="renovar-lic" style="margin-right:8px">Renovar plano mensal (Pix)</button>' : ''}
      <button type="button" class="btn" id="trocar-lic">Trocar ativação (colar código)</button>`;
    const btnRen = $('#renovar-lic'); if (btnRen) btnRen.onclick = () => modalRenovacao(st);
    $('#trocar-lic').onclick = () => {
      const el = abrirModal(`<h2>Trocar ativação</h2>
        <form id="f-lic" class="grade">
          <p class="rotulo">Cole o código de ativação novo que o responsável pelo sistema enviou para a máquina <b>${esc(st.codigo_maquina)}</b>.</p>
          <textarea name="codigo" rows="3" required style="font-family:Consolas,monospace;word-break:break-all"></textarea>
          <div class="linha"><button class="btn primario">Ativar</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
        </form>`);
      $('#cancela', el).onclick = fecharModal;
      $('#f-lic', el).onsubmit = async (ev) => {
        ev.preventDefault();
        const r = await window.caixa.ativarLicenca(form(ev.target).codigo);
        if (r.erro) return aviso(r.erro, 'erro');
        estado.licenca = r;
        fecharModal();
        aviso('Licença atualizada.');
        render();
      };
    };
  });
  $('#f-cfg').onsubmit = (e) => {
    e.preventDefault();
    tenta(async () => {
      const d = form(e.target);
      for (const k of ['perc_pix', 'perc_debito', 'perc_credito', 'perc_dinheiro', 'com_gerente_bar', 'com_gerente_quarto', 'taxa_perc']) if (k in d) d[k] = Number(String(d[k]).replace(',', '.'));
      d.quarto_valor_padrao = paraCentavos(d.quarto_valor_padrao);
      d.pg_valor_menina = d.pg_modo === 'fixo' ? paraCentavos(d.pg_valor_menina) : Number(String(d.pg_valor_menina).replace(',', '.'));
      d.empresa_logo = logo;
      estado.config = await api('salvarConfiguracao', d);
      const p = await window.caixa.painelReiniciar();
      aviso(p.erro ? 'Configurações salvas, mas o painel não ligou: ' + p.erro : 'Configurações salvas.', p.erro ? 'erro' : 'ok');
      render();
    });
  };
}

// ---------- usuários ----------
async function telaUsuarios() {
  const lista = await api('listarUsuarios');
  $('#tela').innerHTML = `
    <div class="linha entre"><h1>Usuários</h1><button class="btn primario" id="novo">+ Cadastrar</button></div>
    <div class="cartao"><table><tr><th>Nome</th><th>Login</th><th>Perfil</th><th>Situação</th><th></th></tr>
      ${lista.map((u) => `<tr><td>${esc(u.nome)}</td><td>${esc(u.login)}</td><td>${u.perfil === 'admin' ? 'Dona (administradora)' : 'Gerente'}</td>
        <td>${u.ativo ? '<span class="etiqueta ok">ativo</span>' : '<span class="etiqueta">inativo</span>'}</td><td class="d"><button class="btn peq" data-ed="${u.id}">Editar</button></td></tr>`).join('')}
    </table></div>`;
  const editar = (u = { ativo: 1, perfil: 'gerente' }) => {
    const el = abrirModal(`<h2>${u.id ? 'Editar' : 'Cadastrar'} usuário</h2>
      <form id="f" class="grade">
        <label>Nome<input name="nome" value="${esc(u.nome)}" required></label>
        <label>Login<input name="login" value="${esc(u.login)}" required></label>
        <label>${u.id ? 'Nova senha (deixe vazio para manter)' : 'Senha'}<input name="senha" type="password" ${u.id ? '' : 'required'}></label>
        <label>Perfil<select name="perfil"><option value="gerente" ${u.perfil !== 'admin' ? 'selected' : ''}>Gerente</option><option value="admin" ${u.perfil === 'admin' ? 'selected' : ''}>Dona (administradora)</option></select></label>
        <label class="check"><input type="checkbox" name="ativo" ${u.ativo ? 'checked' : ''}> Ativo</label>
        <div class="linha"><button class="btn primario">Salvar</button><button type="button" class="btn" id="cancela">Cancelar</button></div>
      </form>`);
    $('#cancela', el).onclick = fecharModal;
    $('#f', el).onsubmit = (e) => { e.preventDefault(); tenta(async () => { await api('salvarUsuario', { ...form(e.target), id: u.id }); fecharModal(); telaUsuarios(); }); };
  };
  $('#novo').onclick = () => editar();
  $$('[data-ed]').forEach((b) => (b.onclick = () => editar(lista.find((u) => u.id === Number(b.dataset.ed)))));
}

// ---------- senha ----------
function telaSenha() {
  $('#tela').innerHTML = `
    <h1>Minha senha</h1>
    <form id="f-senha" class="cartao grade" style="max-width:380px">
      <label>Senha atual<input name="atual" type="password" required></label>
      <label>Nova senha<input name="nova" type="password" required></label>
      <button class="btn primario">Trocar senha</button>
    </form>`;
  $('#f-senha').onsubmit = (e) => {
    e.preventDefault();
    tenta(async () => { await api('trocarSenha', form(e.target)); aviso('Senha alterada.'); e.target.reset(); });
  };
}

// ---------- atualização online ----------
const atual = { estado: null, versao: '', porcento: 0 };
function textoAtualizacao() {
  switch (atual.estado) {
    case 'disponivel': return `Atualização disponível (versão ${esc(atual.versao)}).`;
    case 'baixando': return `Baixando atualização… ${atual.porcento}%`;
    case 'pronta': return `Atualização ${esc(atual.versao)} pronta para instalar.`;
    case 'erro': return 'Não foi possível verificar a atualização (sem internet?).';
    case 'verificando': return 'Verificando atualização…';
    case 'atual': return 'O sistema já está na versão mais nova.';
    default: return '';
  }
}
function barraAtualizacao() {
  const b = $('#barra-atualizacao');
  if (!b) return;
  const mostra = atual.estado === 'disponivel' || atual.estado === 'baixando' || atual.estado === 'pronta';
  b.innerHTML = mostra ? `<span>⬆️ ${textoAtualizacao()}</span>
    ${atual.estado === 'disponivel' ? '<button class="btn peq" id="ba-baixar">Baixar</button>' : ''}
    ${atual.estado === 'pronta' ? '<button class="btn peq primario" id="ba-instalar">Instalar e reiniciar</button>' : ''}
    <button class="btn peq" id="ba-fechar">✕</button>` : '';
  b.classList.toggle('escondido', !mostra);
  const bx = $('#ba-baixar'); if (bx) bx.onclick = () => window.caixa.baixarAtualizacao();
  const bi = $('#ba-instalar'); if (bi) bi.onclick = instalarAtualizacao;
  const bf = $('#ba-fechar'); if (bf) bf.onclick = () => b.classList.add('escondido');
}
async function instalarAtualizacao() {
  const cx = await api('caixaAtual').catch(() => null);
  if (cx && cx.status === 'aberto') {
    return aviso('Feche o caixa antes de atualizar. A instalação reinicia o programa.', 'erro');
  }
  const el = abrirModal(`<h2>Instalar atualização</h2>
    <p>O programa vai fechar e instalar a versão <b>${esc(atual.versao)}</b>, e abrir de novo.</p>
    <p class="rotulo">Seus dados (caixa, meninas, histórico) e a ativação são mantidos.</p>
    <div class="linha"><button class="btn primario" id="ok">Instalar e reiniciar agora</button><button class="btn" id="cancela">Agora não</button></div>`);
  $('#cancela', el).onclick = fecharModal;
  $('#ok', el).onclick = async () => { await window.caixa.instalarAtualizacao(); };
}
window.caixa.aoAtualizar((d) => {
  atual.estado = d.estado;
  if (d.versao) atual.versao = d.versao;
  if (typeof d.porcento === 'number') atual.porcento = d.porcento;
  if (d.estado === 'disponivel') aviso(`Saiu uma atualização (versão ${d.versao}). Veja a barra no alto ou as Configurações.`);
  if (d.estado === 'pronta') aviso('Atualização baixada. Clique em "Instalar e reiniciar".');
  barraAtualizacao();
  const card = $('#cartao-atualizacao');
  if (card) desenharCardAtualizacao(card);
});
function desenharCardAtualizacao(card) {
  const emAndamento = atual.estado === 'baixando';
  card.innerHTML = `<h2>Atualização do sistema</h2>
    <p>Versão instalada: <b id="versao-app">…</b></p>
    <p class="rotulo">${esc(textoAtualizacao() || 'O programa se atualiza sozinho pela internet quando você publica uma versão nova. Sem internet, ele continua funcionando normalmente.')}</p>
    <div class="linha">
      <button type="button" class="btn" id="ca-verificar" ${emAndamento ? 'disabled' : ''}>Verificar agora</button>
      ${atual.estado === 'disponivel' ? '<button type="button" class="btn primario" id="ca-baixar">Baixar atualização</button>' : ''}
      ${atual.estado === 'pronta' ? '<button type="button" class="btn primario" id="ca-instalar">Instalar e reiniciar</button>' : ''}
    </div>`;
  window.caixa.versaoApp().then((v) => { const e = $('#versao-app'); if (e) e.textContent = v; });
  const v = $('#ca-verificar', card); if (v) v.onclick = async () => { const r = await window.caixa.verificarAtualizacao(); if (!r.ok) aviso(r.motivo === 'desenvolvimento' ? 'A verificação só funciona no programa instalado.' : 'Atualização indisponível agora.', 'erro'); else aviso('Verificando…'); };
  const b = $('#ca-baixar', card); if (b) b.onclick = () => window.caixa.baixarAtualizacao();
  const i = $('#ca-instalar', card); if (i) i.onclick = instalarAtualizacao;
}

// ---------- ativação (licença) ----------
const MOTIVO_LIC = {
  sem_licenca: 'Este computador ainda não foi ativado.',
  invalida: 'A ativação guardada não vale para este computador (o computador ou a placa de rede pode ter mudado).',
  expirada: 'A licença venceu.',
  relogio: 'A data do computador está atrasada em relação ao último uso. Corrija a data e a hora do Windows.',
};
function telaAtivacao(st, msg = '') {
  estado.usuario = null;
  const vencida = st.motivo === 'expirada' ? ` Venceu em ${st.validade.split('-').reverse().join('/')}.` : '';
  $('#app').innerHTML = `
    <div class="login"><form class="cartao" id="f-ativar" style="width:480px">
      <div class="marca"><strong>Caixa Boate</strong></div>
      <h2>Ativação do sistema</h2>
      <p class="rotulo">${esc(MOTIVO_LIC[st.motivo] || '')}${vencida} Para ativar, mande o código abaixo para o responsável pelo sistema e digite o código de ativação que ele te enviar.</p>
      <label>Código desta máquina
        <div class="linha" style="flex-wrap:nowrap"><input id="cod-maq" value="${esc(st.codigo_maquina)}" readonly style="flex:1;min-width:0;font-size:19px;font-family:Consolas,monospace;text-align:center">
        <button type="button" class="btn" id="copiar">Copiar</button></div></label>
      <label>Código de ativação<textarea name="codigo" rows="3" required placeholder="Cole aqui o código de ativação" style="font-family:Consolas,monospace;word-break:break-all"></textarea></label>
      <div class="erro-ativ" id="erro-ativ">${esc(msg)}</div>
      <button class="btn primario grande">Ativar</button>
    </form></div>`;
  $('#copiar').onclick = () => { $('#cod-maq').select(); document.execCommand('copy'); aviso('Código copiado.'); };
  $('#f-ativar').onsubmit = async (e) => {
    e.preventDefault();
    const r = await window.caixa.ativarLicenca(form(e.target).codigo);
    if (r.ativo) {
      estado.licenca = r;
      aviso(`Sistema ativado${r.validade ? ' até ' + r.validade.split('-').reverse().join('/') : ''}.`);
      telaLogin();
    } else {
      $('#erro-ativ').textContent = r.erro || MOTIVO_LIC[r.motivo] || 'Não foi possível ativar.';
    }
  };
}
// ---------- renovação do plano mensal (aviso com Pix, de dentro do programa) ----------
function modalRenovacao(st) {
  let timer = null;
  const parar = () => { if (timer) { clearInterval(timer); timer = null; } };
  const dias = st.dias_tolerancia != null ? st.dias_tolerancia : st.dias_restantes;
  const vencida = st.em_tolerancia;
  const titulo = vencida ? 'Plano mensal vencido' : 'Seu plano mensal está vencendo';
  const linha = vencida
    ? (st.ultimo_dia
        ? '<b style="color:#c0392b">Hoje é o último dia.</b> Se o pagamento não for feito, o sistema será bloqueado. Pague agora para continuar usando.'
        : `Venceu em <b>${st.validade ? st.validade.split('-').reverse().join('/') : ''}</b>. Você ainda pode usar por mais <b>${dias} dia(s)</b>. Depois disso, sem o pagamento, o sistema é bloqueado.`)
    : `Vence em <b>${dias} dia(s)</b>. Renove para não ter interrupção.`;

  const c = abrirModal(`
    <div style="max-width:420px">
      <h2 style="margin-top:0">${titulo}</h2>
      <p class="rotulo">${linha}</p>
      <div id="ren-passo1">
        <button class="btn primario grande" id="ren-pagar" style="width:100%">Renovar agora com Pix</button>
        <button class="btn" id="ren-depois" style="width:100%;margin-top:8px">Agora não</button>
      </div>
      <div id="ren-passo2" class="escondido" style="text-align:center">
        <p class="rotulo" id="ren-valor"></p>
        <img id="ren-qr" alt="QR Code Pix" style="width:220px;height:220px;background:#fff;border-radius:10px;padding:8px" class="escondido">
        <div id="ren-copia" class="escondido" style="word-break:break-all;background:#f3f3f3;border:1px solid #ddd;border-radius:8px;padding:8px;font-family:Consolas,monospace;font-size:11px;margin-top:8px"></div>
        <p class="rotulo" id="ren-status" style="margin-top:10px">Abra o app do seu banco, escolha Pix e leia o QR Code. A renovação aparece aqui sozinha.</p>
        <button class="btn" id="ren-cancelar" style="margin-top:6px">Fechar</button>
      </div>
      <div class="erro-ativ" id="ren-erro" style="margin-top:8px"></div>
    </div>`);

  const fechar = () => { parar(); fecharModal(); };
  $('#ren-depois').onclick = async () => { try { await window.caixa.fecharAvisoRenovacao(); } catch {} fechar(); };
  $('#ren-cancelar').onclick = async () => { try { await window.caixa.fecharAvisoRenovacao(); } catch {} fechar(); };

  $('#ren-pagar').onclick = async () => {
    $('#ren-erro').textContent = ''; $('#ren-pagar').disabled = true; $('#ren-pagar').textContent = 'Gerando o Pix…';
    const r = await window.caixa.renovarIniciar();
    if (!r.ok) { $('#ren-erro').textContent = r.erro; $('#ren-pagar').disabled = false; $('#ren-pagar').textContent = 'Tentar de novo'; return; }
    $('#ren-passo1').classList.add('escondido');
    $('#ren-passo2').classList.remove('escondido');
    $('#ren-valor').innerHTML = 'Valor: <b>' + (r.valor_texto || '') + '</b>' + (r.simulado ? ' <span class="rotulo">(modo de teste — aprova sozinho)</span>' : '');
    if (r.qr_code_base64) { $('#ren-qr').src = 'data:image/png;base64,' + r.qr_code_base64; $('#ren-qr').classList.remove('escondido'); }
    if (r.qr_code && r.qr_code !== 'SIMULACAO-SEM-MERCADO-PAGO') { $('#ren-copia').textContent = r.qr_code; $('#ren-copia').classList.remove('escondido'); }
    const checar = async () => {
      const s = await window.caixa.renovarChecar(r.venda_id);
      if (s.ok && s.status === 'aprovado') {
        parar();
        estado.licenca = s.licenca;
        $('#ren-passo2').innerHTML = '<h2 style="color:#2e7d32">Renovado! 🎉</h2><p class="rotulo">Seu plano foi renovado' + (s.licenca && s.licenca.validade ? ' até <b>' + s.licenca.validade.split('-').reverse().join('/') + '</b>' : '') + '. Pode continuar trabalhando.</p><button class="btn primario" id="ren-ok" style="width:100%">Fechar</button>';
        $('#ren-ok').onclick = fechar;
      } else if (s.ok && s.status === 'recusado') {
        parar(); $('#ren-status').innerHTML = '<span style="color:#c0392b">Pagamento não aprovado. Feche e tente de novo.</span>';
      }
    };
    timer = setInterval(() => { checar().catch(() => {}); }, 4000); checar().catch(() => {});
  };
}

async function iniciarApp() {
  const st = await window.caixa.licenca();
  if (!st.ativo) return telaAtivacao(st);
  estado.licenca = st;
  telaLogin();
  if (st.aviso_renovar) modalRenovacao(st);
}
window.caixa.aoMudarLicenca((st) => { estado.licenca = st; if (!st.ativo) telaAtivacao(st); });

const TELAS = {
  comandas: () => tenta(telaComandas),
  caixa: () => tenta(telaCaixa),
  estoque: () => tenta(telaEstoque),
  conferencia: () => tenta(telaConferencia),
  relatorios: () => tenta(telaRelatorios),
  meninas: () => tenta(telaMeninas),
  gerente: () => tenta(telaGerente),
  produtos: () => tenta(telaProdutos),
  auditoria: () => tenta(telaAuditoria),
  config: () => tenta(telaConfig),
  usuarios: () => tenta(telaUsuarios),
  senha: () => telaSenha(),
};

iniciarApp();
