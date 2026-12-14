// Testes das regras de negócio (rodam sem abrir a janela): npm test
const assert = require('assert');
const { Database } = require('../src/db');
const { Api, hashSenha } = require('../src/api');

let falhas = 0;
async function teste(nome, fn) {
  try {
    await fn();
    console.log('ok  -', nome);
  } catch (e) {
    falhas++;
    console.log('ERRO -', nome);
    console.log(e);
  }
}

// Procura recursivamente qualquer chave proibida para a gerente.
function semCamposDaDona(obj, caminho = '') {
  const proibidas = ['dona', 'esperado', 'esperado_fechamento', 'diferenca', 'dinheiro', 'conferido_valor', 'perc_registro', 'valor_porcentagem', 'porCategoria'];
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assert.ok(!proibidas.includes(k), `a gerente recebeu o campo "${caminho}${k}"`);
      semCamposDaDona(v, `${caminho}${k}.`);
    }
  }
}

async function novoSistema() {
  const db = await new Database(null).open();
  const api = new Api(db);
  api.login({ login: 'admin', senha: 'admin' });
  api.salvarUsuario({ nome: 'Gerente', login: 'gerente', senha: '1234', perfil: 'gerente' });
  const cerveja = api.salvarProduto({ nome: 'Cerveja', categoria: 'Bebidas', preco: 1500, estoque: 24, controla_estoque: true });
  const ana = api.salvarMenina({ nome: 'Ana' });
  return { db, api, cerveja, ana };
}

// Conta todas as bebidas pela quantidade do sistema (bate certinho), para poder fechar o caixa.
function contarBebidas(api, mexer = {}) {
  const itens = api.estoqueCaixa().map((l) => ({ produto_id: l.produto_id, contado: mexer[l.produto_id] != null ? mexer[l.produto_id] : l.restante }));
  if (itens.length) api.contarEstoque({ itens });
}

function comoGerente(api) {
  api.logout();
  api.login({ login: 'gerente', senha: '1234' });
}
function comoDona(api) {
  api.logout();
  api.login({ login: 'admin', senha: 'admin' });
}

