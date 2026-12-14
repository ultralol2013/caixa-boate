// Banco de dados SQLite (sql.js, sem dependência nativa) salvo num arquivo local.
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT);
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, login TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL, perfil TEXT NOT NULL DEFAULT 'gerente', ativo INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS produtos (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, categoria TEXT, preco INTEGER NOT NULL,
  estoque INTEGER NOT NULL DEFAULT 0, controla_estoque INTEGER NOT NULL DEFAULT 0, ativo INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS meninas (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, obs TEXT, ativo INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS caixas (
  id INTEGER PRIMARY KEY, usuario_id INTEGER NOT NULL, aberto_em TEXT NOT NULL, fechado_em TEXT,
  valor_inicial INTEGER NOT NULL DEFAULT 0, valor_contado INTEGER, obs TEXT, status TEXT NOT NULL DEFAULT 'aberto');
CREATE TABLE IF NOT EXISTS movimentos (
  id INTEGER PRIMARY KEY, caixa_id INTEGER NOT NULL, tipo TEXT NOT NULL, valor INTEGER NOT NULL,
  descricao TEXT, usuario_id INTEGER, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comandas (
  id INTEGER PRIMARY KEY, caixa_id INTEGER NOT NULL, numero TEXT NOT NULL, cliente TEXT,
  status TEXT NOT NULL DEFAULT 'aberta', aberta_em TEXT NOT NULL, fechada_em TEXT, usuario_id INTEGER);
CREATE TABLE IF NOT EXISTS itens (
  id INTEGER PRIMARY KEY, comanda_id INTEGER NOT NULL, tipo TEXT NOT NULL, produto_id INTEGER,
  descricao TEXT NOT NULL, qtd INTEGER NOT NULL DEFAULT 1, valor_unit INTEGER NOT NULL,
  total INTEGER NOT NULL, cancelado INTEGER NOT NULL DEFAULT 0, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recebimentos (
  id INTEGER PRIMARY KEY, comanda_id INTEGER NOT NULL, categoria TEXT NOT NULL, forma TEXT NOT NULL,
  valor INTEGER NOT NULL, perc_registro REAL NOT NULL DEFAULT 0, valor_porcentagem INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS estoque_mov (
  id INTEGER PRIMARY KEY, produto_id INTEGER NOT NULL, caixa_id INTEGER, tipo TEXT NOT NULL,
  qtd INTEGER NOT NULL, obs TEXT, usuario_id INTEGER, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS estoque_inicial (
  caixa_id INTEGER NOT NULL, produto_id INTEGER NOT NULL, qtd INTEGER NOT NULL, PRIMARY KEY (caixa_id, produto_id));
CREATE TABLE IF NOT EXISTS estoque_contagem (
  caixa_id INTEGER NOT NULL, produto_id INTEGER NOT NULL, sistema INTEGER NOT NULL, contado INTEGER NOT NULL,
  usuario_id INTEGER, criado_em TEXT NOT NULL, PRIMARY KEY (caixa_id, produto_id));
CREATE TABLE IF NOT EXISTS menina_lanc (
  id INTEGER PRIMARY KEY, menina_id INTEGER NOT NULL, caixa_id INTEGER NOT NULL, comanda_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL, tipo TEXT NOT NULL, descricao TEXT NOT NULL, valor_venda INTEGER NOT NULL,
  valor_menina INTEGER NOT NULL, cancelado INTEGER NOT NULL DEFAULT 0, usuario_id INTEGER, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS filipetas (
  caixa_id INTEGER NOT NULL, menina_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pendente',
  impressoes INTEGER NOT NULL DEFAULT 0, impressa_em TEXT, entregue_em TEXT, entregue_por INTEGER,
  ciencia INTEGER NOT NULL DEFAULT 0, obs TEXT, PRIMARY KEY (caixa_id, menina_id));
CREATE TABLE IF NOT EXISTS gerente_pag (
  id INTEGER PRIMARY KEY, gerente_id INTEGER NOT NULL, valor INTEGER NOT NULL, forma TEXT NOT NULL,
  caixa_id INTEGER, obs TEXT, cancelado INTEGER NOT NULL DEFAULT 0, usuario_id INTEGER, criado_em TEXT NOT NULL);
-- Lançamentos manuais na conta da menina, fora das comandas. valor é o efeito no saldo dela:
-- negativo = dívida/consumo que ela deve à casa ou acerto que zera o que ela tinha a receber;
-- positivo = crédito a favor dela ou acerto que perdoa uma dívida.
CREATE TABLE IF NOT EXISTS menina_ajustes (
  id INTEGER PRIMARY KEY, menina_id INTEGER NOT NULL, caixa_id INTEGER, tipo TEXT NOT NULL, valor INTEGER NOT NULL,
  descricao TEXT NOT NULL, cancelado INTEGER NOT NULL DEFAULT 0, cancelado_em TEXT, cancelado_por INTEGER, cancel_motivo TEXT,
  usuario_id INTEGER, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY, criado_em TEXT NOT NULL, usuario_id INTEGER, usuario_nome TEXT, acao TEXT NOT NULL,
  entidade TEXT, entidade_id INTEGER, detalhes TEXT, motivo TEXT);
`;

// Colunas acrescentadas depois da primeira versão (o banco antigo é atualizado ao abrir).
const COLUNAS = {
  caixas: {
    fechado_por: 'INTEGER', valor_envelope: 'INTEGER', envelope_id: 'TEXT', esperado_fechamento: 'INTEGER',
    conferido_valor: 'INTEGER', conferido_por: 'INTEGER', conferido_em: 'TEXT', conferencia_obs: 'TEXT',
  },
  movimentos: { categoria: 'TEXT', cancelado: 'INTEGER NOT NULL DEFAULT 0', menina_id: 'INTEGER', forma: "TEXT NOT NULL DEFAULT 'dinheiro'" },
  itens: { categoria: "TEXT NOT NULL DEFAULT 'bar'", menina_id: 'INTEGER', programa_id: 'INTEGER', quarto_ident: 'TEXT', quarto_tipo: "TEXT NOT NULL DEFAULT 'quarto'",
    tempo_min: 'INTEGER', fim_previsto: 'TEXT', encerrado_em: 'TEXT', aviso_confirmado: 'TEXT' },
  meninas: { cpf: 'TEXT', codigo: 'TEXT', senha_hash: 'TEXT', excluida: 'INTEGER NOT NULL DEFAULT 0', excluida_em: 'TEXT' },
  produtos: { comissao: 'INTEGER NOT NULL DEFAULT 0' },
  // oculto = 1: usuário de manutenção (suporte), que não aparece na tela de Usuários.
  usuarios: { oculto: 'INTEGER NOT NULL DEFAULT 0' },
  // Taxa de serviço (porcentagem cobrada do cliente), guardada no fechamento da comanda.
  // origem_id: comanda do "programa pago antes" (PG + quarto/saída pagos na hora). Aponta para a comanda do
  // cliente, que segue aberta só com a bebida.
  // acr_*: acréscimo da forma de pagamento (Pix, débito, crédito) cobrado do cliente no fechamento.
  comandas: { taxa_modo: 'TEXT', taxa_perc: 'REAL', taxa_valor: 'INTEGER NOT NULL DEFAULT 0', origem_id: 'INTEGER',
    acr_modo: 'TEXT', acr_forma: 'TEXT', acr_perc: 'REAL', acr_valor: 'INTEGER NOT NULL DEFAULT 0' },
  // Consumo lançado na conta da menina (produto, quantidade, baixa no estoque) e pagamento recebido dela
  // (movimento_id aponta para a entrada no caixa).
  menina_ajustes: { produto_id: 'INTEGER', qtd: 'INTEGER', movimento_id: 'INTEGER', forma: 'TEXT' },
};

class Database {
  constructor(file) {
    this.file = file;
    this.db = null;
    this.inTx = false;
  }

  async open() {
    const wasmBinary = fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'));
    const SQL = await initSqlJs({ wasmBinary });
    if (this.file && fs.existsSync(this.file)) {
      this.db = new SQL.Database(fs.readFileSync(this.file));
    } else {
      this.db = new SQL.Database();
    }
    this.db.exec(SCHEMA);
    this.migrar();
    this.save();
    return this;
  }

  migrar() {
    for (const [tabela, cols] of Object.entries(COLUNAS)) {
      const existentes = this.all(`PRAGMA table_info(${tabela})`).map((c) => c.name);
      for (const [col, tipo] of Object.entries(cols)) {
        if (!existentes.includes(col)) this.db.run(`ALTER TABLE ${tabela} ADD COLUMN ${col} ${tipo}`);
      }
    }
    // Versão 1: perfil "caixa" vira "gerente"; sangria vira retirada; quarto vira categoria.
    this.db.run("UPDATE usuarios SET perfil = 'gerente' WHERE perfil = 'caixa'");
    this.db.run("UPDATE movimentos SET tipo = 'retirada', categoria = COALESCE(categoria, 'Outras') WHERE tipo = 'sangria'");
    this.db.run("UPDATE itens SET categoria = 'quarto' WHERE tipo = 'quarto' AND categoria != 'quarto'");
    // Versão 4: PG vira categoria própria (fora do faturamento da casa).
    this.db.run("UPDATE itens SET categoria = 'pg' WHERE tipo = 'pg' AND categoria != 'pg'");
    // Versão 3: toda menina ganha um código de cadastro.
    for (const m of this.all("SELECT id FROM meninas WHERE codigo IS NULL OR codigo = ''")) {
      this.db.run('UPDATE meninas SET codigo = ? WHERE id = ?', ['M' + String(m.id).padStart(3, '0'), m.id]);
    }
  }

  save() {
    if (!this.file || this.inTx) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, Buffer.from(this.db.export()));
    fs.renameSync(tmp, this.file);
  }

  all(sql, params = []) {
    const st = this.db.prepare(sql);
    try {
      st.bind(params);
      const rows = [];
      while (st.step()) rows.push(st.getAsObject());
      return rows;
    } finally {
      st.free();
    }
  }

  get(sql, params = []) {
    return this.all(sql, params)[0] || null;
  }

  // Executa um comando e devolve o id inserido. Dentro de tx() o arquivo só é salvo no fim.
  run(sql, params = []) {
    this.db.run(sql, params);
    const id = this.db.exec('SELECT last_insert_rowid() AS id')[0].values[0][0];
    this.save();
    return id;
  }

  tx(fn) {
    if (this.inTx) return fn();
    this.db.exec('BEGIN');
    this.inTx = true;
    try {
      const r = fn();
      this.db.exec('COMMIT');
      this.inTx = false;
      this.save();
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      this.inTx = false;
      throw e;
    }
  }
}

module.exports = { Database };