(async () => {
  await teste('login e permissões básicas', async () => {
    const { api } = await novoSistema();
    comoGerente(api);
    assert.throws(() => api.salvarConfiguracao({ perc_pix: 0 }), /dona/);
    assert.throws(() => api.listarUsuarios(), /dona/);
    assert.throws(() => api.auditoria(), /dona/);
    assert.throws(() => api.relatorioPorcentagens({ de: 'a', ate: 'b' }), /dona/);
    assert.throws(() => api.conferirEnvelope({ caixa_id: 1, valor_conferido: 1 }), /dona/);
    semCamposDaDona(api.configuracao());
  });

  await teste('BAR e QUARTO separados, totais por forma batem com as categorias', async () => {
    const { api, cerveja, ana } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 10000 });

    let c = api.abrirComanda({ numero: '1' });
    api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 4 }); // 60,00 bar
    c = api.adicionarQuarto({ comanda_id: c.id, valor: 15000, menina_id: ana }); // 150,00 quarto
    assert.strictEqual(c.bar, 6000);
    assert.strictEqual(c.quarto, 15000);

    assert.throws(
      () => api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'bar', forma: 'debito', valor: 21000 }] }),
      /somam/
    );
    c = api.fecharComanda({
      comanda_id: c.id,
      recebimentos: [
        { categoria: 'bar', forma: 'dinheiro', valor: 6000 },
        { categoria: 'quarto', forma: 'credito', valor: 10000 },
        { categoria: 'quarto', forma: 'debito', valor: 5000 },
      ],
    });
    assert.strictEqual(c.status, 'fechada');

    const r = api.caixaAtual();
    assert.strictEqual(r.totais.bar, 6000);
    assert.strictEqual(r.totais.quarto, 15000);
    assert.strictEqual(r.totais.total, 21000);
    assert.strictEqual(r.totais.cartao, 15000);
    assert.strictEqual(r.totais.debito, 5000);
    semCamposDaDona(r);

    comoDona(api);
    const d = api.caixaAtual();
    assert.strictEqual(d.totais.dinheiro, 6000);
    assert.strictEqual(d.totais.cartao + d.totais.pix + d.totais.dinheiro, d.totais.bar + d.totais.quarto);
    assert.strictEqual(d.dona.esperado, 10000 + 6000);
  });

  await teste('retiradas exigem motivo e categoria e saem do esperado', async () => {
    const { api } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 20000 });
    assert.throws(() => api.movimento({ tipo: 'retirada', valor: 1000, categoria: 'Música' }), /motivo/);
    assert.throws(() => api.movimento({ tipo: 'retirada', valor: 1000, descricao: 'DJ' }), /categoria/);
    api.movimento({ tipo: 'retirada', valor: 5000, descricao: 'Pagamento do DJ', categoria: 'Música' });
    api.movimento({ tipo: 'suprimento', valor: 2000, descricao: 'Troco extra' });
    const r = api.caixaAtual();
    assert.strictEqual(r.totalRetiradas, 5000);
    assert.strictEqual(r.movimentos[0].usuario_nome, 'Gerente');
    comoDona(api);
    assert.strictEqual(api.caixaAtual().dona.esperado, 20000 - 5000 + 2000);
  });

  await teste('fechamento cego: a gerente nunca recebe esperado nem diferença', async () => {
    const { api, cerveja } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 10000 });
    let c = api.abrirComanda({ numero: '7' });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 2 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'bar', forma: 'dinheiro', valor: 3000 }] });
    api.movimento({ tipo: 'retirada', valor: 1000, descricao: 'Gelo', categoria: 'Pequenas despesas' });

    assert.throws(() => api.fecharCaixa({ valor_contado: 11500, valor_envelope: 11500, envelope_id: 'ENV-01' }), /Conte as bebidas/);
    contarBebidas(api);
    assert.throws(() => api.fecharCaixa({ valor_contado: 1 }), /envelope/);
    const f = api.fecharCaixa({ valor_contado: 11500, valor_envelope: 11500, envelope_id: 'ENV-01' });
    semCamposDaDona(f);
    assert.strictEqual(f.status, 'fechado');
    semCamposDaDona(api.resumoCaixa(f.id));
    semCamposDaDona(api.listarCaixas());
    semCamposDaDona(api.relatorio({ de: '2000-01-01', ate: '2999-01-01' }));
    semCamposDaDona(api.comanda(c.id));

    // Esperado = 100 + 30 - 10 = 120. Contou 115 → falta de 5.
    comoDona(api);
    const d = api.resumoCaixa(f.id);
    assert.strictEqual(d.dona.esperado, 12000);
    assert.strictEqual(d.dona.esperado_no_fechamento, 12000);
    assert.strictEqual(d.dona.diferenca, -500);
    assert.strictEqual(d.dona.status, 'falta');

    const conf = api.conferirEnvelope({ caixa_id: f.id, valor_conferido: 11500, obs: 'Envelope ok' });
    assert.strictEqual(conf.status, 'conferido');
    assert.strictEqual(conf.dona.diferenca_envelope, 0);
    const aud = api.auditoria().map((a) => a.acao);
    assert.ok(aud.includes('fechar_caixa') && aud.includes('conferir_envelope'));
  });

  await teste('sobra e caixa correto', async () => {
    const { api } = await novoSistema();
    api.abrirCaixa({ valor_inicial: 5000 });
    contarBebidas(api);
    let f = api.fecharCaixa({ valor_contado: 5000, envelope_id: 'A' });
    assert.strictEqual(f.dona.status, 'correto');
    api.abrirCaixa({ valor_inicial: 5000 });
    contarBebidas(api);
    f = api.fecharCaixa({ valor_contado: 5300, envelope_id: 'B' });
    assert.strictEqual(f.dona.status, 'sobra');
    assert.strictEqual(f.dona.diferenca, 300);
  });

  await teste('caixa fechado não aceita lançamentos; correções só pela dona e com motivo', async () => {
    const { api, cerveja } = await novoSistema();
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 1 });
    c = api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'bar', forma: 'dinheiro', valor: 1500 }] });
    api.movimento({ tipo: 'retirada', valor: 500, descricao: 'Gelo', categoria: 'Pequenas despesas' });
    contarBebidas(api);
    const f = api.fecharCaixa({ valor_contado: 1000, envelope_id: 'X' });
    assert.throws(() => api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja }), /fechada/);
    assert.throws(() => api.abrirComanda({ numero: '2' }), /Abra o caixa/);
    assert.throws(() => api.movimento({ tipo: 'retirada', valor: 1, descricao: 'x', categoria: 'Outras' }), /Abra o caixa/);

    assert.throws(() => api.corrigirRecebimento({ recebimento_id: c.recebimentos[0].id, forma: 'debito' }), /motivo/);
    api.corrigirRecebimento({ recebimento_id: c.recebimentos[0].id, forma: 'debito', motivo: 'Lançado errado, foi débito' });
    let d = api.resumoCaixa(f.id);
    assert.strictEqual(d.totais.cartao, 1500);
    assert.strictEqual(d.dona.esperado, -500);

    api.corrigirRetirada({ movimento_id: d.movimentos[0].id, cancelar: true, motivo: 'Retirada duplicada' });
    d = api.resumoCaixa(f.id);
    assert.strictEqual(d.dona.esperado, 0);
    assert.strictEqual(d.dona.esperado_no_fechamento, 1000);
    const aud = api.auditoria();
    assert.ok(aud.some((a) => a.acao === 'corrigir_recebimento' && a.motivo));
    assert.ok(aud.some((a) => a.acao === 'corrigir_movimento' && a.motivo === 'Retirada duplicada'));

    comoGerente(api);
    assert.throws(() => api.corrigirRetirada({ movimento_id: 1, cancelar: true, motivo: 'x' }), /dona/);
  });

  await teste('estoque: inicial, entradas, vendidos, restante e contagem', async () => {
    const { api, cerveja } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    api.entradaEstoque({ produto_id: cerveja, qtd: 12, obs: 'Fornecedor' });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 5 });
    c = api.cancelarItem({ item_id: c.itens[0].id });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 3 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'bar', forma: 'debito', valor: 4500 }] });
    let e = api.estoqueCaixa()[0];
    assert.deepStrictEqual(
      { inicial: e.inicial, entradas: e.entradas, vendidos: e.vendidos, restante: e.restante },
      { inicial: 24, entradas: 12, vendidos: 3, restante: 33 }
    );
    assert.strictEqual(api.listarProdutos()[0].estoque, 33);
    e = api.contarEstoque({ itens: [{ produto_id: cerveja, contado: 31 }] })[0];
    assert.strictEqual(e.diferenca, -2);
    assert.throws(() => api.adicionarProduto({ comanda_id: api.abrirComanda({ numero: '2' }).id, produto_id: cerveja, qtd: 99 }), /Estoque insuficiente/);
  });

  await teste('fechar o caixa exige contar as bebidas e confirmar se não bater', async () => {
    const { api, cerveja } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 4 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'bar', forma: 'dinheiro', valor: 6000 }] });
    // Sem contar: não fecha.
    assert.throws(() => api.fecharCaixa({ valor_contado: 6000, envelope_id: 'E1' }), /Conte as bebidas/);
    // Contagem que NÃO bate (restante 20, contou 18): precisa confirmar.
    api.contarEstoque({ itens: [{ produto_id: cerveja, contado: 18 }] });
    assert.throws(() => api.fecharCaixa({ valor_contado: 6000, envelope_id: 'E1' }), /não bateu/);
    const f = api.fecharCaixa({ valor_contado: 6000, envelope_id: 'E1', confirmar_estoque: true });
    assert.strictEqual(f.status, 'fechado');
    // A diferença fica registrada na auditoria.
    comoDona(api);
    const aud = api.auditoria().find((a) => a.acao === 'fechar_caixa');
    assert.ok(JSON.stringify(aud.detalhes).includes('-2'));
  });

  await teste('porcentagens registradas à parte, sem mexer no caixa', async () => {
    const { api } = await novoSistema();
    api.salvarConfiguracao({ perc_pix: 10, perc_debito: 20, perc_credito: 30 });
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarQuarto({ comanda_id: c.id, valor: 20000 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'quarto', forma: 'credito', valor: 20000 }] });
    const r = api.caixaAtual();
    assert.strictEqual(r.totais.credito, 20000); // valor integral
    assert.strictEqual(r.dona.esperado, 0);
    const p = api.relatorioPorcentagens({ de: '2000-01-01', ate: '2999-01-01' });
    assert.strictEqual(p.total, 6000);
    assert.strictEqual(p.linhas[0].categoria, 'quarto');
  });

  await teste('cancelar comanda exige motivo e devolve o estoque', async () => {
    const { api, cerveja } = await novoSistema();
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 2 });
    assert.throws(() => api.cancelarComanda({ comanda_id: c.id }), /motivo/);
    api.cancelarComanda({ comanda_id: c.id, motivo: 'Cliente desistiu' });
    assert.strictEqual(api.listarProdutos()[0].estoque, 24);
  });

  await teste('cadastro da menina: CPF válido, código automático', async () => {
    const { api } = await novoSistema();
    assert.throws(() => api.salvarMenina({ nome: 'Bia', cpf: '123.456.789-00' }), /CPF inválido/);
    const id = api.salvarMenina({ nome: 'Bia', cpf: '52998224725' });
    const bia = api.listarMeninas().find((m) => m.id === id);
    assert.strictEqual(bia.cpf, '529.982.247-25');
    assert.match(bia.codigo, /^M\d{3}$/);
    assert.throws(() => api.salvarMenina({ nome: 'Outra', cpf: '529.982.247-25' }), /Já existe/);
  });

  await teste('Pix ligado por padrão e pode ser desligado pela dona', async () => {
    const { api } = await novoSistema();
    // Pix já vem ligado: aparece nas formas e é aceito no fechamento.
    assert.deepStrictEqual(api.formasAtivas(), ['dinheiro', 'pix', 'debito', 'credito']);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarQuarto({ comanda_id: c.id, valor: 5000, quarto: '3' });
    assert.strictEqual(c.itens[0].quarto_ident, '3');
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'quarto', forma: 'pix', valor: 5000 }] });
    // A dona pode desligar: aí o Pix some das formas e é recusado.
    api.salvarConfiguracao({ pix_ativo: false });
    assert.deepStrictEqual(api.formasAtivas(), ['dinheiro', 'debito', 'credito']);
    let c2 = api.abrirComanda({ numero: '2' });
    c2 = api.adicionarQuarto({ comanda_id: c2.id, valor: 5000, quarto: '4' });
    assert.throws(() => api.fecharComanda({ comanda_id: c2.id, recebimentos: [{ categoria: 'quarto', forma: 'pix', valor: 5000 }] }), /inválida/);
  });

  await teste('PG e comissão: entram na conta da menina sem duplicar o caixa', async () => {
    const { api, cerveja, ana } = await novoSistema();
    api.salvarProduto({ id: cerveja, nome: 'Cerveja', categoria: 'Bebidas', preco: 1500, comissao: 500, controla_estoque: true });
    api.salvarConfiguracao({ pg_modo: 'percentual', pg_valor_menina: 100 });
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 2, menina_id: ana }); // venda 30, comissão 10
    c = api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 10000 });
    c = api.adicionarQuarto({ comanda_id: c.id, valor: 5000, menina_id: ana, quarto: '2' });
    assert.strictEqual(c.bar, 3000);
    assert.strictEqual(c.quarto, 5000); assert.strictEqual(c.pg, 10000); // PG separado do quarto

    // Antes de fechar a comanda, nada conta para a menina
    assert.strictEqual(api.extratoMenina({ menina_id: ana, caixa_id: c.caixa_id }).resumo.total, 0);
    api.fecharComanda({
      comanda_id: c.id,
      recebimentos: [{ categoria: 'bar', forma: 'dinheiro', valor: 3000 }, { categoria: 'quarto', forma: 'credito', valor: 5000 }, { categoria: 'pg', forma: 'credito', valor: 10000 }],
    });
    const cx = api.caixaAtual();
    assert.strictEqual(cx.totais.total, 18000); // recebido no balcão; comissão não foi somada de novo
    assert.strictEqual(cx.totais.casa, 8000); // faturamento da casa = BAR + QUARTO, sem PG
    assert.strictEqual(cx.totais.pg, 10000);
    assert.strictEqual(cx.totais.quarto_locacao, 5000);
    assert.strictEqual(cx.meninas.total, 11000);

    const e = api.extratoMenina({ menina_id: ana, caixa_id: cx.id });
    assert.deepStrictEqual(e.lancamentos.map((l) => l.tipo), ['comissao', 'pg']);
    assert.strictEqual(e.resumo.pg, 10000);
    assert.strictEqual(e.resumo.comissao, 1000);
    assert.strictEqual(e.resumo.total, 11000);
    assert.strictEqual(e.lancamentos[1].formas, 'credito');
    assert.strictEqual(e.lancamentos[0].responsavel, 'Gerente');
  });

  await teste('parte da menina no PG configurável (percentual e fixo)', async () => {
    const { api } = await novoSistema();
    api.salvarConfiguracao({ pg_modo: 'percentual', pg_valor_menina: 60 });
    assert.strictEqual(api.calcularParteMenina(10000), 6000);
    api.salvarConfiguracao({ pg_modo: 'fixo', pg_valor_menina: 8000 });
    assert.strictEqual(api.calcularParteMenina(10000), 8000);
    assert.strictEqual(api.calcularParteMenina(5000), 5000);
  });

  await teste('cancelar item com comissão ou PG tira da conta da menina', async () => {
    const { api, cerveja, ana } = await novoSistema();
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 1, menina_id: ana, comissao: 300 });
    c = api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 10000 });
    c = api.cancelarItem({ item_id: c.itens[1].id });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'bar', forma: 'dinheiro', valor: 1500 }] });
    const e = api.extratoMenina({ menina_id: ana, caixa_id: c.caixa_id });
    assert.strictEqual(e.resumo.total, 300);
  });

  await teste('pagamento à menina: só em dinheiro reduz o esperado; não passa do saldo', async () => {
    const { api, ana } = await novoSistema();
    api.abrirCaixa({ valor_inicial: 10000 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 20000 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 20000 }] });
    assert.throws(() => api.pagarMenina({ menina_id: ana, valor: 25000 }), /maior que o saldo/);
    api.pagarMenina({ menina_id: ana, valor: 15000, forma: 'dinheiro' });
    api.pagarMenina({ menina_id: ana, valor: 5000, forma: 'outro' });
    const cx = api.caixaAtual();
    assert.strictEqual(cx.dona.esperado, 10000 + 20000 - 15000);
    assert.strictEqual(cx.meninas.pago, 20000);
    const e = api.extratoMenina({ menina_id: ana, caixa_id: cx.id });
    assert.strictEqual(e.resumo.saldo, 0);
    assert.strictEqual(e.geral.saldo, 0);
  });

  await teste('filipetas: geradas no fechamento, pendentes até a entrega, ficam para o dia seguinte', async () => {
    const { api, ana } = await novoSistema();
    const bia = api.salvarMenina({ nome: 'Bia' });
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 10000 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'debito', valor: 10000 }] });
    assert.throws(() => api.marcarFilipetaImpressa({ caixa_id: c.caixa_id, menina_id: ana }), /fechado/);
    contarBebidas(api);
    api.fecharCaixa({ valor_contado: 0, envelope_id: 'E1' });

    let pend = api.listarFilipetas({ status: 'pendente' });
    assert.strictEqual(pend.length, 1); // só a Ana teve movimento; Bia não
    assert.strictEqual(pend[0].menina_id, ana);
    assert.strictEqual(pend[0].total, 10000);
    api.marcarFilipetaImpressa({ caixa_id: c.caixa_id, menina_id: ana });

    // Próximo expediente: a filipeta da noite anterior continua pendente
    api.abrirCaixa({ valor_inicial: 0 });
    pend = api.listarFilipetas({ status: 'pendente' });
    assert.strictEqual(pend.length, 1);
    const e = api.entregarFilipeta({ caixa_id: c.caixa_id, menina_id: ana, ciencia: true });
    assert.strictEqual(e.filipeta.status, 'entregue');
    assert.strictEqual(e.filipeta.entregue_por_nome, 'Gerente');
    assert.strictEqual(e.filipeta.impressoes, 1);
    assert.throws(() => api.entregarFilipeta({ caixa_id: c.caixa_id, menina_id: ana }), /já foi entregue/);
    assert.strictEqual(api.listarFilipetas({ status: 'pendente' }).length, 0);
    assert.ok(bia);
  });

  await teste('expediente que passa da meia-noite fica no mesmo caixa', async () => {
    const { db, api, ana } = await novoSistema();
    api.abrirCaixa({ valor_inicial: 0 });
    db.db.run("UPDATE caixas SET aberto_em = '2026-11-23T23:00:00.000Z'");
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 10000 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }] });
    db.db.run("UPDATE menina_lanc SET criado_em = '2026-11-24T02:30:00.000Z'");
    const e = api.extratoMenina({ menina_id: ana, caixa_id: c.caixa_id });
    assert.strictEqual(e.resumo.total, 10000);
  });

  await teste('comissão do gerente: BAR sem as comissões das meninas + QUARTO, nunca PG', async () => {
    const { api, cerveja, ana } = await novoSistema();
    api.salvarProduto({ id: cerveja, nome: 'Cerveja', categoria: 'Bebidas', preco: 10000, comissao: 1000, controla_estoque: true });
    api.salvarConfiguracao({ com_gerente_bar: 10, com_gerente_quarto: 10, com_gerente_bebida_ativa: true });
    const gerente = api.listarGerentes()[0].id;
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 10, menina_id: ana }); // BAR 1000, comissões 100
    c = api.adicionarQuarto({ comanda_id: c.id, valor: 50000 }); // QUARTO 500
    c = api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 80000 }); // PG 800 (fora)
    api.fecharComanda({
      comanda_id: c.id,
      recebimentos: [
        { categoria: 'bar', forma: 'dinheiro', valor: 100000 },
        { categoria: 'quarto', forma: 'debito', valor: 50000 },
        { categoria: 'pg', forma: 'dinheiro', valor: 80000 },
      ],
    });
    const cx = api.caixaAtual();
    assert.strictEqual(cx.totais.casa, 150000);
    assert.strictEqual(cx.totais.pg, 80000);
    assert.strictEqual(cx.totais.total, 230000);

    const g = api.comissaoGerente({});
    assert.strictEqual(g.periodo.base_bar, 90000);
    assert.strictEqual(g.periodo.comissao_bar, 9000);
    assert.strictEqual(g.periodo.comissao_quarto, 5000);
    assert.strictEqual(g.periodo.total, 14000);
    assert.strictEqual(g.geral.pendente, 14000);
    // Comissão de bebida é opcional: a dona desliga e a parte do BAR some; o QUARTO continua.
    comoDona(api);
    api.salvarConfiguracao({ com_gerente_bebida_ativa: false });
    comoGerente(api);
    const g2 = api.comissaoGerente({});
    assert.strictEqual(g2.periodo.comissao_bar, 0);
    assert.strictEqual(g2.periodo.comissao_quarto, 5000);
    assert.strictEqual(g2.periodo.total, 5000);
    comoDona(api);
    api.salvarConfiguracao({ com_gerente_bebida_ativa: true });
    comoGerente(api);
    assert.throws(() => api.pagarGerente({ gerente_id: gerente, valor: 100 }), /dona/);
    assert.throws(() => api.comissaoGerente({ gerente_id: 1 }), /própria/);

    comoDona(api);
    const esperadoAntes = api.caixaAtual().dona.esperado;
    assert.throws(() => api.pagarGerente({ gerente_id: gerente, valor: 20000 }), /maior que o pendente/);
    api.pagarGerente({ gerente_id: gerente, valor: 4000, forma: 'dinheiro' });
    const depois = api.pagarGerente({ gerente_id: gerente, valor: 10000, forma: 'outro' });
    assert.strictEqual(depois.geral.pago, 14000);
    assert.strictEqual(depois.geral.pendente, 0);
    assert.strictEqual(api.caixaAtual().dona.esperado, esperadoAntes - 4000);
    const rel = api.relatorio({ de: '2000-01-01', ate: '2999-01-01' });
    assert.strictEqual(rel.casa, 150000);
    assert.strictEqual(rel.pg, 80000);
    assert.strictEqual(rel.gerente.total, 14000);
  });

  await teste('painel da menina: login próprio e só os dados dela', async () => {
    const { api, ana } = await novoSistema();
    const bia = api.salvarMenina({ nome: 'Bia', cpf: '52998224725', senha_painel: 'bia123' });
    api.salvarMenina({ id: ana, nome: 'Ana', senha_painel: 'ana123' });
    assert.ok(!('senha_hash' in api.listarMeninas()[0]));
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 10000 });
    c = api.adicionarPG({ comanda_id: c.id, menina_id: bia, valor: 20000 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 30000 }] });

    assert.throws(() => api.painelLogin({ login: 'M001', senha: 'errada' }), /incorretos/);
    const codigoAna = api.listarMeninas().find((m) => m.id === ana).codigo;
    const s1 = api.painelLogin({ login: codigoAna.toLowerCase(), senha: 'ana123' });
    assert.strictEqual(s1.id, ana);
    const s2 = api.painelLogin({ login: '529.982.247-25', senha: 'bia123' });
    assert.strictEqual(s2.id, bia);

    const d = api.painelDados(ana);
    assert.strictEqual(d.menina.nome, 'Ana');
    assert.strictEqual(d.atual.resumo.pg, 10000);
    assert.strictEqual(d.saldo.saldo, 10000);
    assert.strictEqual(d.atual.lancamentos.length, 1);
    const texto = JSON.stringify(d);
    assert.ok(!texto.includes('Bia') && !texto.includes('20000') && !texto.includes('esperado') && !texto.includes('cpf'));

    api.salvarMenina({ id: ana, nome: 'Ana', ativo: false });
    assert.throws(() => api.painelLogin({ login: codigoAna, senha: 'ana123' }), /incorretos/);
    assert.throws(() => api.painelDados(ana), /desativado/);
  });

  await teste('banco antigo (primeira versão) é atualizado', async () => {
    const db = await new Database(null).open();
    db.db.run("INSERT INTO usuarios (nome, login, senha_hash, perfil) VALUES ('X','x','a:b','caixa')");
    db.migrar();
    assert.strictEqual(db.get("SELECT perfil FROM usuarios WHERE login='x'").perfil, 'gerente');
  });

  await teste('PG + QUARTO juntos: dois itens ligados, cada um na sua categoria, sem duplicar', async () => {
    const { api, ana } = await novoSistema();
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, quarto: '5', valor_pg: 20000, valor_quarto: 5000 });
    assert.strictEqual(c.pg, 20000);
    assert.strictEqual(c.quarto, 5000);
    assert.strictEqual(c.itens.length, 2);
    // só o quarto, sem menina; só o PG
    c = api.lancarPGQuarto({ comanda_id: c.id, quarto: '6', valor_quarto: 4000 });
    c = api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, valor_pg: 10000 });
    assert.strictEqual(c.pg, 30000);
    assert.strictEqual(c.quarto, 9000);
    assert.throws(() => api.lancarPGQuarto({ comanda_id: c.id, valor_pg: 100 }), /menina/);
    assert.throws(() => api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana }), /valor/);
    // cancelar o PG cancela o quarto lançado junto, e só ele
    c = api.cancelarItem({ item_id: c.itens.find((i) => i.tipo === 'pg').id });
    assert.strictEqual(c.pg, 10000);
    assert.strictEqual(c.quarto, 4000);
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }, { categoria: 'quarto', forma: 'debito', valor: 4000 }] });
    const cx = api.caixaAtual();
    assert.strictEqual(cx.totais.casa, 4000);
    assert.strictEqual(cx.totais.pg, 10000);
    const e = api.extratoMenina({ menina_id: ana, caixa_id: cx.id });
    assert.strictEqual(e.resumo.qtd_pg, 1);
  });

  await teste('QUARTO ou SAÍDA: mesma categoria, contados separadamente, fora do PG', async () => {
    const { api, ana } = await novoSistema();
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, quarto: '2', tipo: 'quarto', valor_pg: 10000, valor_quarto: 5000 });
    c = api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, quarto: '9', tipo: 'saida', valor_pg: 30000, valor_quarto: 20000 });
    assert.throws(() => api.lancarPGQuarto({ comanda_id: c.id, tipo: 'saida', valor_quarto: 100 }), /menina da saída/);
    assert.throws(() => api.lancarPGQuarto({ comanda_id: c.id, tipo: 'motel', valor_quarto: 100 }), /QUARTO ou SAÍDA/);
    const saida = c.itens.find((i) => i.quarto_tipo === 'saida');
    assert.strictEqual(saida.quarto_ident, null);
    assert.match(saida.descricao, /^Saída - /);
    assert.strictEqual(c.quarto, 25000);
    assert.strictEqual(c.pg, 40000);
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 40000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 25000 }] });
    const cx = api.caixaAtual();
    assert.strictEqual(cx.totais.casa, 25000);
    assert.deepStrictEqual(cx.quartoSaida, { quarto: { qtd: 1, total: 5000 }, saida: { qtd: 1, total: 20000 } });
    const r = api.relatorio({ de: '2000-01-01', ate: '2999-01-01' });
    assert.deepStrictEqual(r.quartoSaida, { quarto: { qtd: 1, total: 5000 }, saida: { qtd: 1, total: 20000 } });
    assert.deepStrictEqual(r.quartos.map((q) => q.nome), ['2']);
    assert.strictEqual(r.meninas[0].qtd_quarto, 1);
    assert.strictEqual(r.meninas[0].qtd_saida, 1);
    assert.strictEqual(r.pg, 40000);
  });

  await teste('tempo do quarto/saída: conta, avisa, prorroga e encerra sem mexer nos valores', async () => {
    const { api, ana } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    const antes = Date.now();
    c = api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, quarto: '4', tipo: 'quarto', valor_pg: 10000, valor_quarto: 5000, tempo_min: 30 });
    c = api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, tipo: 'saida', valor_quarto: 20000, tempo_min: 0 });
    assert.throws(() => api.lancarPGQuarto({ comanda_id: c.id, valor_quarto: 100, tempo_min: 5000 }), /Tempo inválido/);
    let a = api.emAndamento();
    assert.strictEqual(a.aviso_min, 5);
    assert.strictEqual(a.lista.length, 1);
    const t = a.lista[0];
    assert.strictEqual(t.quarto_ident, '4');
    const fim = new Date(t.fim_previsto).getTime();
    assert.ok(fim - antes >= 30 * 60000 - 1000 && fim - antes <= 30 * 60000 + 5000);
    a = api.confirmarAvisoTempo({ item_id: t.id, etapa: 'antes' });
    assert.strictEqual(a.lista[0].aviso_confirmado, 'antes');
    a = api.prorrogarTempo({ item_id: t.id, minutos: 15 });
    assert.strictEqual(new Date(a.lista[0].fim_previsto).getTime(), fim + 15 * 60000);
    assert.strictEqual(a.lista[0].aviso_confirmado, null);
    assert.strictEqual(a.lista[0].tempo_min, 45);
    // fechar a comanda não para o tempo: a menina continua no quarto
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 25000 }] });
    assert.strictEqual(api.emAndamento().lista.length, 1);
    a = api.encerrarTempo({ item_id: t.id });
    assert.strictEqual(a.lista.length, 0);
    assert.strictEqual(api.caixaAtual().totais.casa, 25000);
    // a gerente não muda os tempos
    assert.throws(() => api.salvarConfiguracao({ tempo_opcoes: '30' }), /dona|permiss/i);
  });

  await teste('mais tempo com cobrança: lança PG e quarto na comanda (ou numa nova, se já fechada)', async () => {
    const { api, ana } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '7' });
    c = api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, quarto: '1', valor_pg: 10000, valor_quarto: 5000, tempo_min: 60 });
    const t = api.emAndamento().lista[0];
    const fim = new Date(t.fim_previsto).getTime();
    // comanda ainda aberta: entra nela
    let r = api.prorrogarTempo({ item_id: t.id, minutos: 30, valor_quarto: 3000, valor_pg: 6000 });
    assert.strictEqual(r.comandaLancada.id, c.id);
    assert.strictEqual(r.comandaLancada.nova, false);
    assert.strictEqual(new Date(r.lista[0].fim_previsto).getTime(), fim + 30 * 60000);
    assert.strictEqual(r.lista.length, 1); // o tempo a mais não cria outro cronômetro
    c = api.comanda(c.id);
    assert.strictEqual(c.pg, 16000);
    assert.strictEqual(c.quarto, 8000);
    assert.ok(c.itens.some((i) => /mais 30 min/.test(i.descricao) && i.categoria === 'pg'));
    // só o tempo, sem cobrar
    r = api.prorrogarTempo({ item_id: t.id, minutos: 15 });
    assert.strictEqual(r.comandaLancada, null);
    assert.strictEqual(api.comanda(c.id).quarto, 8000);
    // comanda já paga: abre a 7-T
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 16000 }, { categoria: 'quarto', forma: 'credito', valor: 8000 }] });
    r = api.prorrogarTempo({ item_id: t.id, minutos: 30, valor_quarto: 3000 });
    assert.strictEqual(r.comandaLancada.numero, '7-T');
    assert.strictEqual(r.comandaLancada.nova, true);
    const nova = api.comanda(r.comandaLancada.id);
    assert.strictEqual(nova.quarto, 3000);
    assert.strictEqual(nova.pg, 0);
    // PG da menina conta só o que foi lançado (10000 + 6000), sem duplicar
    const e = api.extratoMenina({ menina_id: ana, caixa_id: c.caixa_id });
    assert.strictEqual(e.resumo.pg, 16000);
  });

  await teste('configuração dos tempos: valida minutos e aviso', async () => {
    const { api } = await novoSistema();
    const c = api.salvarConfiguracao({ tempo_opcoes: '60, 30 ,45', tempo_aviso_min: 10 });
    assert.strictEqual(c.tempo_opcoes, '30,45,60');
    assert.strictEqual(c.tempo_aviso_min, '10');
    assert.throws(() => api.salvarConfiguracao({ tempo_opcoes: 'meia hora' }), /Tempos inválidos/);
    assert.throws(() => api.salvarConfiguracao({ tempo_aviso_min: 0 }), /aviso/);
  });

  await teste('licença: ativa só com código assinado para esta máquina; não dá para forjar nem copiar', async () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const licBase = require('../src/licenca');
    // A pasta "gerador" (com a chave privada) não é distribuída e pode não estar aqui; se faltar, pula este teste.
    let gerarReal;
    try { ({ gerar: gerarReal } = require('../gerador/gerar-ativacao')); }
    catch { console.log('   (pulado: pasta "gerador" não está presente — normal no computador do cliente)'); return; }
    // Os testes usam um par de chaves próprio (a chave privada verdadeira só existe no computador do Jhou).
    const parTeste = require('crypto').generateKeyPairSync('ed25519');
    const gerar = (c, tipo, val) => gerarReal(c, tipo, val, parTeste.privateKey);
    const lic = Object.create(licBase);
    lic.ativar = (d, c) => licBase.ativar(d, c, parTeste.publicKey);
    lic.status = (d) => licBase.status(d, parTeste.publicKey);
    lic.conferir = (c, m) => licBase.conferir(c, m, parTeste.publicKey);
    // e a chave embutida no app NÃO aceita ativações feitas com a chave de teste
    assert.throws(() => licBase.conferir(gerar(licBase.codigoMaquina()), licBase.codigoMaquina()), /não confere/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lic-'));
    const maq = lic.codigoMaquina();
    assert.match(maq, /^[2-9A-HJ-NP-Z]{5}(-[2-9A-HJ-NP-Z]{5}){3}$/);
    assert.strictEqual(lic.codigoMaquina(), maq); // estável
    assert.strictEqual(lic.status(dir).ativo, false);
    assert.strictEqual(lic.status(dir).motivo, 'sem_licenca');

    // código de outra máquina não serve aqui
    const outra = 'ABCDE-FGHJK-LMNPQ-RSTUV';
    assert.throws(() => lic.ativar(dir, gerar(outra)), /não confere/);
    // mexer no corpo (ex.: trocar a validade) quebra a assinatura
    const bom = gerar(maq, 'teste', '2099-01-01');
    const [, sig] = bom.split('.');
    const falso = Buffer.from('v1|completa|').toString('base64url') + '.' + sig;
    assert.throws(() => lic.ativar(dir, falso), /não confere/);
    // assinatura feita com outra chave privada não vale
    const crypto = require('crypto');
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const corpo = 'v1|completa|';
    const pirata = Buffer.from(corpo).toString('base64url') + '.' + crypto.sign(null, lic.mensagem(maq, corpo), privateKey).toString('base64url');
    assert.throws(() => lic.ativar(dir, pirata), /não confere/);
    assert.throws(() => lic.ativar(dir, 'lixo'), /incompleto|inválido/);

    // código certo ativa (aceita espaços/quebras de linha coladas)
    let st = lic.ativar(dir, ' ' + bom.slice(0, 40) + '\n' + bom.slice(40) + ' ');
    assert.strictEqual(st.ativo, true);
    assert.strictEqual(st.tipo, 'teste');
    assert.strictEqual(st.validade, '2099-01-01');
    assert.ok(st.dias_restantes > 1000);
    assert.strictEqual(lic.status(dir).ativo, true);

    // arquivo de licença copiado para outra máquina não vale (a assinatura é do código da máquina)
    const salvo = JSON.parse(fs.readFileSync(path.join(dir, 'licenca.json'), 'utf8'));
    assert.throws(() => lic.conferir(salvo.ativacao, outra), /não confere/);
    // editar o arquivo à mão também não vale
    fs.writeFileSync(path.join(dir, 'licenca.json'), JSON.stringify({ ...salvo, ativacao: falso }));
    assert.strictEqual(lic.status(dir).ativo, false);
    assert.strictEqual(lic.status(dir).motivo, 'invalida');

    // licença vencida não ativa
    assert.throws(() => lic.ativar(dir, gerar(maq, 'mensal', '2020-01-01')), /venceu/);

    // relógio voltado para trás: licença com prazo bloqueia; sem prazo continua
    lic.ativar(dir, gerar(maq, 'anual', '2099-12-31'));
    const l2 = JSON.parse(fs.readFileSync(path.join(dir, 'licenca.json'), 'utf8'));
    l2.ultimo_uso = new Date(Date.now() + 5 * 86400000).toISOString(); // já foi usado "no futuro"
    fs.writeFileSync(path.join(dir, 'licenca.json'), JSON.stringify(l2));
    st = lic.status(dir);
    assert.strictEqual(st.ativo, false);
    assert.strictEqual(st.motivo, 'relogio');
    lic.ativar(dir, gerar(maq));
    const l3 = JSON.parse(fs.readFileSync(path.join(dir, 'licenca.json'), 'utf8'));
    l3.ultimo_uso = new Date(Date.now() + 5 * 86400000).toISOString();
    fs.writeFileSync(path.join(dir, 'licenca.json'), JSON.stringify(l3));
    st = lic.status(dir);
    assert.strictEqual(st.ativo, true);
    assert.strictEqual(st.validade, null);
    assert.strictEqual(st.relogio_suspeito, true);
  });

  await teste('painel: escolhe o IP da rede da casa e deixa placas virtuais por último', async () => {
    const rede = require('../src/rede');
    const ifs = {
      'VirtualBox Host-Only Network': [{ family: 'IPv4', address: '192.168.56.1', internal: false }],
      'vEthernet (WSL)': [{ family: 'IPv4', address: '172.22.80.1', internal: false }],
      Ethernet: [{ family: 'IPv4', address: '192.168.0.15', internal: false }],
      'Wi-Fi': [{ family: 'IPv4', address: '169.254.10.2', internal: false }],
      'Loopback Pseudo-Interface 1': [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    };
    const l = rede.classificarEnderecos(ifs, '192.168.0.15');
    assert.deepStrictEqual(l.map((e) => [e.ip, e.tipo]), [
      ['192.168.0.15', 'principal'], ['192.168.56.1', 'virtual'], ['172.22.80.1', 'virtual'], ['169.254.10.2', 'sem_rede'],
    ]);
    // Tailscale (acesso de casa) aparece como "remoto", depois da rede da casa e antes das virtuais
    const comTs = rede.classificarEnderecos({ ...ifs, Tailscale: [{ family: 'IPv4', address: '100.101.7.9', internal: false }] }, '192.168.0.15');
    assert.deepStrictEqual(comTs.slice(0, 2).map((e) => [e.ip, e.tipo]), [['192.168.0.15', 'principal'], ['100.101.7.9', 'remoto']]);
    assert.strictEqual(rede.ehTailscale('100.128.0.1'), false);
    assert.strictEqual(rede.ehTailscale('100.64.0.1'), true);
    assert.strictEqual(rede.regraAceitaRemoto([{ acao: 'Allow', ativa: 'True', remoto: 'LocalSubnet' }]), false);
    assert.strictEqual(rede.regraAceitaRemoto([{ acao: 'Allow', ativa: 'True', remoto: 'LocalSubnet,100.64.0.0/255.192.0.0' }]), true);
    // Sem saber a rota, a placa comum da rede local vem antes da virtual
    assert.strictEqual(rede.classificarEnderecos(ifs, null)[0].ip, '192.168.0.15');
    // Liberação do firewall: só a porta, só a rede local, e tira bloqueios do programa
    const sc = rede.scriptLiberar("C:\\Program Files\\Caixa Boate\\Caixa d'Boate.exe", 3700);
    assert.match(sc, /-LocalPort 3700/);
    assert.match(sc, /-RemoteAddress @\('LocalSubnet','100\.64\.0\.0\/10'\)/);
    assert.match(rede.comandoManual(3700), /remoteip=localsubnet,100\.64\.0\.0\/10/);
    assert.match(sc, /Caixa d''Boate\.exe/);
    assert.match(sc, /Action\] -eq 'Block'|Action -eq 'Block'/);
  });

  await teste('gerente pode cadastrar e editar produto (fica na auditoria)', async () => {
    const { api } = await novoSistema();
    comoGerente(api);
    const id = api.salvarProduto({ nome: 'Água', categoria: 'Bebidas', preco: 500, estoque: 10, controla_estoque: true });
    assert.ok(api.listarProdutos().some((p) => p.id === id && p.preco === 500 && p.estoque === 10));
    api.salvarProduto({ id, nome: 'Água', categoria: 'Bebidas', preco: 600, controla_estoque: true });
    assert.strictEqual(api.listarProdutos().find((p) => p.id === id).preco, 600);
    comoDona(api);
    const aud = api.auditoria({}).map((a) => a.acao);
    assert.ok(aud.includes('criar_produto') && aud.includes('alterar_produto'));
  });

  await teste('comanda por número digitado ou código de barras: abre ou entra na já aberta', async () => {
    const { api } = await novoSistema();
    comoGerente(api);
    assert.throws(() => api.entrarComanda({ codigo: '12' }), /Abra o caixa/);
    api.abrirCaixa({ valor_inicial: 0 });
    const a = api.entrarComanda({ numero: '12', cliente: 'Mesa 3' });
    assert.strictEqual(a.existente, false);
    assert.strictEqual(a.numero, '12');
    // leitor de código de barras manda zeros à esquerda e às vezes Enter/espaço
    const b = api.entrarComanda({ codigo: ' 000012\r' });
    assert.strictEqual(b.existente, true);
    assert.strictEqual(b.id, a.id);
    // digitar o número da comanda aberta também entra nela (não dá erro)
    assert.strictEqual(api.entrarComanda({ numero: '12' }).id, a.id);
    assert.throws(() => api.abrirComanda({ numero: '0012' }), /já está aberta/);
    assert.throws(() => api.entrarComanda({ codigo: '  ' }), /código de barras/);
    // depois de fechada/cancelada, a mesma comanda física abre uma nova
    api.cancelarComanda({ comanda_id: a.id, motivo: 'teste' });
    const c = api.entrarComanda({ codigo: '0012' });
    assert.strictEqual(c.existente, false);
    assert.notStrictEqual(c.id, a.id);
  });

  await teste('remover menina: some das listas, guarda histórico e bloqueia o painel', async () => {
    const { api, ana } = await novoSistema();
    const bia = api.salvarMenina({ nome: 'Bia', cpf: '529.982.247-25', senha_painel: '1234' });
    const caca = api.salvarMenina({ nome: 'Cacá' });
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    c = api.adicionarPG({ comanda_id: c.id, menina_id: bia, valor: 10000 });
    // lançamento em comanda aberta impede remover
    assert.throws(() => api.excluirMenina({ id: bia }), /comanda ainda aberta/);
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }] });
    // saldo a receber impede remover
    assert.throws(() => api.excluirMenina({ id: bia }), /a receber/);
    api.pagarMenina({ menina_id: bia, valor: api.resumoMeninas().find((m) => m.id === bia).geral.saldo, forma: 'dinheiro' });
    const r = api.excluirMenina({ id: bia });
    assert.strictEqual(r.historico_guardado, true);
    assert.ok(!api.listarMeninas({ todos: true }).some((m) => m.id === bia));
    assert.ok(!api.resumoMeninas().some((m) => m.id === bia));
    assert.throws(() => api.painelLogin({ login: '52998224725', senha: '1234' }), /incorretos/);
    // o histórico continua: extrato e comanda mostram o nome dela
    assert.strictEqual(api.extratoMenina({ menina_id: bia, caixa_id: c.caixa_id }).resumo.pg, 10000);
    assert.ok(api.comanda(c.id).itens.some((i) => i.menina_nome === 'Bia'));
    // o CPF fica livre para um novo cadastro
    api.salvarMenina({ nome: 'Bia nova', cpf: '529.982.247-25' });
    // mesmo sem movimento o cadastro não é apagado: vai para as removidas
    assert.strictEqual(api.excluirMenina({ id: caca }).historico_guardado, true);
    assert.throws(() => api.excluirMenina({ id: caca }), /não encontrada/);
    assert.throws(() => api.excluirMenina({ id: bia }), /não encontrada/);
    assert.ok(api.listarMeninas().some((m) => m.id === ana));
    const arq = api.listarMeninasArquivadas();
    assert.deepStrictEqual(arq.map((m) => m.nome).sort(), ['Bia', 'Cacá']);
    // restaurar traz de volta com o mesmo código; o CPF da Bia agora é da "Bia nova", então avisa
    assert.throws(() => api.restaurarMenina({ id: bia }), /CPF/);
    const codigoCaca = arq.find((m) => m.id === caca).codigo;
    api.restaurarMenina({ id: caca });
    const volta = api.listarMeninas().find((m) => m.id === caca);
    assert.strictEqual(volta.codigo, codigoCaca);
    assert.ok(!api.listarMeninasArquivadas().some((m) => m.id === caca));
  });

  await teste('acertar conta: zerar saldo não apaga a menina nem mexe na gaveta', async () => {
    const { api, ana } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 5000 });
    const c = api.abrirComanda({ numero: '1' });
    api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 10000 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }] });
    assert.strictEqual(api.resumoMeninas().find((m) => m.id === ana).geral.saldo, 10000);
    // zerar é só da dona
    assert.throws(() => api.acertarSaldoMenina({ menina_id: ana, motivo: 'pago por fora' }), /dona/);
    comoDona(api);
    const esperadoAntes = api.caixaAtual().dona.esperado;
    assert.throws(() => api.acertarSaldoMenina({ menina_id: ana }), /motivo/);
    const s = api.acertarSaldoMenina({ menina_id: ana, motivo: 'pago por fora' });
    assert.strictEqual(s.saldo, 0);
    assert.strictEqual(api.caixaAtual().dona.esperado, esperadoAntes);
    assert.throws(() => api.acertarSaldoMenina({ menina_id: ana, motivo: 'de novo' }), /já está zerado/);
    // ela continua no cadastro, com o histórico do PG e do acerto
    assert.ok(api.listarMeninas().some((m) => m.id === ana));
    const e = api.extratoMenina({ menina_id: ana, caixa_id: c.caixa_id });
    assert.strictEqual(e.resumo.pg, 10000);
    assert.strictEqual(e.resumo.saldo, 0);
    assert.strictEqual(e.ajustes[0].tipo, 'acerto');
    // dá para desfazer o acerto
    const aj = e.ajustes[0].id;
    assert.throws(() => api.cancelarAjusteMenina({ id: aj }), /motivo/);
    assert.strictEqual(api.cancelarAjusteMenina({ id: aj, motivo: 'engano' }).saldo, 10000);
    assert.throws(() => api.cancelarAjusteMenina({ id: aj, motivo: 'engano' }), /já foi cancelado/);
    assert.ok(api.auditoria({}).some((a) => a.acao === 'acerto_menina'));
  });

  await teste('dívida da menina: desconta do saldo, pode ficar devendo e trava a remoção', async () => {
    const { api, ana, cerveja } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    assert.throws(() => api.lancarDividaMenina({ menina_id: ana, valor: 2000 }), /descrição/);
    assert.throws(() => api.lancarDividaMenina({ menina_id: ana, valor: 0, descricao: 'x' }), /maior que zero/);
    let s = api.lancarDividaMenina({ menina_id: ana, valor: 3000, descricao: '2 cervejas que ela consumiu' });
    assert.strictEqual(s.saldo, -3000);
    assert.throws(() => api.excluirMenina({ id: ana }), /deve/);
    // o que ela ganha depois abate a dívida
    const c = api.abrirComanda({ numero: '1' });
    api.adicionarPG({ comanda_id: c.id, menina_id: ana, valor: 10000 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }] });
    assert.strictEqual(api.resumoMeninas().find((m) => m.id === ana).geral.saldo, 7000);
    // não dá para pagar mais do que o saldo já descontada a dívida
    assert.throws(() => api.pagarMenina({ menina_id: ana, valor: 10000 }), /maior que o saldo/);
    api.pagarMenina({ menina_id: ana, valor: 7000 });
    // gerente não lança crédito nem cancela
    assert.throws(() => api.lancarCreditoMenina({ menina_id: ana, valor: 100, descricao: 'x' }), /dona/);
    // o painel do celular mostra a dívida
    const p = api.painelDados(ana);
    assert.ok(p.atual.ajustes.some((x) => x.tipo === 'divida' && x.valor === -3000));
    assert.strictEqual(p.saldo.saldo, 0);
    api.excluirMenina({ id: ana });
  });

  await teste('histórico detalhado por dia: PG, comissões, quartos, pagamentos, dívidas e pendentes', async () => {
    const { api, ana, cerveja } = await novoSistema();
    comoDona(api);
    api.salvarProduto({ id: cerveja, nome: 'Cerveja', categoria: 'Bebidas', preco: 1500, comissao: 500, controla_estoque: true, ativo: true });
    comoGerente(api);
    const caixa1 = api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 2, menina_id: ana });
    api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, valor_pg: 20000, valor_quarto: 5000, quarto: '3' });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'dinheiro', valor: 3000 }, { categoria: 'pg', forma: 'dinheiro', valor: 20000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 5000 }] });
    api.lancarDividaMenina({ menina_id: ana, valor: 1500, descricao: 'Consumo não pago' });
    api.pagarMenina({ menina_id: ana, valor: 5000 });
    // comanda ainda aberta: aparece como pendente, fora do saldo
    const aberta = api.abrirComanda({ numero: '2' });
    api.adicionarPG({ comanda_id: aberta.id, menina_id: ana, valor: 10000 });

    const h = api.historicoMenina({ menina_id: ana, de: '2000-01-01T00:00:00.000Z', ate: '2100-01-01T00:00:00.000Z' });
    assert.strictEqual(h.saldo_anterior, 0);
    assert.strictEqual(h.dias.length, 1);
    const d = h.dias[0];
    assert.strictEqual(d.qtd_pg, 1);
    assert.strictEqual(d.pg_cliente, 20000);
    assert.strictEqual(d.pg, 20000); // config padrão: 100% do PG é dela
    assert.strictEqual(d.qtd_bebidas, 1);
    assert.strictEqual(d.comissao, 1000);
    assert.strictEqual(d.quartos, 1);
    assert.strictEqual(d.quarto_valor, 5000);
    assert.strictEqual(d.pago, 5000);
    assert.strictEqual(d.dividas, 1500);
    assert.strictEqual(d.saldo_dia, 20000 + 1000 - 5000 - 1500);
    assert.strictEqual(h.saldo_final, h.geral.saldo);
    assert.strictEqual(h.pendentes.length, 1);
    assert.strictEqual(h.pendentes[0].valor_venda, 10000);
    // período antes de tudo: nada, e o saldo anterior do período depois conta tudo
    const depois = api.historicoMenina({ menina_id: ana, de: '2100-01-01T00:00:00.000Z', ate: '2100-02-01T00:00:00.000Z' });
    assert.strictEqual(depois.dias.length, 0);
    assert.strictEqual(depois.saldo_anterior, h.saldo_final);
    // continua disponível depois que ela é removida
    api.cancelarComanda({ comanda_id: aberta.id, motivo: 'teste' });
    comoDona(api);
    api.acertarSaldoMenina({ menina_id: ana, motivo: 'acerto do mês' });
    api.excluirMenina({ id: ana });
    const h2 = api.historicoMenina({ menina_id: ana, de: '2000-01-01T00:00:00.000Z', ate: '2100-01-01T00:00:00.000Z' });
    assert.strictEqual(h2.menina.excluida, 1);
    assert.strictEqual(h2.saldo_final, 0);
    assert.ok(h2.dias[0].linhas.some((l) => l.tipo === 'acerto'));
    assert.ok(caixa1);
  });

  await teste('impressora: dona configura; gerente recebe a configuração para imprimir', async () => {
    const { api } = await novoSistema();
    assert.throws(() => api.salvarConfiguracao({ impressora_largura: '70' }), /58 ou 80/);
    api.salvarConfiguracao({ impressora_nome: 'POS-58', impressora_largura: '58', impressora_silenciosa: false });
    comoGerente(api);
    const c = api.configuracao();
    assert.strictEqual(c.impressora_nome, 'POS-58');
    assert.strictEqual(c.impressora_largura, '58');
    assert.strictEqual(c.impressora_silenciosa, '0');
    semCamposDaDona(c);
    assert.throws(() => api.salvarConfiguracao({ impressora_nome: 'X' }), /dona/);
  });

  await teste('usuário de manutenção (suporte): entra como administradora e fica escondido da dona', async () => {
    const SUPORTE = require('../src/suporte');
    const original = SUPORTE.SENHA_HASH;
    SUPORTE.SENHA_HASH = hashSenha('senha-de-teste-123'); // a senha de verdade não fica no código
    try {
      const { api } = await novoSistema();
      // um usuário comum chamado "suporte" que já existia não atrapalha (ganha outro login)
      const antigo = api.db.run("INSERT INTO usuarios (nome, login, senha_hash, perfil) VALUES ('Antigo', 'suporte', ?, 'gerente')", [hashSenha('x')]);
      api.salvarUsuario({ id: 1, nome: 'Dona', login: 'admin', senha: 'segredo-da-dona', perfil: 'admin' });
      api.logout();
      assert.throws(() => api.login({ login: 'suporte', senha: 'errada' }), /incorretos/);
      assert.throws(() => api.login({ login: 'suporte', senha: '' }), /incorretos/);
      const u = api.login({ login: ' Suporte ', senha: 'senha-de-teste-123' });
      assert.strictEqual(u.perfil, 'admin');
      assert.strictEqual(u.suporte, true);
      assert.strictEqual(api.db.get('SELECT login FROM usuarios WHERE id = ?', [antigo]).login, `suporte-${antigo}`);
      // acesso a tudo: configurações, usuários, auditoria, caixa
      api.salvarConfiguracao({ empresa_nome: 'Casa' });
      api.abrirCaixa({ valor_inicial: 0 });
      assert.strictEqual(api.caixaAtual().usuario_nome, 'Suporte técnico');
      // não aparece na lista de usuários e não pode ser editado nem copiado pela dona
      const lista = api.listarUsuarios();
      assert.ok(!lista.some((x) => x.login === 'suporte'));
      assert.throws(() => api.salvarUsuario({ nome: 'X', login: 'suporte', senha: '1234' }), /reservado/);
      assert.throws(() => api.salvarUsuario({ id: u.id, nome: 'X', login: 'x', perfil: 'gerente' }), /não encontrado/);
      assert.throws(() => api.trocarSenha({ atual: 'senha-de-teste-123', nova: 'outra' }), /suporte/);
      // destrava a dona: coloca uma senha nova para ela
      api.salvarUsuario({ id: 1, nome: 'Dona', login: 'admin', senha: 'nova-da-dona', perfil: 'admin' });
      assert.ok(api.auditoria().some((a) => a.acao === 'login_suporte' && a.usuario_nome === 'Suporte técnico'));
      api.logout();
      assert.throws(() => api.login({ login: 'admin', senha: 'segredo-da-dona' }), /incorretos/);
      api.login({ login: 'admin', senha: 'nova-da-dona' });
      assert.ok(!api.listarUsuarios().some((x) => x.login === 'suporte'));
      api.logout();
      assert.strictEqual(api.login({ login: 'suporte', senha: 'senha-de-teste-123' }).id, u.id); // mesma conta oculta
    } finally {
      SUPORTE.SENHA_HASH = original;
    }
  });

  // Comanda com 4 cervejas (60,00 BAR) e um quarto (150,00).
  function comandaComTaxa(api, cerveja, ana, numero) {
    const c = api.abrirComanda({ numero });
    api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 4 });
    return api.adicionarQuarto({ comanda_id: c.id, valor: 15000, menina_id: ana });
  }

  await teste('taxa de serviço desligada (padrão): nada muda na comanda', async () => {
    const { api, cerveja, ana } = await novoSistema();
    assert.strictEqual(api.configuracao().taxa_modo, 'desligada');
    api.abrirCaixa({ valor_inicial: 0 });
    const c = comandaComTaxa(api, cerveja, ana, '1');
    assert.strictEqual(c.taxa, 0);
    assert.strictEqual(c.total, c.subtotal);
    assert.throws(() => api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'dinheiro', valor: 6000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 15000 },
      { categoria: 'taxa', forma: 'dinheiro', valor: 100 }] }), /TAXA DE SERVIÇO/);
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'bar', forma: 'dinheiro', valor: 6000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 15000 }] });
    assert.strictEqual(api.comanda(c.id).taxa, 0);
  });

  await teste('taxa de serviço só do cliente: cobra na comanda, fica fora do relatório e do lucro', async () => {
    const { api, cerveja, ana } = await novoSistema();
    assert.throws(() => api.salvarConfiguracao({ taxa_modo: 'xyz' }), /taxa/);
    assert.throws(() => api.salvarConfiguracao({ taxa_perc: 150 }), /Porcentagem/);
    api.salvarConfiguracao({ taxa_modo: 'cliente', taxa_perc: 10, taxa_base: 'tudo' });
    comoGerente(api);
    assert.throws(() => api.salvarConfiguracao({ taxa_modo: 'desligada' }), /dona/);
    api.abrirCaixa({ valor_inicial: 10000 });
    let c = comandaComTaxa(api, cerveja, ana, '1');
    assert.strictEqual(c.taxa, 2100); // 10% de 210,00
    assert.strictEqual(c.total, 23100);
    semCamposDaDona(c);
    const base = [{ categoria: 'bar', forma: 'dinheiro', valor: 6000 }, { categoria: 'quarto', forma: 'credito', valor: 15000 }];
    assert.throws(() => api.fecharComanda({ comanda_id: c.id, recebimentos: base }), /TAXA DE SERVIÇO/);
    c = api.fecharComanda({ comanda_id: c.id, recebimentos: [...base, { categoria: 'taxa', forma: 'dinheiro', valor: 2100 }] });
    assert.strictEqual(c.taxa, 2100);
    assert.strictEqual(c.recebimentos.find((r) => r.valor === 2100).categoria, 'taxa_cliente');
    // fora do faturamento, mas o dinheiro está no caixa
    const cx = api.caixaAtual();
    assert.strictEqual(cx.totais.casa, 21000);
    assert.strictEqual(cx.totais.taxa_cliente, 2100);
    semCamposDaDona(cx);
    comoDona(api);
    assert.strictEqual(api.caixaAtual().dona.esperado, 10000 + 6000 + 2100);
    const rel = api.relatorio({ de: '2000-01-01', ate: '2999-01-01' });
    assert.strictEqual(rel.casa, 21000);
    assert.strictEqual(rel.total, 21000);
    assert.strictEqual(rel.taxa, 0);
    assert.strictEqual(rel.dinheiro, 6000);
    const perc = api.relatorioPorcentagens({ de: '2000-01-01', ate: '2999-01-01' });
    assert.ok(!perc.linhas.some((l) => l.categoria.startsWith('taxa')));
    // mudar a configuração depois não mexe na comanda já fechada
    api.salvarConfiguracao({ taxa_modo: 'desligada' });
    assert.strictEqual(api.comanda(c.id).taxa, 2100);
    assert.strictEqual(api.comanda(c.id).taxa_modo, 'cliente');
  });

  await teste('taxa de serviço no relatório: entra no faturamento da casa; cliente pode recusar', async () => {
    const { api, cerveja, ana } = await novoSistema();
    api.salvarConfiguracao({ taxa_modo: 'relatorio', taxa_perc: '10', taxa_base: 'bar' });
    api.abrirCaixa({ valor_inicial: 0 });
    let c = comandaComTaxa(api, cerveja, ana, '1');
    assert.strictEqual(c.taxa, 600); // só sobre o BAR
    c = api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'dinheiro', valor: 6000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 15000 },
      { categoria: 'taxa', forma: 'debito', valor: 600 }] });
    assert.strictEqual(c.recebimentos.find((r) => r.valor === 600).categoria, 'taxa');
    // o cliente não quis pagar a taxa: fecha sem ela, e fica registrado na auditoria
    const c2 = comandaComTaxa(api, cerveja, ana, '2');
    const f2 = api.fecharComanda({ comanda_id: c2.id, sem_taxa: true, recebimentos: [
      { categoria: 'bar', forma: 'dinheiro', valor: 6000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 15000 }] });
    assert.strictEqual(f2.taxa, 0);
    assert.ok(api.auditoria().some((a) => a.acao === 'fechar_comanda' && /dispensada/.test(a.detalhes)));
    const cx = api.caixaAtual();
    assert.strictEqual(cx.totais.taxa, 600);
    assert.strictEqual(cx.totais.casa, 42000 + 600);
    assert.strictEqual(cx.totais.debito, 600);
    const rel = api.relatorio({ de: '2000-01-01', ate: '2999-01-01' });
    assert.strictEqual(rel.taxa, 600);
    assert.strictEqual(rel.casa, 42600);
    assert.strictEqual(rel.cartao + rel.pix + rel.dinheiro, rel.total);
    // a comissão do gerente continua só sobre BAR e QUARTO
    assert.strictEqual(rel.gerente.quarto, 30000);
  });

  await teste('programa pago antes: PG + quarto na hora, a bebida fica para o fim, sem contar duas vezes', async () => {
    const { api, cerveja, ana } = await novoSistema();
    api.salvarProduto({ id: cerveja, nome: 'Cerveja', categoria: 'Bebidas', preco: 1500, comissao: 500, controla_estoque: true });
    api.salvarConfiguracao({ taxa_modo: 'relatorio', taxa_perc: 10, taxa_base: 'tudo', com_gerente_bar: 10, com_gerente_quarto: 10, com_gerente_bebida_ativa: true, perc_debito: 20 });
    comoGerente(api);
    assert.strictEqual(api.configuracao().programa_antes, '1'); // ligado por padrão
    api.abrirCaixa({ valor_inicial: 10000 });
    let c = api.abrirComanda({ numero: '7', cliente: 'Mesa 2' });
    api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 2, menina_id: ana }); // BAR 30,00
    api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, quarto: '3', valor_pg: 20000, valor_quarto: 10000, tempo_min: 30 });

    // a prévia traz só o programa (e a taxa sobre ele)
    const prev = api.previaPrograma({ comanda_id: c.id });
    assert.strictEqual(prev.bar, 0);
    assert.strictEqual(prev.pg, 20000);
    assert.strictEqual(prev.quarto, 10000);
    assert.strictEqual(prev.taxa, 3000);
    // não aceita cobrar bebida aqui nem valor errado
    assert.throws(() => api.pagarPrograma({ comanda_id: c.id, recebimentos: [
      { categoria: 'pg', forma: 'dinheiro', valor: 20000 }, { categoria: 'quarto', forma: 'debito', valor: 10000 },
      { categoria: 'taxa', forma: 'dinheiro', valor: 3000 }, { categoria: 'bar', forma: 'dinheiro', valor: 3000 }] }), /BAR/);
    assert.throws(() => api.pagarPrograma({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 20000 }] }), /QUARTO/);
    assert.strictEqual(api.comanda(c.id).pg, 20000); // nada mudou depois do erro

    const r = api.pagarPrograma({ comanda_id: c.id, recebimentos: [
      { categoria: 'pg', forma: 'dinheiro', valor: 20000 }, { categoria: 'quarto', forma: 'debito', valor: 10000 },
      { categoria: 'taxa', forma: 'dinheiro', valor: 3000 }] });
    // a comanda do cliente segue aberta só com a bebida
    assert.strictEqual(r.status, 'aberta');
    assert.strictEqual(r.bar, 3000);
    assert.strictEqual(r.quarto, 0);
    assert.strictEqual(r.pg, 0);
    assert.strictEqual(r.taxa, 300);
    assert.strictEqual(r.pago_antes, 33000);
    assert.strictEqual(r.pagos_antes.length, 1);
    assert.strictEqual(r.pago.status, 'fechada');
    assert.strictEqual(r.pago.numero, '7');
    assert.strictEqual(r.pago.total, 33000);
    assert.throws(() => api.previaPrograma({ comanda_id: c.id }), /Não há programa/);
    // o item pago não pode mais ser cancelado pela gerente
    assert.throws(() => api.cancelarItem({ item_id: r.pago.itens[0].id }), /fechada/);
    // continua aparecendo uma comanda só na lista, com o valor já pago
    const lista = api.listarComandas({ status: 'aberta' });
    assert.strictEqual(lista.length, 1);
    assert.strictEqual(lista[0].pago_antes, 33000);
    assert.strictEqual(lista[0].subtotal, 3000);
    // o tempo do quarto continua correndo, e o tempo a mais cobrado cai na comanda aberta do cliente
    const t = api.emAndamento().lista[0];
    assert.strictEqual(t.comanda_numero, '7');
    const pr = api.prorrogarTempo({ item_id: t.id, minutos: 15, valor_quarto: 5000 });
    assert.strictEqual(pr.comandaLancada.id, c.id);
    assert.strictEqual(pr.comandaLancada.nova, false);
    // a menina já tem o PG na conta dela (pode receber antes do fim)
    assert.strictEqual(api.extratoMenina({ menina_id: ana, caixa_id: c.caixa_id }).resumo.pg, 20000);

    // fecha o resto no fim: bebida + o quarto a mais
    c = api.comanda(c.id);
    assert.strictEqual(c.bar, 3000);
    assert.strictEqual(c.quarto, 5000);
    api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'dinheiro', valor: 3000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 5000 },
      { categoria: 'taxa', forma: 'dinheiro', valor: 800 }] });

    // caixa: cada valor uma vez só
    const cx = api.caixaAtual();
    assert.strictEqual(cx.totais.bar, 3000);
    assert.strictEqual(cx.totais.quarto, 15000);
    assert.strictEqual(cx.totais.pg, 20000);
    assert.strictEqual(cx.totais.taxa, 3800);
    assert.strictEqual(cx.totais.total, 41800);
    assert.strictEqual(cx.comandas.fechadas, 1); // o programa pago antes não vira outra comanda
    assert.strictEqual(cx.meninas.pg, 20000);
    assert.strictEqual(cx.meninas.comissao, 1000);
    // comissão do gerente: BAR 30 - comissões 10 = 20 → 2,00; QUARTO 150 → 15,00
    const g = api.comissaoGerente({});
    assert.strictEqual(g.periodo.comissao_bar, 200);
    assert.strictEqual(g.periodo.comissao_quarto, 1500);
    comoDona(api);
    const rel = api.relatorio({ de: '2000-01-01', ate: '2999-01-01' });
    assert.strictEqual(rel.comandas, 1);
    assert.strictEqual(rel.total, 41800);
    assert.strictEqual(rel.cartao + rel.pix + rel.dinheiro, rel.total);
    assert.strictEqual(rel.quartoSaida.quarto.qtd, 2);
    assert.strictEqual(rel.meninas[0].pg, 20000);
    // porcentagem do débito registrada uma vez, só sobre o quarto pago no cartão
    const perc = api.relatorioPorcentagens({ de: '2000-01-01', ate: '2999-01-01' });
    assert.strictEqual(perc.total, 2000);
    // dinheiro esperado: troco 100 + dinheiro recebido (200 + 30 + 30 + 50 + 8) = 418
    assert.strictEqual(api.caixaAtual().dona.esperado, 10000 + 20000 + 3000 + 3000 + 5000 + 800);
    // auditoria
    const aud = api.auditoria({ entidade: 'comanda' });
    const a = aud.find((x) => x.acao === 'pagar_programa');
    assert.ok(a && a.entidade_id === c.id);
    assert.strictEqual(JSON.parse(a.detalhes).total, 33000);
  });

  await teste('programa pago antes: opcional, por menina, e comanda sem bebida fecha sem cobrar de novo', async () => {
    const { api, ana } = await novoSistema();
    const bia = api.salvarMenina({ nome: 'Bia' });
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '9' });
    api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, quarto: '1', valor_pg: 10000, valor_quarto: 5000 });
    api.lancarPGQuarto({ comanda_id: c.id, menina_id: bia, quarto: '2', valor_pg: 12000, valor_quarto: 5000 });
    c = api.comanda(c.id);
    // escolhe só o programa da Ana (o PG leva junto o quarto ligado a ele)
    const pgAna = c.itens.find((i) => i.categoria === 'pg' && i.menina_id === ana);
    const prev = api.previaPrograma({ comanda_id: c.id, item_ids: [pgAna.id] });
    assert.strictEqual(prev.pg, 10000);
    assert.strictEqual(prev.quarto, 5000);
    let r = api.pagarPrograma({ comanda_id: c.id, item_ids: [pgAna.id], recebimentos: [
      { categoria: 'pg', forma: 'pix', valor: 10000 }, { categoria: 'quarto', forma: 'pix', valor: 5000 }] });
    assert.strictEqual(r.pg, 12000);
    assert.strictEqual(r.quarto, 5000);
    // depois a da Bia
    r = api.pagarPrograma({ comanda_id: c.id, recebimentos: [
      { categoria: 'pg', forma: 'dinheiro', valor: 12000 }, { categoria: 'quarto', forma: 'dinheiro', valor: 5000 }] });
    assert.strictEqual(r.subtotal, 0);
    assert.strictEqual(r.pagos_antes.length, 2);
    // o cliente não bebeu: a comanda fecha sem receber mais nada
    r = api.fecharComanda({ comanda_id: c.id, recebimentos: [] });
    assert.strictEqual(r.status, 'fechada');
    assert.strictEqual(api.caixaAtual().totais.total, 32000);
    // comanda vazia sem nada pago continua não fechando
    const v = api.abrirComanda({ numero: '10' });
    assert.throws(() => api.fecharComanda({ comanda_id: v.id, recebimentos: [] }), /vazia/);
    // cancelar a comanda depois de pagar o programa: o programa continua pago
    let w = api.abrirComanda({ numero: '11' });
    api.adicionarAvulso({ comanda_id: w.id, descricao: 'Entrada', valor: 2000 });
    api.lancarPGQuarto({ comanda_id: w.id, menina_id: ana, valor_pg: 10000 });
    api.pagarPrograma({ comanda_id: w.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }] });
    api.cancelarComanda({ comanda_id: w.id, motivo: 'cliente foi embora' });
    assert.strictEqual(api.caixaAtual().totais.pg, 32000);
    assert.strictEqual(api.extratoMenina({ menina_id: ana, caixa_id: w.caixa_id }).resumo.pg, 20000);

    // a dona desliga a opção: o botão some e a API recusa; o fechamento normal continua igual
    comoDona(api);
    api.salvarConfiguracao({ programa_antes: false });
    comoGerente(api);
    assert.strictEqual(api.configuracao().programa_antes, '0');
    const z = api.abrirComanda({ numero: '12' });
    api.lancarPGQuarto({ comanda_id: z.id, menina_id: ana, valor_pg: 10000 });
    assert.throws(() => api.previaPrograma({ comanda_id: z.id }), /desligado/);
    assert.throws(() => api.pagarPrograma({ comanda_id: z.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }] }), /desligado/);
    assert.strictEqual(api.fecharComanda({ comanda_id: z.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 10000 }] }).status, 'fechada');
  });

  await teste('acréscimo da forma de pagamento: cobrado do cliente, comprovante e fora do relatório (só cliente)', async () => {
    const { api, cerveja, ana } = await novoSistema();
    // desligado por padrão: nada muda
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    let c = api.abrirComanda({ numero: '1' });
    assert.strictEqual(c.acr_modo, 'desligado');
    api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 1 });
    assert.throws(() => api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'pix', valor: 1500 }, { categoria: 'acrescimo', forma: 'pix', valor: 150 }] }), /desligado/);
    assert.strictEqual(api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'bar', forma: 'pix', valor: 1500 }] }).total, 1500);

    comoDona(api);
    assert.throws(() => api.salvarConfiguracao({ acr_modo: 'qualquer' }), /inválida/);
    api.salvarConfiguracao({ acr_modo: 'cliente', perc_pix: 10, perc_debito: 20, perc_credito: 30, perc_dinheiro: 0 });
    comoGerente(api);
    c = api.abrirComanda({ numero: '2' });
    semCamposDaDona(c);
    assert.deepStrictEqual(c.acr_percs.find((p) => p.forma === 'credito'), { forma: 'credito', perc: 30 });
    api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 2 });
    api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, valor_pg: 10000 });
    // a comanda inteira numa forma só
    assert.throws(() => api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'pix', valor: 3000 }, { categoria: 'pg', forma: 'credito', valor: 10000 }] }), /forma só/);
    // sem o acréscimo, não fecha
    assert.throws(() => api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'credito', valor: 3000 }, { categoria: 'pg', forma: 'credito', valor: 10000 }] }), /ACRÉSCIMO/);
    const f = api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'credito', valor: 3000 }, { categoria: 'pg', forma: 'credito', valor: 10000 },
      { categoria: 'acrescimo', forma: 'credito', valor: 3900 }] });
    semCamposDaDona(f);
    assert.strictEqual(f.acrescimo, 3900);
    assert.strictEqual(f.acr_forma, 'credito');
    assert.strictEqual(f.acr_perc, 30);
    assert.strictEqual(f.total, 16900);
    // em dinheiro (0%) fecha sem acréscimo
    const d = api.abrirComanda({ numero: '3' });
    api.adicionarProduto({ comanda_id: d.id, produto_id: cerveja, qtd: 1 });
    assert.strictEqual(api.fecharComanda({ comanda_id: d.id, recebimentos: [{ categoria: 'bar', forma: 'dinheiro', valor: 1500 }] }).total, 1500);

    const cx = api.caixaAtual();
    semCamposDaDona(cx);
    assert.strictEqual(cx.totais.acrescimo_cliente, 3900);
    assert.strictEqual(cx.totais.casa, 1500 + 3000 + 1500); // só o cliente: fora do faturamento
    assert.strictEqual(cx.totais.total, 1500 + 16900 + 1500);
    comoDona(api);
    const de = new Date(Date.now() - 86400000).toISOString();
    const ate = new Date(Date.now() + 86400000).toISOString();
    const r = api.relatorio({ de, ate });
    assert.strictEqual(r.acrescimo, 0);
    assert.strictEqual(r.total, 1500 + 13000 + 1500);
    // as porcentagens de registro da dona não incidem sobre o próprio acréscimo
    const pr = api.relatorioPorcentagens({ de, ate });
    assert.ok(!pr.linhas.some((l) => l.categoria.startsWith('acrescimo')));
    // a forma não pode ser trocada depois numa comanda com acréscimo
    const rec = api.comanda(c.id).recebimentos[0];
    assert.throws(() => api.corrigirRecebimento({ recebimento_id: rec.id, forma: 'pix', motivo: 'x' }), /acréscimo/);
  });

  await teste('acréscimo da forma de pagamento: no relatório, com taxa de serviço e no programa pago antes', async () => {
    const { api, cerveja, ana } = await novoSistema();
    api.salvarConfiguracao({ acr_modo: 'relatorio', perc_pix: 10, taxa_modo: 'relatorio', taxa_perc: 10, taxa_base: 'tudo' });
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 0 });
    const c = api.abrirComanda({ numero: '1' });
    api.adicionarProduto({ comanda_id: c.id, produto_id: cerveja, qtd: 2 });
    api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, valor_pg: 10000 });
    // programa pago antes no Pix: 10000 + taxa 1000 = 11000, acréscimo 10% = 1100
    const pp = api.pagarPrograma({ comanda_id: c.id, recebimentos: [
      { categoria: 'pg', forma: 'pix', valor: 10000 }, { categoria: 'taxa', forma: 'pix', valor: 1000 },
      { categoria: 'acrescimo', forma: 'pix', valor: 1100 }] });
    assert.strictEqual(pp.pago.total, 12100);
    assert.strictEqual(pp.pago.acrescimo, 1100);
    // bebida: 3000 + taxa 300 = 3300; acréscimo 330
    const f = api.fecharComanda({ comanda_id: c.id, recebimentos: [
      { categoria: 'bar', forma: 'pix', valor: 3000 }, { categoria: 'taxa', forma: 'pix', valor: 300 },
      { categoria: 'acrescimo', forma: 'pix', valor: 330 }] });
    assert.strictEqual(f.total, 3630);
    const t = api.caixaAtual().totais;
    assert.strictEqual(t.acrescimo, 1430);
    assert.strictEqual(t.casa, 3000 + 1300 + 1430);
    comoDona(api);
    const r = api.relatorio({ de: new Date(Date.now() - 86400000).toISOString(), ate: new Date(Date.now() + 86400000).toISOString() });
    assert.strictEqual(r.acrescimo, 1430);
    assert.strictEqual(r.casa, 3000 + 1300 + 1430);
  });

  await teste('meninas: código escolhido, único e busca pelo código', async () => {
    const { api, ana } = await novoSistema();
    assert.strictEqual(api.listarMeninas().find((m) => m.id === ana).codigo, 'M001');
    const bia = api.salvarMenina({ nome: 'Bia', codigo: ' m002 ' });
    assert.strictEqual(api.listarMeninas().find((m) => m.id === bia).codigo, 'M002');
    assert.throws(() => api.salvarMenina({ nome: 'Cris', codigo: 'm001' }), /já é de Ana/);
    assert.throws(() => api.salvarMenina({ nome: 'Cris', codigo: 'com espaço' }), /Código inválido/);
    // automático pula um código já escolhido: Duda (cadastro 3) pega M004; Eva (cadastro 4) seria M004 e vai para M005
    api.salvarMenina({ nome: 'Duda', codigo: 'M004' });
    const eva = api.salvarMenina({ nome: 'Eva' });
    assert.strictEqual(api.listarMeninas().find((m) => m.id === eva).codigo, 'M005');
    // trocar o código; deixar vazio mantém o atual
    api.salvarMenina({ id: ana, nome: 'Ana', codigo: '101' });
    api.salvarMenina({ id: ana, nome: 'Ana Paula' });
    assert.strictEqual(api.listarMeninas().find((m) => m.id === ana).codigo, '101');
  });

  await teste('meninas: consumo, receber pagamento da dívida e estorno sem perder o histórico', async () => {
    const { api, cerveja, ana } = await novoSistema();
    comoGerente(api);
    api.abrirCaixa({ valor_inicial: 10000 });
    const estoque = () => api.listarProdutos().find((p) => p.id === cerveja).estoque;
    // consumo de produto: preço do cadastro e baixa no estoque
    const c1 = api.lancarConsumoMenina({ menina_id: ana, produto_id: cerveja, qtd: 2 });
    assert.strictEqual(c1.saldo, -3000);
    assert.strictEqual(estoque(), 22);
    // consumo digitado (miojo)
    assert.throws(() => api.lancarConsumoMenina({ menina_id: ana, valor: 800 }), /consumiu/);
    const c2 = api.lancarConsumoMenina({ menina_id: ana, valor: 800, descricao: 'Miojo' });
    assert.strictEqual(c2.saldo, -3800);
    // entrou no dia (PG) e a lista mostra o saldo
    const c = api.abrirComanda({ numero: '1' });
    api.lancarPGQuarto({ comanda_id: c.id, menina_id: ana, valor_pg: 2000 });
    api.fecharComanda({ comanda_id: c.id, recebimentos: [{ categoria: 'pg', forma: 'dinheiro', valor: 2000 }] });
    const linha = api.resumoMeninas().find((m) => m.id === ana);
    assert.strictEqual(linha.noite.total, 2000);
    assert.strictEqual(linha.geral.saldo, -1800);
    let e = api.extratoMenina({ menina_id: ana, caixa_id: c.caixa_id });
    assert.strictEqual(e.resumo.debitos, 3800);
    assert.strictEqual(e.resumo.saldo, -1800);
    // receber: não passa da dívida; em dinheiro entra no esperado como "recebido de menina", não como venda
    assert.throws(() => api.receberPagamentoMenina({ menina_id: ana, valor: 5000, forma: 'dinheiro' }), /maior que a dívida/);
    const rec = api.receberPagamentoMenina({ menina_id: ana, valor: 1000, forma: 'dinheiro' });
    assert.strictEqual(rec.saldo, -800);
    let cx = api.caixaAtual();
    assert.strictEqual(cx.totalRecebidoMeninas, 1000);
    assert.strictEqual(cx.totais.bar, 0);
    // gerente estorna consumo do caixa aberto (volta ao estoque), mas não o pagamento recebido
    assert.throws(() => api.cancelarAjusteMenina({ id: rec.ajuste_id, motivo: 'x' }), /dona/);
    api.cancelarAjusteMenina({ id: c1.ajuste_id, motivo: 'lançado na menina errada' });
    assert.strictEqual(estoque(), 24);
    assert.strictEqual(api.resumoMeninas().find((m) => m.id === ana).geral.saldo, 2200);
    e = api.extratoMenina({ menina_id: ana, caixa_id: c.caixa_id });
    const riscado = e.ajustes.find((a) => a.id === c1.ajuste_id);
    assert.strictEqual(riscado.cancelado, 1);
    assert.strictEqual(riscado.cancel_motivo, 'lançado na menina errada');
    assert.strictEqual(e.resumo.debitos, 800);
    // sem dívida, não recebe
    assert.throws(() => api.receberPagamentoMenina({ menina_id: ana, valor: 100 }), /não está devendo/);

    comoDona(api);
    assert.strictEqual(api.caixaAtual().dona.esperado, 10000 + 2000 + 1000);
    // o movimento do recebimento só se desfaz pelo estorno (que também tira do caixa)
    const mov = api.caixaAtual().movimentos.find((m) => m.tipo === 'recebimento_menina');
    assert.throws(() => api.corrigirRetirada({ movimento_id: mov.id, cancelar: true, motivo: 'x' }), /Estornar/);
    api.estornarLancamentoMenina({ id: rec.ajuste_id, motivo: 'pagou com nota falsa' });
    cx = api.caixaAtual();
    assert.strictEqual(cx.dona.esperado, 10000 + 2000);
    assert.strictEqual(cx.totalRecebidoMeninas, 0);
    const h = api.historicoMenina({ menina_id: ana, de: new Date(Date.now() - 86400000).toISOString(), ate: new Date(Date.now() + 86400000).toISOString() });
    assert.strictEqual(h.totais.consumos, 800);
    assert.strictEqual(h.totais.recebido, 0);
    assert.strictEqual(h.dias[0].linhas.filter((l) => l.cancelado).length, 2);
    assert.strictEqual(h.geral.saldo, 1200);
  });

  if (falhas) {
    console.log(`\n${falhas} teste(s) falharam.`);
    process.exit(1);
  }
  console.log('\nTodos os testes passaram.');
})();
