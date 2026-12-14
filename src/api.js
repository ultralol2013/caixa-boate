// Regras de negócio do caixa. Todos os valores em dinheiro são em centavos (inteiros).
//
// Perfis:
//  - admin  (dona): acesso completo, vê o dinheiro esperado, sobras e faltas, confere o envelope.
//  - gerente: lança vendas e retiradas, fecha o caixa informando o que contou, SEM ver o esperado.
// Toda informação que permitiria à gerente saber o dinheiro esperado é filtrada aqui, na API,
// e não só na tela.
const crypto = require('crypto');
const SUPORTE = require('./suporte');

const FORMAS = ['dinheiro', 'pix', 'debito', 'credito'];
// BAR e QUARTO são o faturamento da casa. PG é das meninas: passa pelo caixa, mas não é receita da casa.
const CATEGORIAS = ['bar', 'quarto', 'pg'];
const NOME_CAT = { bar: 'BAR', quarto: 'QUARTO/SAÍDA', pg: 'PG', taxa: 'TAXA DE SERVIÇO', acrescimo: 'ACRÉSCIMO DO PAGAMENTO' };
// Taxa de serviço (porcentagem cobrada do cliente em cima da comanda). A dona escolhe o modo:
//  - 'desligada': não cobra.
//  - 'cliente':   cobra do cliente e mostra só para ele (comanda/comprovante). Fica FORA do relatório e do
//                 faturamento/lucro. O dinheiro entra na gaveta, então conta no dinheiro esperado do caixa.
//                 Gravada nos recebimentos com a categoria 'taxa_cliente'.
//  - 'relatorio': cobra do cliente e entra no relatório e no faturamento da casa (categoria 'taxa').
const TAXA_MODOS = ['desligada', 'cliente', 'relatorio'];
// Sobre o que a taxa é calculada.
const TAXA_BASES = { bar: ['bar'], casa: ['bar', 'quarto'], tudo: ['bar', 'quarto', 'pg'] };
// Acréscimo da forma de pagamento: a porcentagem de cada forma (perc_pix, perc_debito, perc_credito, perc_dinheiro)
// cobrada do cliente em cima da comanda inteira, numa forma só. A dona escolhe o modo:
//  - 'desligado': não cobra (as porcentagens ficam só para consulta da dona, como antes).
//  - 'cliente':   cobra do cliente, sai na comanda e no comprovante, mas fica FORA do relatório e do faturamento.
//                 O dinheiro entra no caixa. Gravado nos recebimentos com a categoria 'acrescimo_cliente'.
//  - 'relatorio': cobra do cliente e entra no relatório e no faturamento da casa (categoria 'acrescimo').
const ACR_MODOS = ['desligado', 'cliente', 'relatorio'];
// Todas as categorias que podem aparecer nos recebimentos.
const CATS_RECEB = [...CATEGORIAS, 'taxa', 'taxa_cliente', 'acrescimo', 'acrescimo_cliente'];
// QUARTO: a menina vai a um quarto da casa. SAÍDA: sai com o cliente para a rua. Mesma categoria financeira.
const TIPOS_QUARTO = { quarto: 'Quarto', saida: 'Saída' };
const CATEGORIAS_RETIRADA = ['Música', 'Compra de produtos', 'Despesas para clientes', 'Pequenas despesas', 'Outras'];

const CONFIG_PADRAO = {
  empresa_nome: 'Minha Boate',
  empresa_logo: '',
  empresa_doc: '',
  // Porcentagens só para registro/consulta da dona. Não mexem no caixa nem nos valores recebidos.
  perc_dinheiro: '0',
  perc_pix: '10',
  perc_debito: '20',
  perc_credito: '30',
  // Cobrar do cliente a porcentagem da forma de pagamento (veja ACR_MODOS). Desligado por padrão.
  acr_modo: 'desligado',
  quarto_valor_padrao: '0',
  pix_ativo: '1', // Pix ligado por padrão (a dona pode desligar em Configurações)
  // Taxa de serviço cobrada do cliente (veja TAXA_MODOS). Desligada por padrão.
  taxa_modo: 'desligada',
  taxa_perc: '10',
  taxa_base: 'tudo', // 'bar', 'casa' (BAR + QUARTO/SAÍDA) ou 'tudo' (a comanda inteira, com PG)
  // Parte da menina no PG: 'percentual' (pg_valor_menina = %) ou 'fixo' (pg_valor_menina = centavos por PG)
  pg_modo: 'percentual',
  pg_valor_menina: '100',
  // Comissão do gerente (%): sobre o BAR (já sem as comissões das meninas) e sobre o QUARTO. Nunca sobre PG.
  com_gerente_bar: '0',
  com_gerente_quarto: '0',
  com_gerente_bebida_ativa: '0', // a comissão de bebida (sobre o BAR) da gerente só conta se a dona ligar aqui
  // Tempo do quarto/saída: opções em minutos (separadas por vírgula) e aviso antes do fim, em minutos.
  tempo_opcoes: '30,60',
  tempo_aviso_min: '5',
  // Pagar o programa antes: mostra na comanda o botão para receber PG + quarto/saída na hora (quando a menina
  // vai para o quarto). A comanda continua aberta só com a bebida. Opcional: quem não usa fecha tudo no fim.
  programa_antes: '1',
  painel_ativo: '1',
  painel_porta: '3700',
  // Impressora (térmica ou comum). Vazio = impressora padrão do Windows.
  impressora_nome: '',
  impressora_largura: '80', // largura do papel em mm: 58 ou 80
  impressora_silenciosa: '1', // 1 = imprime direto, sem abrir a janela do Windows
};

// Chaves da configuração que a gerente também recebe (nada de porcentagens nem valores da dona).
const CONFIG_GERENTE = [
  'empresa_nome', 'empresa_logo', 'empresa_doc', 'quarto_valor_padrao', 'pix_ativo', 'tempo_opcoes', 'tempo_aviso_min', 'programa_antes',
  'impressora_nome', 'impressora_largura', 'impressora_silenciosa',
];

// Número da comanda como o leitor de código de barras ou a pessoa digitou: tira espaços e zeros à esquerda
// ("0007" e "7" são a mesma comanda).
function numeroComanda(v) {
  const s = String(v ?? '').replace(/[\s\u0000-\u001f]/g, '').trim();
  if (/^\d+$/.test(s)) return s.replace(/^0+(?=\d)/, '');
  return s.toUpperCase();
}

function cpfValido(cpf) {
  const d = String(cpf || '').replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const dig = (n) => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dig(9) === Number(d[9]) && dig(10) === Number(d[10]);
}

function formatarCpf(cpf) {
  const d = String(cpf).replace(/\D/g, '');
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

function agora() {
  return new Date().toISOString();
}

function hashSenha(senha, salt = crypto.randomBytes(16).toString('hex')) {
  const h = crypto.scryptSync(String(senha), salt, 32).toString('hex');
  return `${salt}:${h}`;
}

function confereSenha(senha, salvo) {
  const [salt, h] = String(salvo).split(':');
  const calc = crypto.scryptSync(String(senha), salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(calc, 'hex'));
}

function centavos(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) throw new Error('Valor inválido.');
  return n;
}

// 12345 -> "R$ 123,45" (mensagens de erro).
function reais(c) {
  return 'R$ ' + (c / 100).toFixed(2).replace('.', ',');
}

function inteiro(v, campo = 'quantidade') {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) throw new Error(`${campo} inválida.`);
  return n;
}

function perc(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('Porcentagem inválida.');
  return n;
}

function texto(v, campo) {
  const s = String(v ?? '').trim();
  if (!s) throw new Error(`Preencha o campo ${campo}.`);
  return s;
}

function statusDiferenca(dif) {
  if (dif === 0) return 'correto';
  return dif > 0 ? 'sobra' : 'falta';
}

class Api {
  constructor(db) {
    this.db = db;
    this.usuario = null;
    this._seed();
  }

  _seed() {
    for (const [k, v] of Object.entries(CONFIG_PADRAO)) {
      this.db.db.run('INSERT OR IGNORE INTO config (chave, valor) VALUES (?, ?)', [k, v]);
    }
    // O Pix é um recurso novo. Em instalações que já existiam (criadas quando o padrão era desligado),
    // ligamos o Pix UMA vez automaticamente, para aparecer em todas as telas. Depois a dona pode
    // desligar normalmente nas Configurações — a marca abaixo impede que ele seja religado de novo.
    if (!this.db.get("SELECT 1 FROM config WHERE chave = 'pix_migrado'")) {
      this.db.db.run("UPDATE config SET valor = '1' WHERE chave = 'pix_ativo'");
      this.db.db.run("INSERT OR IGNORE INTO config (chave, valor) VALUES ('pix_migrado', '1')");
    }
    if (!this.db.get('SELECT id FROM usuarios LIMIT 1')) {
      this.db.db.run(
        "INSERT INTO usuarios (nome, login, senha_hash, perfil) VALUES ('Dona', 'admin', ?, 'admin')",
        [hashSenha('admin')]
      );
    }
    this.db.save();
  }

  // ---------- sessão e permissões ----------
  _exigeLogin() {
    if (!this.usuario) throw new Error('Faça login.');
  }

  _exigeAdmin() {
    this._exigeLogin();
    if (this.usuario.perfil !== 'admin') throw new Error('Somente a dona (administradora) pode fazer isso.');
  }

  _ehAdmin() {
    return this.usuario && this.usuario.perfil === 'admin';
  }

  _audit(acao, entidade, entidadeId, detalhes, motivo = null) {
    this.db.run(
      'INSERT INTO auditoria (criado_em, usuario_id, usuario_nome, acao, entidade, entidade_id, detalhes, motivo) VALUES (?,?,?,?,?,?,?,?)',
      [
        agora(),
        this.usuario ? this.usuario.id : null,
        this.usuario ? this.usuario.nome : null,
        acao,
        entidade,
        entidadeId ?? null,
        detalhes == null ? null : JSON.stringify(detalhes),
        motivo,
      ]
    );
  }

  login({ login, senha }) {
    const l = String(login || '').trim().toLowerCase();
    if (l === SUPORTE.LOGIN) return this._loginSuporte(senha);
    const u = this.db.get('SELECT * FROM usuarios WHERE login = ? AND ativo = 1 AND oculto = 0', [l]);
    if (!u || !confereSenha(senha, u.senha_hash)) throw new Error('Usuário ou senha incorretos.');
    this.usuario = { id: u.id, nome: u.nome, login: u.login, perfil: u.perfil };
    this._audit('login', 'usuario', u.id);
    return { ...this.usuario, senhaPadrao: u.login === 'admin' && confereSenha('admin', u.senha_hash) };
  }

  // Usuário de manutenção do Jhou (veja src/suporte.js): perfil de administradora, escondido da dona.
  // Ganha uma linha oculta na tabela de usuários para os registros (caixas, auditoria) terem um dono.
  _loginSuporte(senha) {
    if (!senha || !confereSenha(senha, SUPORTE.SENHA_HASH)) throw new Error('Usuário ou senha incorretos.');
    const id = this.db.tx(() => {
      let u = this.db.get('SELECT id, oculto FROM usuarios WHERE login = ?', [SUPORTE.LOGIN]);
      if (u && !u.oculto) {
        // Alguém já tinha cadastrado um usuário comum chamado "suporte": ele continua existindo com outro login.
        this.db.run('UPDATE usuarios SET login = ? WHERE id = ?', [`${SUPORTE.LOGIN}-${u.id}`, u.id]);
        u = null;
      }
      if (u) {
        this.db.run("UPDATE usuarios SET nome = ?, perfil = 'admin', ativo = 1 WHERE id = ?", [SUPORTE.NOME, u.id]);
        return u.id;
      }
      return this.db.run("INSERT INTO usuarios (nome, login, senha_hash, perfil, ativo, oculto) VALUES (?, ?, ?, 'admin', 1, 1)", [
        SUPORTE.NOME, SUPORTE.LOGIN, hashSenha(crypto.randomBytes(24).toString('hex')),
      ]);
    });
    this.usuario = { id, nome: SUPORTE.NOME, login: SUPORTE.LOGIN, perfil: 'admin', suporte: true };
    this._audit('login_suporte', 'usuario', id);
    return { ...this.usuario, senhaPadrao: false };
  }

  logout() {
    this.usuario = null;
    return true;
  }

  sessao() {
    return this.usuario;
  }

  // ---------- configuração ----------
  _config() {
    const c = {};
    for (const r of this.db.all('SELECT chave, valor FROM config')) c[r.chave] = r.valor;
    return c;
  }

  configuracao() {
    this._exigeLogin();
    const c = this._config();
    if (!this._ehAdmin()) {
      // A gerente não precisa das porcentagens.
      return Object.fromEntries(CONFIG_GERENTE.map((k) => [k, c[k]]));
    }
    return c;
  }

  // Dados públicos usados na tela de login (nome e logo da empresa).
  marca() {
    const c = this._config();
    return { empresa_nome: c.empresa_nome, empresa_logo: c.empresa_logo };
  }

  salvarConfiguracao(dados) {
    this._exigeAdmin();
    const permitido = Object.keys(CONFIG_PADRAO);
    const limpo = {};
    for (const [k, v] of Object.entries(dados || {})) {
      if (!permitido.includes(k)) continue;
      if (k === 'com_gerente_bebida_ativa') limpo[k] = v === true || v === '1' || v === 1 ? '1' : '0';
      else if (k.startsWith('perc_') || k.startsWith('com_gerente_')) limpo[k] = String(perc(v));
      else if (k === 'painel_ativo') limpo[k] = v === true || v === '1' || v === 1 ? '1' : '0';
      else if (k === 'painel_porta') {
        const n = Math.round(Number(v));
        if (!(n >= 1024 && n <= 65535)) throw new Error('Porta do painel inválida (use entre 1024 e 65535).');
        limpo[k] = String(n);
      }
      else if (k === 'quarto_valor_padrao') limpo[k] = String(centavos(v));
      else if (k === 'tempo_opcoes') {
        const l = String(v || '').split(/[,;\s]+/).filter(Boolean).map(Number);
        if (!l.length || l.some((n) => !Number.isInteger(n) || n < 1 || n > 1440)) throw new Error('Tempos inválidos. Use minutos separados por vírgula, ex.: 30, 60.');
        limpo[k] = [...new Set(l)].sort((a, b) => a - b).join(',');
      } else if (k === 'tempo_aviso_min') {
        const n = Math.round(Number(v));
        if (!(n >= 1 && n <= 60)) throw new Error('O aviso antes do fim deve ser entre 1 e 60 minutos.');
        limpo[k] = String(n);
      }
      else if (k === 'pix_ativo' || k === 'impressora_silenciosa' || k === 'programa_antes') limpo[k] = v === true || v === '1' || v === 1 ? '1' : '0';
      else if (k === 'impressora_largura') {
        if (!['58', '80'].includes(String(v))) throw new Error('Largura do papel inválida (use 58 ou 80 mm).');
        limpo[k] = String(v);
      }
      else if (k === 'acr_modo') {
        if (!ACR_MODOS.includes(v)) throw new Error('Opção do acréscimo da forma de pagamento inválida.');
        limpo[k] = v;
      } else if (k === 'taxa_modo') {
        if (!TAXA_MODOS.includes(v)) throw new Error('Opção da taxa de serviço inválida.');
        limpo[k] = v;
      } else if (k === 'taxa_base') {
        if (!(v in TAXA_BASES)) throw new Error('Base da taxa de serviço inválida.');
        limpo[k] = v;
      } else if (k === 'taxa_perc') limpo[k] = String(perc(v));
      else if (k === 'pg_modo') {
        if (!['percentual', 'fixo'].includes(v)) throw new Error('Forma de cálculo do PG inválida.');
        limpo[k] = v;
      } else limpo[k] = String(v ?? '');
    }
    if ('pg_valor_menina' in limpo) {
      const modo = limpo.pg_modo || this._config().pg_modo;
      limpo.pg_valor_menina = String(modo === 'percentual' ? perc(limpo.pg_valor_menina) : centavos(limpo.pg_valor_menina));
    }
    const antes = this._config();
    this.db.tx(() => {
      for (const [k, v] of Object.entries(limpo)) {
        this.db.db.run('INSERT OR REPLACE INTO config (chave, valor) VALUES (?, ?)', [k, v]);
      }
      const mudou = {};
      for (const [k, v] of Object.entries(limpo)) {
        if (antes[k] !== v) mudou[k] = k === 'empresa_logo' ? '(logotipo alterado)' : { de: antes[k], para: v };
      }
      if (Object.keys(mudou).length) this._audit('alterar_configuracao', 'config', null, mudou);
    });
    return this.configuracao();
  }

  formasAtivas() {
    return this._config().pix_ativo === '1' ? FORMAS : FORMAS.filter((f) => f !== 'pix');
  }

  _taxaConfig() {
    const c = this._config();
    const modo = TAXA_MODOS.includes(c.taxa_modo) ? c.taxa_modo : 'desligada';
    return { modo, perc: modo === 'desligada' ? 0 : Number(c.taxa_perc || 0), base: c.taxa_base in TAXA_BASES ? c.taxa_base : 'tudo' };
  }

  // Acréscimo da forma de pagamento. percs vem como lista para não mandar chaves com nome de forma à gerente.
  _acrConfig() {
    const c = this._config();
    const modo = ACR_MODOS.includes(c.acr_modo) ? c.acr_modo : 'desligado';
    const pcs = this._percentuais();
    return { modo, percs: this.formasAtivas().map((f) => ({ forma: f, perc: modo === 'desligado' ? 0 : pcs[f] })) };
  }

  _percentuais() {
    const c = this._config();
    const t = {};
    for (const f of FORMAS) t[f] = Number(c[`perc_${f}`] || 0);
    return t;
  }

  // ---------- usuários ----------
  listarUsuarios() {
    this._exigeAdmin();
    return this.db.all('SELECT id, nome, login, perfil, ativo FROM usuarios WHERE oculto = 0 ORDER BY nome');
  }

  salvarUsuario(u) {
    this._exigeAdmin();
    const nome = texto(u.nome, 'nome');
    const login = texto(u.login, 'login').toLowerCase();
    const perfil = u.perfil === 'admin' ? 'admin' : 'gerente';
    const ativo = u.ativo === false || u.ativo === 0 ? 0 : 1;
    if (login === SUPORTE.LOGIN) throw new Error(`O login "${SUPORTE.LOGIN}" é reservado para a manutenção do sistema.`);
    if (u.id && !this.db.get('SELECT id FROM usuarios WHERE id = ? AND oculto = 0', [u.id])) throw new Error('Usuário não encontrado.');
    const dup = this.db.get('SELECT id FROM usuarios WHERE login = ? AND id != ?', [login, u.id || 0]);
    if (dup) throw new Error('Já existe um usuário com esse login.');
    return this.db.tx(() => {
      if (u.id) {
        if (u.id === this.usuario.id && (perfil !== 'admin' || !ativo)) {
          throw new Error('Você não pode tirar o seu próprio acesso de administradora.');
        }
        this.db.run('UPDATE usuarios SET nome = ?, login = ?, perfil = ?, ativo = ? WHERE id = ?', [nome, login, perfil, ativo, u.id]);
        if (u.senha) this.db.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', [hashSenha(u.senha), u.id]);
        this._audit('alterar_usuario', 'usuario', u.id, { nome, login, perfil, ativo, senha_trocada: !!u.senha });
        return u.id;
      }
      if (!u.senha) throw new Error('Informe uma senha.');
      const id = this.db.run('INSERT INTO usuarios (nome, login, senha_hash, perfil, ativo) VALUES (?, ?, ?, ?, ?)', [
        nome, login, hashSenha(u.senha), perfil, ativo,
      ]);
      this._audit('criar_usuario', 'usuario', id, { nome, login, perfil });
      return id;
    });
  }

  trocarSenha({ atual, nova }) {
    this._exigeLogin();
    if (this.usuario.suporte) throw new Error('A senha do suporte não é trocada aqui (veja ferramentas/LEIAME-SUPORTE.md).');
    const u = this.db.get('SELECT senha_hash FROM usuarios WHERE id = ?', [this.usuario.id]);
    if (!confereSenha(atual, u.senha_hash)) throw new Error('Senha atual incorreta.');
    if (!nova || String(nova).length < 4) throw new Error('A nova senha precisa ter pelo menos 4 caracteres.');
    this.db.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', [hashSenha(nova), this.usuario.id]);
    this._audit('trocar_senha', 'usuario', this.usuario.id);
    return true;
  }

  // ---------- meninas ----------
  listarMeninas({ todos = false } = {}) {
    this._exigeLogin();
    return this.db.all(
      `SELECT id, nome, cpf, codigo, obs, ativo, senha_hash IS NOT NULL AS tem_senha FROM meninas WHERE excluida = 0 ${todos ? '' : 'AND ativo = 1'} ORDER BY nome`
    );
  }

  salvarMenina(m) {
    this._exigeLogin();
    const nome = texto(m.nome, 'nome');
    let cpf = String(m.cpf || '').trim();
    if (cpf) {
      if (!cpfValido(cpf)) throw new Error('CPF inválido.');
      cpf = formatarCpf(cpf);
      if (this.db.get('SELECT id FROM meninas WHERE cpf = ? AND id != ? AND excluida = 0', [cpf, m.id || 0])) throw new Error('Já existe uma menina com esse CPF.');
    }
    const ativo = m.ativo === false || m.ativo === 0 ? 0 : 1;
    // Código de cadastro: a pessoa pode escolher (ex.: 101, ANA, M015). Vazio = automático (M + número).
    // É único entre todas as meninas, até as removidas, porque o histórico delas continua guardado.
    let codigo = String(m.codigo ?? '').trim().toUpperCase();
    if (codigo) {
      if (!/^[A-Z0-9-]{1,12}$/.test(codigo)) throw new Error('Código inválido. Use até 12 letras, números ou hífen, sem espaços.');
      const dono = this.db.get('SELECT nome, excluida FROM meninas WHERE UPPER(codigo) = ? AND id != ?', [codigo, m.id || 0]);
      if (dono) throw new Error(`O código ${codigo} já é de ${dono.nome}${dono.excluida ? ' (removida)' : ''}.`);
    }
    const senha = String(m.senha_painel || '');
    if (senha && senha.length < 4) throw new Error('A senha do painel precisa ter pelo menos 4 caracteres.');
    const salvarSenha = (id) => {
      if (senha) this.db.run('UPDATE meninas SET senha_hash = ? WHERE id = ?', [hashSenha(senha), id]);
      if (m.remover_senha) this.db.run('UPDATE meninas SET senha_hash = NULL WHERE id = ?', [id]);
    };
    return this.db.tx(() => {
      if (m.id) {
        const antes = this.db.get('SELECT * FROM meninas WHERE id = ? AND excluida = 0', [m.id]);
        if (!antes) throw new Error('Menina não encontrada.');
        const novoCodigo = codigo || antes.codigo;
        this.db.run('UPDATE meninas SET nome=?, cpf=?, obs=?, ativo=?, codigo=? WHERE id=?', [nome, cpf, String(m.obs || ''), ativo, novoCodigo, m.id]);
        salvarSenha(m.id);
        this._audit('alterar_menina', 'menina', m.id, {
          antes: { nome: antes.nome, cpf: antes.cpf, ativo: antes.ativo, codigo: antes.codigo },
          depois: { nome, cpf, ativo, codigo: novoCodigo },
          senha_painel: senha ? 'alterada' : m.remover_senha ? 'removida' : undefined,
        });
        return m.id;
      }
      const id = this.db.run('INSERT INTO meninas (nome, cpf, obs, ativo) VALUES (?,?,?,?)', [nome, cpf, String(m.obs || ''), ativo]);
      if (!codigo) {
        // Automático: M + número do cadastro; se alguém já escolheu esse código, tenta o próximo número.
        for (let n = id; ; n++) {
          codigo = 'M' + String(n).padStart(3, '0');
          if (!this.db.get('SELECT id FROM meninas WHERE UPPER(codigo) = ? AND id != ?', [codigo, id])) break;
        }
      }
      this.db.run('UPDATE meninas SET codigo = ? WHERE id = ?', [codigo, id]);
      salvarSenha(id);
      this._audit('criar_menina', 'menina', id, { nome, cpf, codigo });
      return id;
    });
  }

  // Remove a menina da lista (arquivar). O cadastro NUNCA é apagado: nome, CPF, código, comandas, comissões,
  // pagamentos, dívidas, filipetas e auditoria ficam guardados, o histórico dela continua aberto e dá para
  // restaurar depois. Não arquiva quem tem saldo (a receber ou devendo) ou está em quarto/saída: para só
  // zerar o valor, use acertarSaldoMenina.
  excluirMenina({ id, motivo }) {
    this._exigeLogin();
    const m = this.db.get('SELECT * FROM meninas WHERE id = ? AND excluida = 0', [id]);
    if (!m) throw new Error('Menina não encontrada.');
    const saldo = this._saldoMenina(m.id).saldo;
    if (saldo > 0) throw new Error(`${m.nome} ainda tem ${reais(saldo)} a receber. Pague ou use "Acertar conta" antes de remover.`);
    if (saldo < 0) throw new Error(`${m.nome} ainda deve ${reais(-saldo)} à casa. Use "Acertar conta" antes de remover.`);
    const emTempo = this.db.get(
      `SELECT i.id FROM itens i JOIN comandas c ON c.id = i.comanda_id
       WHERE i.menina_id = ? AND i.categoria = 'quarto' AND i.tempo_min > 0 AND i.encerrado_em IS NULL AND i.cancelado = 0 AND c.status != 'cancelada'`,
      [m.id]
    );
    if (emTempo) throw new Error(`${m.nome} está em quarto/saída agora. Encerre o tempo antes de remover.`);
    const pendente = this.db.get(
      "SELECT l.id FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id WHERE l.menina_id = ? AND l.cancelado = 0 AND c.status = 'aberta'",
      [m.id]
    );
    if (pendente) throw new Error(`${m.nome} tem lançamento numa comanda ainda aberta. Feche a comanda antes de remover.`);
    this.db.tx(() => {
      this.db.run('UPDATE meninas SET excluida = 1, excluida_em = ?, ativo = 0, senha_hash = NULL WHERE id = ?', [agora(), m.id]);
      this._audit('excluir_menina', 'menina', m.id, { nome: m.nome, codigo: m.codigo, cpf: m.cpf, historico_guardado: true }, String(motivo || '').trim() || null);
    });
    return { ok: true, historico_guardado: true };
  }

  // Meninas removidas (arquivadas): continuam com histórico e podem voltar.
  listarMeninasArquivadas() {
    this._exigeLogin();
    return this.db.all('SELECT id, nome, cpf, codigo, excluida_em FROM meninas WHERE excluida = 1 ORDER BY nome')
      .map((m) => ({ ...m, geral: this._saldoMenina(m.id) }));
  }

  // Traz de volta uma menina removida, com o mesmo código e todo o histórico. Volta inativa se outra
  // menina já usa o CPF dela (o CPF fica em branco) e sem senha do painel (cadastre uma nova em Editar).
  restaurarMenina({ id }) {
    this._exigeLogin();
    const m = this.db.get('SELECT * FROM meninas WHERE id = ? AND excluida = 1', [id]);
    if (!m) throw new Error('Menina não encontrada entre as removidas.');
    const conflito = m.cpf && this.db.get('SELECT nome FROM meninas WHERE cpf = ? AND excluida = 0 AND id != ?', [m.cpf, m.id]);
    if (conflito) throw new Error(`O CPF dela já está no cadastro de ${conflito.nome}. Corrija esse cadastro antes de restaurar.`);
    this.db.tx(() => {
      this.db.run('UPDATE meninas SET excluida = 0, excluida_em = NULL, ativo = 1 WHERE id = ?', [m.id]);
      this._audit('restaurar_menina', 'menina', m.id, { nome: m.nome, codigo: m.codigo });
    });
    return { ok: true };
  }

  // ---------- produtos e estoque ----------
  listarProdutos({ todos = false } = {}) {
    this._exigeLogin();
    return this.db.all(`SELECT * FROM produtos ${todos ? '' : 'WHERE ativo = 1'} ORDER BY categoria, nome`);
  }

  _caixaAbertoOuNulo() {
    const c = this.db.get("SELECT id FROM caixas WHERE status = 'aberto' ORDER BY id DESC LIMIT 1");
    return c ? c.id : null;
  }

  _movEstoque(produtoId, tipo, qtd, obs = null) {
    this.db.run('INSERT INTO estoque_mov (produto_id, caixa_id, tipo, qtd, obs, usuario_id, criado_em) VALUES (?,?,?,?,?,?,?)', [
      produtoId, this._caixaAbertoOuNulo(), tipo, qtd, obs, this.usuario ? this.usuario.id : null, agora(),
    ]);
  }

  // O estoque só muda por entrada, venda ou ajuste (com motivo). Editar o produto não mexe no estoque.
  // A dona e a gerente podem cadastrar e editar produtos (tudo fica na auditoria).
  salvarProduto(p) {
    this._exigeLogin();
    const nome = texto(p.nome, 'nome');
    const categoria = String(p.categoria || '').trim();
    const preco = centavos(p.preco);
    const controla = p.controla_estoque ? 1 : 0;
    const ativo = p.ativo === false || p.ativo === 0 ? 0 : 1;
    const comissao = centavos(p.comissao || 0);
    if (comissao > preco) throw new Error('A comissão não pode ser maior que o preço.');
    return this.db.tx(() => {
      if (p.id) {
        const antes = this.db.get('SELECT * FROM produtos WHERE id = ?', [p.id]);
        if (!antes) throw new Error('Produto não encontrado.');
        this.db.run('UPDATE produtos SET nome=?, categoria=?, preco=?, comissao=?, controla_estoque=?, ativo=? WHERE id=?', [nome, categoria, preco, comissao, controla, ativo, p.id]);
        this._audit('alterar_produto', 'produto', p.id, {
          antes: { nome: antes.nome, preco: antes.preco, comissao: antes.comissao, ativo: antes.ativo },
          depois: { nome, preco, comissao, ativo },
        });
        return p.id;
      }
      const inicial = Math.max(0, inteiro(p.estoque || 0));
      const id = this.db.run('INSERT INTO produtos (nome, categoria, preco, comissao, estoque, controla_estoque, ativo) VALUES (?,?,?,?,?,?,?)', [
        nome, categoria, preco, comissao, inicial, controla, ativo,
      ]);
      if (controla && inicial) this._movEstoque(id, 'entrada', inicial, 'Estoque inicial do cadastro');
      this._audit('criar_produto', 'produto', id, { nome, preco, comissao, estoque: inicial });
      return id;
    });
  }

  entradaEstoque({ produto_id, qtd, obs }) {
    this._exigeLogin();
    const q = inteiro(qtd);
    if (q <= 0) throw new Error('Informe a quantidade que chegou.');
    const p = this.db.get('SELECT * FROM produtos WHERE id = ?', [produto_id]);
    if (!p) throw new Error('Produto não encontrado.');
    this.db.tx(() => {
      this.db.run('UPDATE produtos SET estoque = estoque + ?, controla_estoque = 1 WHERE id = ?', [q, p.id]);
      this._movEstoque(p.id, 'entrada', q, String(obs || ''));
      this._audit('entrada_estoque', 'produto', p.id, { produto: p.nome, qtd: q }, obs || null);
    });
    return true;
  }

  ajustarEstoque({ produto_id, novo, motivo }) {
    this._exigeAdmin();
    const m = texto(motivo, 'motivo');
    const p = this.db.get('SELECT * FROM produtos WHERE id = ?', [produto_id]);
    if (!p) throw new Error('Produto não encontrado.');
    const n = inteiro(novo);
    const dif = n - p.estoque;
    if (!dif) return true;
    this.db.tx(() => {
      this.db.run('UPDATE produtos SET estoque = ? WHERE id = ?', [n, p.id]);
      this._movEstoque(p.id, 'ajuste', dif, m);
      this._audit('ajuste_estoque', 'produto', p.id, { produto: p.nome, de: p.estoque, para: n }, m);
    });
    return true;
  }

  // Movimento de estoque de um caixa (expediente): inicial, entradas, vendidos, restante e contagem.
  estoqueCaixa(caixaId) {
    this._exigeLogin();
    const pedido = typeof caixaId === 'object' && caixaId ? caixaId.caixa_id : caixaId;
    const id = pedido || this._caixaAbertoOuNulo();
    if (!id) return [];
    const produtos = this.db.all('SELECT * FROM produtos WHERE controla_estoque = 1 ORDER BY categoria, nome');
    const ini = Object.fromEntries(this.db.all('SELECT produto_id, qtd FROM estoque_inicial WHERE caixa_id = ?', [id]).map((r) => [r.produto_id, r.qtd]));
    const movs = {};
    for (const r of this.db.all('SELECT produto_id, tipo, SUM(qtd) q FROM estoque_mov WHERE caixa_id = ? GROUP BY produto_id, tipo', [id])) {
      movs[r.produto_id] = movs[r.produto_id] || {};
      movs[r.produto_id][r.tipo] = r.q;
    }
    const cont = Object.fromEntries(this.db.all('SELECT * FROM estoque_contagem WHERE caixa_id = ?', [id]).map((r) => [r.produto_id, r]));
    return produtos.map((p) => {
      const m = movs[p.id] || {};
      const inicial = ini[p.id] || 0;
      const entradas = m.entrada || 0;
      const vendidos = (m.venda || 0) - (m.estorno || 0);
      const ajustes = m.ajuste || 0;
      const restante = inicial + entradas - vendidos + ajustes;
      const c = cont[p.id];
      return {
        produto_id: p.id, nome: p.nome, categoria: p.categoria, inicial, entradas, vendidos, ajustes, restante,
        contado: c ? c.contado : null, diferenca: c ? c.contado - c.sistema : null,
      };
    });
  }

  // Contagem física do estoque (normalmente no fechamento). itens: [{ produto_id, contado }]
  contarEstoque({ itens }) {
    this._exigeLogin();
    const caixa = this._caixaAbertoId();
    const atual = Object.fromEntries(this.estoqueCaixa(caixa).map((r) => [r.produto_id, r.restante]));
    this.db.tx(() => {
      for (const it of itens || []) {
        if (it.contado === '' || it.contado == null) continue;
        if (!(it.produto_id in atual)) continue;
        const contado = inteiro(it.contado);
        this.db.run('INSERT OR REPLACE INTO estoque_contagem (caixa_id, produto_id, sistema, contado, usuario_id, criado_em) VALUES (?,?,?,?,?,?)', [
          caixa, it.produto_id, atual[it.produto_id], contado, this.usuario.id, agora(),
        ]);
      }
      this._audit('contagem_estoque', 'caixa', caixa, (itens || []).filter((i) => i.contado !== '' && i.contado != null));
    });
    return this.estoqueCaixa(caixa);
  }

  // ---------- caixa ----------
  _caixaAbertoId() {
    const id = this._caixaAbertoOuNulo();
    if (!id) throw new Error('Abra o caixa primeiro.');
    return id;
  }

  caixaAtual() {
    this._exigeLogin();
    const id = this._caixaAbertoOuNulo();
    return id ? this.resumoCaixa(id) : null;
  }

  abrirCaixa({ valor_inicial }) {
    this._exigeLogin();
    if (this._caixaAbertoOuNulo()) throw new Error('Já existe um caixa aberto.');
    const id = this.db.tx(() => {
      const id = this.db.run('INSERT INTO caixas (usuario_id, aberto_em, valor_inicial) VALUES (?, ?, ?)', [
        this.usuario.id, agora(), centavos(valor_inicial || 0),
      ]);
      for (const p of this.db.all('SELECT id, estoque FROM produtos WHERE controla_estoque = 1')) {
        this.db.run('INSERT INTO estoque_inicial (caixa_id, produto_id, qtd) VALUES (?,?,?)', [id, p.id, p.estoque]);
      }
      this._audit('abrir_caixa', 'caixa', id, { valor_inicial: centavos(valor_inicial || 0) });
      return id;
    });
    return this.resumoCaixa(id);
  }

  // Retirada (sempre com motivo e categoria) ou suprimento (dinheiro colocado na gaveta).
  movimento({ tipo, valor, descricao, categoria }) {
    this._exigeLogin();
    if (!['retirada', 'suprimento'].includes(tipo)) throw new Error('Tipo de movimento inválido.');
    const v = centavos(valor);
    if (v <= 0) throw new Error('Informe um valor maior que zero.');
    const motivo = texto(descricao, 'motivo');
    let cat = null;
    if (tipo === 'retirada') {
      cat = texto(categoria, 'categoria da despesa');
      if (!CATEGORIAS_RETIRADA.includes(cat)) throw new Error('Categoria de despesa inválida.');
    }
    const caixa = this._caixaAbertoId();
    this.db.tx(() => {
      const id = this.db.run('INSERT INTO movimentos (caixa_id, tipo, categoria, valor, descricao, usuario_id, criado_em) VALUES (?,?,?,?,?,?,?)', [
        caixa, tipo, cat, v, motivo, this.usuario.id, agora(),
      ]);
      this._audit(tipo, 'movimento', id, { valor: v, categoria: cat }, motivo);
    });
    return this.resumoCaixa(caixa);
  }

  categoriasRetirada() {
    return CATEGORIAS_RETIRADA;
  }

  // Totais "neutros" que a gerente pode ver.
  _totaisCaixa(caixaId) {
    const cat = { bar: 0, quarto: 0, pg: 0, taxa: 0, taxa_cliente: 0, acrescimo: 0, acrescimo_cliente: 0 };
    const forma = { dinheiro: 0, pix: 0, debito: 0, credito: 0 };
    const cruz = {};
    for (const c of CATS_RECEB) cruz[c] = { dinheiro: 0, pix: 0, debito: 0, credito: 0 };
    const rows = this.db.all(
      `SELECT r.categoria, r.forma, SUM(r.valor) v FROM recebimentos r JOIN comandas c ON c.id = r.comanda_id
       WHERE c.caixa_id = ? AND c.status = 'fechada' GROUP BY r.categoria, r.forma`,
      [caixaId]
    );
    for (const r of rows) {
      cat[r.categoria] += r.v;
      forma[r.forma] += r.v;
      cruz[r.categoria][r.forma] += r.v;
    }
    return {
      bar: cat.bar,
      quarto: cat.quarto,
      quarto_locacao: cat.quarto,
      pg: cat.pg,
      taxa: cat.taxa, // taxa de serviço que entra no faturamento
      taxa_cliente: cat.taxa_cliente, // taxa de serviço só do cliente: fora do faturamento, mas o dinheiro está no caixa
      acrescimo: cat.acrescimo, // acréscimo da forma de pagamento que entra no faturamento
      acrescimo_cliente: cat.acrescimo_cliente, // acréscimo só do cliente: fora do faturamento, mas está no caixa
      casa: cat.bar + cat.quarto + cat.taxa + cat.acrescimo, // faturamento da casa
      // tudo o que foi recebido no balcão (bate com as formas de pagamento)
      total: cat.bar + cat.quarto + cat.pg + cat.taxa + cat.taxa_cliente + cat.acrescimo + cat.acrescimo_cliente,
      cartao: forma.debito + forma.credito,
      debito: forma.debito,
      credito: forma.credito,
      pix: forma.pix,
      dinheiro: forma.dinheiro,
      eletronico: forma.pix + forma.debito + forma.credito,
      porCategoria: cruz,
    };
  }

  _esperado(caixaId) {
    const cx = this.db.get('SELECT valor_inicial FROM caixas WHERE id = ?', [caixaId]);
    const t = this._totaisCaixa(caixaId);
    // recebimento_menina: a menina pagou a dívida dela à casa (entra no caixa, não é venda do bar).
    const mov = { retirada: 0, suprimento: 0, repasse: 0, recebimento_menina: 0 };
    for (const m of this.db.all(
      "SELECT tipo, SUM(valor) v FROM movimentos WHERE caixa_id = ? AND cancelado = 0 AND forma = 'dinheiro' GROUP BY tipo",
      [caixaId]
    )) {
      if (m.tipo in mov) mov[m.tipo] = m.v;
    }
    const gerente = this.db.get(
      "SELECT COALESCE(SUM(valor), 0) v FROM gerente_pag WHERE caixa_id = ? AND forma = 'dinheiro' AND cancelado = 0",
      [caixaId]
    ).v;
    // Só o que saiu em espécie reduz o dinheiro esperado (pagamento por outro meio não mexe na gaveta).
    return cx.valor_inicial + t.dinheiro + mov.suprimento + mov.recebimento_menina - mov.retirada - mov.repasse - gerente;
  }

  resumoCaixa(caixaId) {
    this._exigeLogin();
    const id = typeof caixaId === 'object' && caixaId ? caixaId.id : caixaId;
    const caixa = this.db.get(
      `SELECT c.*, u.nome AS usuario_nome, f.nome AS fechado_por_nome, d.nome AS conferido_por_nome
       FROM caixas c JOIN usuarios u ON u.id = c.usuario_id
       LEFT JOIN usuarios f ON f.id = c.fechado_por LEFT JOIN usuarios d ON d.id = c.conferido_por
       WHERE c.id = ?`,
      [id]
    );
    if (!caixa) throw new Error('Caixa não encontrado.');
    const totais = this._totaisCaixa(id);
    const movimentos = this.db.all(
      `SELECT m.id, m.tipo, m.categoria, m.valor, m.forma, m.descricao, m.criado_em, m.cancelado, m.menina_id,
              u.nome AS usuario_nome, me.nome AS menina_nome
       FROM movimentos m LEFT JOIN usuarios u ON u.id = m.usuario_id LEFT JOIN meninas me ON me.id = m.menina_id
       WHERE caixa_id = ? ORDER BY m.id`,
      [id]
    );
    const ativos = movimentos.filter((m) => !m.cancelado);
    const totalRetiradas = ativos.filter((m) => m.tipo === 'retirada').reduce((s, m) => s + m.valor, 0);
    const totalSuprimentos = ativos.filter((m) => m.tipo === 'suprimento').reduce((s, m) => s + m.valor, 0);
    const repasses = ativos.filter((m) => m.tipo === 'repasse');
    const totalRepasses = repasses.reduce((s, m) => s + m.valor, 0);
    const totalRepassesDinheiro = repasses.filter((m) => m.forma === 'dinheiro').reduce((s, m) => s + m.valor, 0);
    const totalRecebidoMeninas = ativos.filter((m) => m.tipo === 'recebimento_menina').reduce((s, m) => s + m.valor, 0);
    const meninas = this.db.get(
      `SELECT COALESCE(SUM(CASE WHEN l.tipo='pg' THEN l.valor_menina END),0) pg,
              COALESCE(SUM(CASE WHEN l.tipo='comissao' THEN l.valor_menina END),0) comissao
       FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id WHERE l.caixa_id = ? AND l.cancelado = 0 AND c.status = 'fechada'`,
      [id]
    );
    const comandas = this.db.get(
      `SELECT SUM(status='aberta') abertas, SUM(status='fechada') fechadas, SUM(status='cancelada') canceladas FROM comandas WHERE caixa_id = ? AND origem_id IS NULL`,
      [id]
    );
    const quartoSaida = { quarto: { qtd: 0, total: 0 }, saida: { qtd: 0, total: 0 } };
    for (const q of this.db.all(
      `SELECT COALESCE(i.quarto_tipo, 'quarto') qt, COUNT(i.id) qtd, SUM(i.total) total FROM itens i JOIN comandas c ON c.id = i.comanda_id
       WHERE c.caixa_id = ? AND c.status = 'fechada' AND i.cancelado = 0 AND i.categoria = 'quarto' GROUP BY qt`,
      [id]
    )) quartoSaida[q.qt] = { qtd: q.qtd, total: q.total };

    const base = {
      quartoSaida,
      id: caixa.id,
      status: caixa.status,
      aberto_em: caixa.aberto_em,
      fechado_em: caixa.fechado_em,
      usuario_nome: caixa.usuario_nome,
      fechado_por_nome: caixa.fechado_por_nome,
      valor_inicial: caixa.valor_inicial,
      valor_contado: caixa.valor_contado,
      valor_envelope: caixa.valor_envelope,
      envelope_id: caixa.envelope_id,
      obs: caixa.obs,
      totais: {
        bar: totais.bar, quarto: totais.quarto, quarto_locacao: totais.quarto_locacao, pg: totais.pg, casa: totais.casa, total: totais.total,
        taxa: totais.taxa, taxa_cliente: totais.taxa_cliente, acrescimo: totais.acrescimo, acrescimo_cliente: totais.acrescimo_cliente,
        cartao: totais.cartao, debito: totais.debito, credito: totais.credito, pix: totais.pix, eletronico: totais.eletronico,
      },
      movimentos,
      totalRetiradas,
      totalSuprimentos,
      totalRepasses,
      totalRepassesDinheiro,
      totalRecebidoMeninas,
      meninas: { pg: meninas.pg, comissao: meninas.comissao, total: meninas.pg + meninas.comissao, pago: totalRepasses },
      comandas: { abertas: comandas.abertas || 0, fechadas: comandas.fechadas || 0, canceladas: comandas.canceladas || 0 },
      conferido: caixa.status === 'conferido',
    };
    if (!this._ehAdmin()) return base;

    // ----- Somente para a dona -----
    const esperado = this._esperado(id);
    const dif = caixa.valor_contado == null ? null : caixa.valor_contado - esperado;
    return {
      ...base,
      totais: { ...base.totais, dinheiro: totais.dinheiro },
      porCategoria: totais.porCategoria,
      dona: {
        esperado,
        esperado_no_fechamento: caixa.esperado_fechamento,
        declarado: caixa.valor_contado,
        envelope: caixa.valor_envelope,
        conferido: caixa.conferido_valor,
        diferenca: dif,
        status: dif == null ? null : statusDiferenca(dif),
        diferenca_envelope: caixa.conferido_valor == null || caixa.valor_envelope == null ? null : caixa.conferido_valor - caixa.valor_envelope,
        conferido_por_nome: caixa.conferido_por_nome,
        conferido_em: caixa.conferido_em,
        conferencia_obs: caixa.conferencia_obs,
      },
    };
  }

  // Fechamento cego: a gerente informa o que contou e o envelope. A resposta não traz esperado nem diferença.
  fecharCaixa({ valor_contado, valor_envelope, envelope_id, obs, confirmar_estoque }) {
    this._exigeLogin();
    const id = this._caixaAbertoId();
    const abertas = this.db.get("SELECT COUNT(*) n FROM comandas WHERE caixa_id = ? AND status = 'aberta'", [id]).n;
    if (abertas > 0) throw new Error(`Ainda há ${abertas} comanda(s) aberta(s). Feche ou cancele antes de fechar o caixa.`);
    // Contagem das bebidas é obrigatória para fechar: só fecha depois de contar tudo.
    const est = this.estoqueCaixa(id); // só produtos com controle de estoque
    const semContar = est.filter((l) => l.contado == null);
    if (semContar.length) {
      const e = new Error('Conte as bebidas antes de fechar o caixa. Faltou contar: ' + semContar.map((l) => l.nome).join(', ') + '.');
      e.estoque_faltou_contar = semContar.map((l) => ({ produto_id: l.produto_id, nome: l.nome }));
      throw e;
    }
    // Se a contagem não bateu com o estoque, a gerente precisa confirmar a diferença para fechar.
    const divergentes = est.filter((l) => l.diferenca !== 0 && l.diferenca != null);
    if (divergentes.length && !confirmar_estoque) {
      const e = new Error('A contagem das bebidas não bateu com o estoque: ' + divergentes.map((l) => `${l.nome} ${l.diferenca > 0 ? 'sobrou +' + l.diferenca : 'faltou ' + l.diferenca}`).join('; ') + '. Confira a contagem ou confirme para fechar assim.');
      e.estoque_divergente = divergentes.map((l) => ({ produto_id: l.produto_id, nome: l.nome, diferenca: l.diferenca }));
      throw e;
    }
    if (valor_contado === '' || valor_contado == null) throw new Error('Informe quanto dinheiro você contou.');
    const contado = centavos(valor_contado);
    const envelope = valor_envelope === '' || valor_envelope == null ? contado : centavos(valor_envelope);
    const env = texto(envelope_id, 'identificação do envelope');
    this.db.tx(() => {
      this.db.run(
        "UPDATE caixas SET status = 'fechado', fechado_em = ?, fechado_por = ?, valor_contado = ?, valor_envelope = ?, envelope_id = ?, obs = ?, esperado_fechamento = ? WHERE id = ?",
        [agora(), this.usuario.id, contado, envelope, env, String(obs || ''), this._esperado(id), id]
      );
      this._audit('fechar_caixa', 'caixa', id, {
        valor_contado: contado, valor_envelope: envelope, envelope_id: env,
        bebidas_conferidas: est.length,
        bebidas_diferenca: divergentes.map((l) => `${l.nome}: ${l.diferenca > 0 ? '+' : ''}${l.diferenca}`),
      });
      // Uma filipeta pendente para cada menina que teve lançamento ou pagamento no expediente.
      for (const r of this.db.all(
        `SELECT DISTINCT menina_id FROM (
           SELECT l.menina_id FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id WHERE l.caixa_id = ? AND l.cancelado = 0 AND c.status = 'fechada'
           UNION SELECT menina_id FROM movimentos WHERE caixa_id = ? AND tipo = 'repasse' AND cancelado = 0)`,
        [id, id]
      )) {
        this.db.run('INSERT OR IGNORE INTO filipetas (caixa_id, menina_id) VALUES (?, ?)', [id, r.menina_id]);
      }
    });
    return this.resumoCaixa(id);
  }

  // Conferência definitiva do envelope pela dona.
  conferirEnvelope({ caixa_id, valor_conferido, obs }) {
    this._exigeAdmin();
    const cx = this.db.get('SELECT * FROM caixas WHERE id = ?', [caixa_id]);
    if (!cx) throw new Error('Caixa não encontrado.');
    if (cx.status === 'aberto') throw new Error('O caixa ainda está aberto.');
    if (valor_conferido === '' || valor_conferido == null) throw new Error('Informe o valor conferido no envelope.');
    const v = centavos(valor_conferido);
    const esperado = this._esperado(caixa_id);
    this.db.tx(() => {
      this.db.run("UPDATE caixas SET status = 'conferido', conferido_valor = ?, conferido_por = ?, conferido_em = ?, conferencia_obs = ? WHERE id = ?", [
        v, this.usuario.id, agora(), String(obs || ''), caixa_id,
      ]);
      this._audit(cx.status === 'conferido' ? 'reconferir_envelope' : 'conferir_envelope', 'caixa', caixa_id, {
        esperado, declarado: cx.valor_contado, envelope: cx.valor_envelope, conferido: v,
        diferenca: cx.valor_contado - esperado, status: statusDiferenca(cx.valor_contado - esperado),
      }, obs || null);
    });
    return this.resumoCaixa(caixa_id);
  }

  listarCaixas({ de, ate } = {}) {
    this._exigeLogin();
    const params = [];
    let where = '1=1';
    if (de) { where += ' AND c.aberto_em >= ?'; params.push(de); }
    if (ate) { where += ' AND c.aberto_em < ?'; params.push(ate); }
    const rows = this.db.all(
      `SELECT c.id FROM caixas c WHERE ${where} ORDER BY c.id DESC LIMIT 200`,
      params
    );
    return rows.map((r) => this.resumoCaixa(r.id));
  }

  // ---------- correções (somente dona, sempre com motivo e auditoria) ----------
  corrigirRetirada({ movimento_id, valor, categoria, descricao, cancelar, motivo }) {
    this._exigeAdmin();
    const m = texto(motivo, 'motivo da correção');
    const mov = this.db.get('SELECT * FROM movimentos WHERE id = ?', [movimento_id]);
    if (!mov) throw new Error('Movimento não encontrado.');
    if (mov.tipo === 'recebimento_menina') throw new Error('Este valor foi recebido de uma menina. Para desfazer, use Estornar no extrato dela.');
    const depois = {
      valor: valor == null || valor === '' ? mov.valor : centavos(valor),
      categoria: mov.tipo === 'retirada' ? (categoria || mov.categoria) : mov.categoria,
      descricao: descricao ? String(descricao).trim() : mov.descricao,
      cancelado: cancelar ? 1 : 0,
    };
    if (mov.tipo === 'retirada' && !CATEGORIAS_RETIRADA.includes(depois.categoria)) throw new Error('Categoria de despesa inválida.');
    this.db.tx(() => {
      this.db.run('UPDATE movimentos SET valor = ?, categoria = ?, descricao = ?, cancelado = ? WHERE id = ?', [
        depois.valor, depois.categoria, depois.descricao, depois.cancelado, mov.id,
      ]);
      this._audit('corrigir_movimento', 'movimento', mov.id, {
        caixa_id: mov.caixa_id,
        antes: { valor: mov.valor, categoria: mov.categoria, descricao: mov.descricao, cancelado: mov.cancelado },
        depois,
      }, m);
    });
    return this.resumoCaixa(mov.caixa_id);
  }

  corrigirRecebimento({ recebimento_id, forma, motivo }) {
    this._exigeAdmin();
    const m = texto(motivo, 'motivo da correção');
    if (!this.formasAtivas().includes(forma)) throw new Error('Forma de pagamento inválida.');
    const r = this.db.get('SELECT r.*, c.caixa_id, c.acr_valor FROM recebimentos r JOIN comandas c ON c.id = r.comanda_id WHERE r.id = ?', [recebimento_id]);
    if (!r) throw new Error('Recebimento não encontrado.');
    // O acréscimo cobrado depende da forma: trocar a forma depois mudaria o que o cliente devia ter pago.
    if (r.acr_valor > 0) throw new Error('Esta comanda teve acréscimo da forma de pagamento. A forma não pode ser trocada depois.');
    const pc = ['taxa_cliente', 'acrescimo', 'acrescimo_cliente'].includes(r.categoria) ? 0 : this._percentuais()[forma];
    this.db.tx(() => {
      this.db.run('UPDATE recebimentos SET forma = ?, perc_registro = ?, valor_porcentagem = ? WHERE id = ?', [
        forma, pc, Math.round((r.valor * pc) / 100), r.id,
      ]);
      this._audit('corrigir_recebimento', 'recebimento', r.id, { caixa_id: r.caixa_id, comanda_id: r.comanda_id, antes: r.forma, depois: forma, valor: r.valor }, m);
    });
    return this.comanda(r.comanda_id);
  }

  // ---------- comandas ----------
  listarComandas({ status = 'aberta' } = {}) {
    this._exigeLogin();
    const caixa = this._caixaAbertoOuNulo();
    if (!caixa) return [];
    return this.db.all(
      `SELECT c.*, COALESCE((SELECT SUM(total) FROM itens i WHERE i.comanda_id = c.id AND i.cancelado = 0), 0) AS subtotal,
              COALESCE((SELECT SUM(r.valor) FROM recebimentos r JOIN comandas f ON f.id = r.comanda_id
                        WHERE f.origem_id = c.id AND f.status = 'fechada'), 0) AS pago_antes
       FROM comandas c WHERE c.caixa_id = ? AND c.origem_id IS NULL ${status ? 'AND c.status = ?' : ''} ORDER BY c.id DESC`,
      status ? [caixa, status] : [caixa]
    );
  }

  // Comandas de um caixa qualquer (para a dona conferir e corrigir).
  comandasDoCaixa({ caixa_id }) {
    this._exigeAdmin();
    return this.db.all('SELECT id FROM comandas WHERE caixa_id = ? ORDER BY id', [caixa_id]).map((r) => this.comanda(r.id));
  }

  abrirComanda({ numero, cliente }) {
    this._exigeLogin();
    const caixa = this._caixaAbertoId();
    const num = numeroComanda(texto(numero, 'número da comanda'));
    if (!num) throw new Error('Preencha o campo número da comanda.');
    if (this.db.get("SELECT id FROM comandas WHERE caixa_id = ? AND numero = ? AND status = 'aberta'", [caixa, num])) {
      throw new Error(`A comanda ${num} já está aberta.`);
    }
    const id = this.db.tx(() => {
      const id = this.db.run('INSERT INTO comandas (caixa_id, numero, cliente, aberta_em, usuario_id) VALUES (?,?,?,?,?)', [
        caixa, num, String(cliente || '').trim(), agora(), this.usuario.id,
      ]);
      this._audit('abrir_comanda', 'comanda', id, { numero: num });
      return id;
    });
    return this.comanda(id);
  }

  // Entrada única da tela de comandas: a pessoa digita o número ou passa o código de barras.
  // Se a comanda com esse número já está aberta neste expediente, devolve ela; senão abre uma nova.
  entrarComanda({ numero, codigo, cliente }) {
    this._exigeLogin();
    const caixa = this._caixaAbertoId();
    const lido = codigo != null && String(codigo).trim() !== '' ? codigo : numero;
    const num = numeroComanda(lido);
    if (!num) throw new Error('Digite o número da comanda ou passe o código de barras.');
    const aberta = this.db.get("SELECT id FROM comandas WHERE caixa_id = ? AND numero = ? AND status = 'aberta'", [caixa, num]);
    if (aberta) return { ...this.comanda(aberta.id), existente: true };
    return { ...this.abrirComanda({ numero: num, cliente }), existente: false };
  }

  comanda(id) {
    this._exigeLogin();
    const c = this.db.get('SELECT * FROM comandas WHERE id = ?', [id]);
    if (!c) throw new Error('Comanda não encontrada.');
    const itens = this.db.all(
      'SELECT i.*, m.nome AS menina_nome FROM itens i LEFT JOIN meninas m ON m.id = i.menina_id WHERE comanda_id = ? ORDER BY i.id',
      [id]
    );
    let recebimentos = this.db.all('SELECT * FROM recebimentos WHERE comanda_id = ? ORDER BY id', [id]);
    if (!this._ehAdmin()) recebimentos = recebimentos.map(({ perc_registro, valor_porcentagem, ...r }) => r);
    const ativos = itens.filter((i) => !i.cancelado);
    const bar = ativos.filter((i) => i.categoria === 'bar').reduce((s, i) => s + i.total, 0);
    const quarto = ativos.filter((i) => i.categoria === 'quarto').reduce((s, i) => s + i.total, 0);
    const pg = ativos.filter((i) => i.categoria === 'pg').reduce((s, i) => s + i.total, 0);
    const subtotal = bar + quarto + pg;
    // Taxa de serviço: na comanda aberta segue a configuração atual; depois de fechada vale o que foi gravado.
    let taxa;
    if (c.status === 'aberta') {
      taxa = this._taxaPrevista({ bar, quarto, pg });
    } else {
      taxa = { taxa_modo: c.taxa_modo || 'desligada', taxa_perc: c.taxa_perc || 0, taxa_base: null, taxa_valor: c.taxa_valor || 0 };
    }
    // Acréscimo da forma de pagamento: na comanda aberta vão as porcentagens de cada forma (a forma só é
    // escolhida no fechamento); depois de fechada vale o que foi cobrado.
    let acr;
    if (c.status === 'aberta') {
      acr = this._acrPrevia();
    } else {
      acr = { acr_modo: c.acr_modo || 'desligado', acr_forma: c.acr_forma || null, acr_perc: c.acr_perc || 0, acr_valor: c.acr_valor || 0 };
    }
    const r = {
      ...c, itens, recebimentos, bar, quarto, pg, subtotal, ...taxa, taxa: taxa.taxa_valor, ...acr, acrescimo: acr.acr_valor,
      total: subtotal + taxa.taxa_valor + acr.acr_valor,
    };
    // Programa pago antes: as comandas "filhas" já fechadas (PG + quarto/saída recebidos na hora).
    if (!c.origem_id) {
      r.pagos_antes = this.db.all("SELECT id FROM comandas WHERE origem_id = ? AND status = 'fechada' ORDER BY id", [c.id]).map((f) => this.comanda(f.id));
      r.pago_antes = r.pagos_antes.reduce((s, f) => s + f.total, 0);
    }
    return r;
  }

  // Campos do acréscimo de uma comanda ainda aberta (mesmo formato de comanda()).
  _acrPrevia() {
    const a = this._acrConfig();
    return { acr_modo: a.modo, acr_percs: a.percs, acr_forma: null, acr_perc: 0, acr_valor: 0, acrescimo: 0 };
  }

  // Taxa de serviço que a configuração atual cobraria sobre estas partes da comanda.
  _taxaPrevista(partes) {
    const t = this._taxaConfig();
    const base = t.modo === 'desligada' ? 0 : TAXA_BASES[t.base].reduce((s, k) => s + (partes[k] || 0), 0);
    return { taxa_modo: t.modo, taxa_perc: t.perc, taxa_base: t.base, taxa_valor: Math.round((base * t.perc) / 100) };
  }

  // ---------- programa pago antes (opcional) ----------
  // Itens do programa (PG e quarto/saída) ainda não pagos da comanda. item_ids escolhe só alguns
  // (ex.: duas meninas na mesma comanda); PG e quarto lançados juntos vão sempre juntos.
  _itensPrograma(comanda_id, item_ids) {
    let itens = this.db.all("SELECT * FROM itens WHERE comanda_id = ? AND cancelado = 0 AND categoria IN ('pg', 'quarto') ORDER BY id", [comanda_id]);
    if (Array.isArray(item_ids) && item_ids.length) {
      const ids = new Set(item_ids.map(Number));
      for (const i of itens) if (ids.has(i.id) && i.programa_id) ids.add(i.programa_id);
      for (const i of itens) if (i.programa_id && ids.has(i.programa_id)) ids.add(i.id);
      itens = itens.filter((i) => ids.has(i.id));
    }
    if (!itens.length) throw new Error('Não há programa (PG ou quarto/saída) para pagar nesta comanda.');
    return itens;
  }

  _exigeProgramaAntes() {
    if (this._config().programa_antes === '0') throw new Error('O pagamento do programa antes está desligado nas Configurações.');
  }

  // Prévia do que será cobrado agora (mesmo formato de uma comanda, para a tela de recebimento).
  previaPrograma({ comanda_id, item_ids }) {
    this._exigeLogin();
    this._exigeProgramaAntes();
    const c = this._comandaAberta(comanda_id);
    const itens = this._itensPrograma(c.id, item_ids);
    const quarto = itens.filter((i) => i.categoria === 'quarto').reduce((s, i) => s + i.total, 0);
    const pg = itens.filter((i) => i.categoria === 'pg').reduce((s, i) => s + i.total, 0);
    const taxa = this._taxaPrevista({ bar: 0, quarto, pg });
    return {
      id: c.id, numero: c.numero, cliente: c.cliente, status: c.status, programa: true,
      item_ids: itens.map((i) => i.id), itens, recebimentos: [],
      bar: 0, quarto, pg, subtotal: quarto + pg, ...taxa, taxa: taxa.taxa_valor, total: quarto + pg + taxa.taxa_valor,
      ...this._acrPrevia(),
    };
  }

  // Recebe o programa na hora. Os itens pagos (e a parte da menina) passam para uma comanda própria, com o
  // mesmo número, que já nasce fechada: assim caixa, relatório, comissões, porcentagens e taxa de serviço
  // contam cada real uma vez só, do mesmo jeito que uma comanda normal. A comanda do cliente segue aberta
  // só com a bebida (e o que for lançado depois).
  pagarPrograma({ comanda_id, item_ids, recebimentos, sem_taxa }) {
    this._exigeLogin();
    this._exigeProgramaAntes();
    const c = this._comandaAberta(comanda_id);
    if (c.origem_id) throw new Error('Comanda inválida.');
    let pagaId;
    this.db.tx(() => {
      const itens = this._itensPrograma(c.id, item_ids);
      const ids = itens.map((i) => i.id);
      const marcas = ids.map(() => '?').join(',');
      pagaId = this.db.run('INSERT INTO comandas (caixa_id, numero, cliente, aberta_em, usuario_id, origem_id) VALUES (?,?,?,?,?,?)', [
        c.caixa_id, c.numero, c.cliente, agora(), this.usuario.id, c.id,
      ]);
      this.db.run(`UPDATE itens SET comanda_id = ? WHERE id IN (${marcas})`, [pagaId, ...ids]);
      this.db.run(`UPDATE menina_lanc SET comanda_id = ? WHERE item_id IN (${marcas})`, [pagaId, ...ids]);
      this.fecharComanda({ comanda_id: pagaId, recebimentos, sem_taxa });
      const paga = this.comanda(pagaId);
      this._audit('pagar_programa', 'comanda', c.id, {
        numero: c.numero, comanda_paga: pagaId,
        itens: itens.map((i) => ({ id: i.id, descricao: i.descricao, total: i.total })),
        quarto: paga.quarto, pg: paga.pg, taxa: paga.taxa, total: paga.total,
      });
    });
    return { ...this.comanda(c.id), pago: this.comanda(pagaId) };
  }

  _comandaAberta(id) {
    const c = this.db.get('SELECT * FROM comandas WHERE id = ?', [id]);
    if (!c) throw new Error('Comanda não encontrada.');
    if (c.status !== 'aberta') throw new Error('Esta comanda já foi fechada.');
    return c;
  }

  // menina_id opcional: gera a comissão de bebida para ela (fica só na conta dela, não entra no caixa).
  adicionarProduto({ comanda_id, produto_id, qtd = 1, menina_id, comissao }) {
    this._exigeLogin();
    const cmd = this._comandaAberta(comanda_id);
    const p = this.db.get('SELECT * FROM produtos WHERE id = ? AND ativo = 1', [produto_id]);
    if (!p) throw new Error('Produto não encontrado.');
    const q = inteiro(qtd);
    if (!(q > 0)) throw new Error('Quantidade inválida.');
    if (p.controla_estoque && p.estoque < q) throw new Error(`Estoque insuficiente de ${p.nome} (restam ${p.estoque}).`);
    let menina = null;
    let comissaoUnit = 0;
    if (menina_id) {
      menina = this._menina(menina_id);
      comissaoUnit = comissao == null || comissao === '' ? p.comissao : centavos(comissao);
      if (comissaoUnit <= 0) throw new Error(`${p.nome} não tem comissão cadastrada. Informe o valor da comissão.`);
      if (comissaoUnit > p.preco) throw new Error('A comissão não pode ser maior que o preço da bebida.');
    }
    this.db.tx(() => {
      const id = this.db.run(
        "INSERT INTO itens (comanda_id, tipo, categoria, produto_id, menina_id, descricao, qtd, valor_unit, total, criado_em) VALUES (?, 'produto', 'bar', ?, ?, ?, ?, ?, ?, ?)",
        [comanda_id, p.id, menina ? menina.id : null, menina ? `${p.nome} (${menina.nome})` : p.nome, q, p.preco, p.preco * q, agora()]
      );
      if (menina) {
        this._lancMenina(menina.id, cmd, id, 'comissao', `Comissão de bebida: ${q}x ${p.nome}`, p.preco * q, comissaoUnit * q);
      }
      if (p.controla_estoque) {
        this.db.run('UPDATE produtos SET estoque = estoque - ? WHERE id = ?', [q, p.id]);
        this._movEstoque(p.id, 'venda', q, `Comanda ${comanda_id}`);
      }
      this._audit('lancar_item', 'item', id, { comanda_id, produto: p.nome, qtd: q, total: p.preco * q });
    });
    return this.comanda(comanda_id);
  }

  // Item avulso do bar (ex.: entrada, cigarro) com valor digitado.
  adicionarAvulso({ comanda_id, descricao, valor }) {
    this._exigeLogin();
    this._comandaAberta(comanda_id);
    const v = centavos(valor);
    if (v <= 0) throw new Error('Informe um valor maior que zero.');
    const d = texto(descricao, 'descrição');
    this.db.tx(() => {
      const id = this.db.run("INSERT INTO itens (comanda_id, tipo, categoria, descricao, qtd, valor_unit, total, criado_em) VALUES (?, 'avulso', 'bar', ?, 1, ?, ?, ?)", [
        comanda_id, d, v, v, agora(),
      ]);
      this._audit('lancar_item', 'item', id, { comanda_id, descricao: d, total: v });
    });
    return this.comanda(comanda_id);
  }

  // Quarto ou Saída: valor digitado na hora (não é fixo). Os dois ficam na categoria QUARTO/SAÍDA.
  // Quarto: a menina é opcional. Saída: a menina é obrigatória e não tem número de quarto.
  adicionarQuarto({ comanda_id, valor, menina_id, quarto, tipo = 'quarto', tempo_min }) {
    this._exigeLogin();
    this._comandaAberta(comanda_id);
    if (!TIPOS_QUARTO[tipo]) throw new Error('Escolha QUARTO ou SAÍDA.');
    const nomeTipo = TIPOS_QUARTO[tipo];
    const ident = tipo === 'quarto' ? String(quarto || '').trim() : '';
    const v = centavos(valor);
    if (v <= 0) throw new Error(`Informe o valor ${tipo === 'saida' ? 'da saída' : 'do quarto'}.`);
    if (tipo === 'saida' && !menina_id) throw new Error('Escolha a menina da saída.');
    const tempo = this._tempoValido(tempo_min);
    let menina = null;
    if (menina_id) {
      menina = this.db.get('SELECT * FROM meninas WHERE id = ?', [menina_id]);
      if (!menina) throw new Error('Menina não encontrada.');
    }
    this.db.tx(() => {
      const id = this.db.run(
        "INSERT INTO itens (comanda_id, tipo, categoria, menina_id, quarto_ident, quarto_tipo, descricao, qtd, valor_unit, total, criado_em) VALUES (?, 'quarto', 'quarto', ?, ?, ?, ?, 1, ?, ?, ?)",
        [comanda_id, menina ? menina.id : null, ident || null, tipo, `${nomeTipo}${ident ? ' ' + ident : ''}${menina ? ' - ' + menina.nome : ''}`, v, v, agora()]
      );
      if (tempo) {
        const inicio = new Date();
        this.db.run('UPDATE itens SET tempo_min = ?, fim_previsto = ? WHERE id = ?', [tempo, new Date(inicio.getTime() + tempo * 60000).toISOString(), id]);
      }
      this._audit('lancar_item', 'item', id, { comanda_id, descricao: nomeTipo, tipo, quarto: ident, menina: menina && menina.nome, total: v, tempo_min: tempo || null });
    });
    return this.comanda(comanda_id);
  }

  _menina(id) {
    const m = this.db.get('SELECT * FROM meninas WHERE id = ?', [id]);
    if (!m) throw new Error('Menina não encontrada.');
    if (!m.ativo) throw new Error(`${m.nome} está inativa.`);
    return m;
  }

  _lancMenina(meninaId, comanda, itemId, tipo, descricao, valorVenda, valorMenina) {
    this.db.run(
      'INSERT INTO menina_lanc (menina_id, caixa_id, comanda_id, item_id, tipo, descricao, valor_venda, valor_menina, usuario_id, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [meninaId, comanda.caixa_id, comanda.id, itemId, tipo, descricao, valorVenda, valorMenina, this.usuario.id, agora()]
    );
  }

  // Parte da menina num PG, conforme a configuração da dona.
  calcularParteMenina(valor) {
    const c = this._config();
    const v = centavos(valor);
    if (c.pg_modo === 'fixo') return Math.min(v, Number(c.pg_valor_menina || 0));
    return Math.round((v * Number(c.pg_valor_menina || 0)) / 100);
  }

  // PG: o cliente paga no balcão; o valor passa pelo caixa na categoria PG (fora do faturamento da casa)
  // e a parte da menina vai para a conta dela.
  adicionarPG({ comanda_id, menina_id, valor }) {
    this._exigeLogin();
    const cmd = this._comandaAberta(comanda_id);
    if (!menina_id) throw new Error('Escolha a menina do PG.');
    const menina = this._menina(menina_id);
    const v = centavos(valor);
    if (v <= 0) throw new Error('Informe o valor do PG.');
    const parte = this.calcularParteMenina(v);
    this.db.tx(() => {
      const id = this.db.run(
        "INSERT INTO itens (comanda_id, tipo, categoria, menina_id, descricao, qtd, valor_unit, total, criado_em) VALUES (?, 'pg', 'pg', ?, ?, 1, ?, ?, ?)",
        [comanda_id, menina.id, `PG - ${menina.nome}`, v, v, agora()]
      );
      this._lancMenina(menina.id, cmd, id, 'pg', 'PG', v, parte);
      this._audit('lancar_pg', 'item', id, { comanda_id, menina: menina.nome, valor: v, parte_menina: parte });
    });
    return this.comanda(comanda_id);
  }

  // PG + QUARTO num lançamento só (a menina faz o PG e vai para o quarto).
  // Cria os dois itens, cada um na sua categoria, ligados entre si. Qualquer um dos dois pode ficar em branco.
  lancarPGQuarto({ comanda_id, menina_id, quarto, valor_pg, valor_quarto, tipo = 'quarto', tempo_min }) {
    this._exigeLogin();
    this._comandaAberta(comanda_id);
    const vPg = centavos(valor_pg || 0);
    const vQuarto = centavos(valor_quarto || 0);
    if (vPg < 0 || vQuarto < 0) throw new Error('Valor inválido.');
    if (!vPg && !vQuarto) throw new Error('Informe o valor do PG, do quarto ou dos dois.');
    if (vPg && !menina_id) throw new Error('Escolha a menina do PG.');
    if (!TIPOS_QUARTO[tipo]) throw new Error('Escolha QUARTO ou SAÍDA.');
    this.db.tx(() => {
      let pgId = null;
      if (vPg) {
        this.adicionarPG({ comanda_id, menina_id, valor: vPg });
        pgId = this.db.get("SELECT MAX(id) id FROM itens WHERE comanda_id = ? AND tipo = 'pg'", [comanda_id]).id;
      }
      if (vQuarto) {
        this.adicionarQuarto({ comanda_id, valor: vQuarto, menina_id: menina_id || null, quarto, tipo, tempo_min });
        if (pgId) {
          const qId = this.db.get("SELECT MAX(id) id FROM itens WHERE comanda_id = ? AND tipo = 'quarto'", [comanda_id]).id;
          this.db.run('UPDATE itens SET programa_id = ? WHERE id = ?', [pgId, qId]);
          const sufixo = tipo === 'saida' ? ' (saída)' : String(quarto || '').trim() ? ` (quarto ${String(quarto).trim()})` : '';
          if (sufixo) this.db.run('UPDATE itens SET descricao = descricao || ? WHERE id = ?', [sufixo, pgId]);
        }
      }
    });
    return this.comanda(comanda_id);
  }

  // ---------- tempo do quarto / saída ----------
  _tempoValido(min) {
    if (min === undefined || min === null || min === '' || Number(min) === 0) return 0;
    const n = Math.round(Number(min));
    if (!(n >= 1 && n <= 1440)) throw new Error('Tempo inválido (de 1 a 1440 minutos).');
    return n;
  }

  _itemTempo(item_id) {
    const i = this.db.get("SELECT * FROM itens WHERE id = ? AND categoria = 'quarto'", [item_id]);
    if (!i || !i.tempo_min) throw new Error('Tempo não encontrado.');
    return i;
  }

  // Quartos e saídas com tempo correndo (ainda não encerrados), em qualquer comanda não cancelada.
  emAndamento() {
    this._exigeLogin();
    const aviso = Number(this._config().tempo_aviso_min) || 5;
    const lista = this.db.all(
      `SELECT i.id, i.quarto_tipo, i.quarto_ident, i.tempo_min, i.fim_previsto, i.aviso_confirmado, i.criado_em,
              m.nome AS menina_nome, c.numero AS comanda_numero, c.id AS comanda_id
       FROM itens i JOIN comandas c ON c.id = i.comanda_id LEFT JOIN meninas m ON m.id = i.menina_id
       WHERE i.categoria = 'quarto' AND i.tempo_min > 0 AND i.encerrado_em IS NULL AND i.cancelado = 0 AND c.status != 'cancelada'
       ORDER BY i.fim_previsto`
    );
    return { aviso_min: aviso, agora: agora(), lista };
  }

  // A gerente confirma que avisou a menina ('antes' = faltando poucos minutos, 'fim' = tempo acabou).
  confirmarAvisoTempo({ item_id, etapa }) {
    this._exigeLogin();
    if (!['antes', 'fim'].includes(etapa)) throw new Error('Etapa inválida.');
    const i = this._itemTempo(item_id);
    this.db.tx(() => {
      this.db.run('UPDATE itens SET aviso_confirmado = ? WHERE id = ?', [etapa, i.id]);
      this._audit('aviso_tempo', 'item', i.id, { etapa, descricao: i.descricao });
    });
    return this.emAndamento();
  }

  // Mais tempo. Não mexe no valor: se for cobrado, lance o valor à parte.
  // Mais tempo, com ou sem cobrança. Com valores, lança o PG e o quarto/saída a mais na comanda da menina
  // (cada um na sua categoria, como no lançamento normal). Se essa comanda já foi fechada, abre uma nova
  // comanda "<número>-T" no caixa aberto para receber o tempo a mais.
  prorrogarTempo({ item_id, minutos, valor_quarto, valor_pg }) {
    this._exigeLogin();
    const i = this._itemTempo(item_id);
    if (i.encerrado_em) throw new Error('Esse tempo já foi encerrado.');
    const n = this._tempoValido(minutos);
    if (!n) throw new Error('Informe os minutos.');
    const vQuarto = centavos(valor_quarto || 0);
    const vPg = centavos(valor_pg || 0);
    if (vQuarto < 0 || vPg < 0) throw new Error('Valor inválido.');
    if (vPg && !i.menina_id) throw new Error('Este quarto não tem menina: não dá para lançar PG.');
    const base = Math.max(Date.now(), new Date(i.fim_previsto).getTime());
    let comandaLancada = null;
    this.db.tx(() => {
      this.db.run('UPDATE itens SET fim_previsto = ?, tempo_min = tempo_min + ?, aviso_confirmado = NULL WHERE id = ?', [new Date(base + n * 60000).toISOString(), n, i.id]);
      if (vQuarto || vPg) {
        const orig = this.db.get('SELECT * FROM comandas WHERE id = ?', [i.comanda_id]);
        let alvo = orig.status === 'aberta' ? orig : null;
        // Programa pago antes: o tempo a mais vai para a comanda do cliente, se ela ainda estiver aberta.
        if (!alvo && orig.origem_id) {
          const pai = this.db.get("SELECT * FROM comandas WHERE id = ? AND status = 'aberta'", [orig.origem_id]);
          if (pai) alvo = pai;
        }
        const novaComanda = !alvo;
        if (!alvo) {
          let num = `${orig.numero}-T`;
          for (let k = 2; this.db.get("SELECT id FROM comandas WHERE caixa_id = ? AND numero = ? AND status = 'aberta'", [this._caixaAbertoId(), num]); k++) num = `${orig.numero}-T${k}`;
          alvo = this.abrirComanda({ numero: num, cliente: orig.cliente });
        }
        const ultimo = this.db.get('SELECT COALESCE(MAX(id), 0) id FROM itens').id;
        this.lancarPGQuarto({ comanda_id: alvo.id, menina_id: i.menina_id, quarto: i.quarto_ident, tipo: i.quarto_tipo || 'quarto', valor_pg: vPg, valor_quarto: vQuarto, tempo_min: 0 });
        this.db.run('UPDATE itens SET descricao = descricao || ? WHERE id > ? AND comanda_id = ?', [` · mais ${n} min`, ultimo, alvo.id]);
        comandaLancada = { id: alvo.id, numero: alvo.numero, nova: novaComanda };
      }
      this._audit('prorrogar_tempo', 'item', i.id, { descricao: i.descricao, minutos: n, valor_quarto: vQuarto, valor_pg: vPg, comanda: comandaLancada && comandaLancada.numero });
    });
    return { ...this.emAndamento(), comandaLancada };
  }

  // A menina saiu do quarto / voltou da rua.
  encerrarTempo({ item_id }) {
    this._exigeLogin();
    const i = this._itemTempo(item_id);
    this.db.tx(() => {
      this.db.run('UPDATE itens SET encerrado_em = ? WHERE id = ? AND encerrado_em IS NULL', [agora(), i.id]);
      this._audit('encerrar_tempo', 'item', i.id, { descricao: i.descricao });
    });
    return this.emAndamento();
  }

  cancelarItem({ item_id }) {
    this._exigeLogin();
    const item = this.db.get('SELECT * FROM itens WHERE id = ?', [item_id]);
    if (!item || item.cancelado) throw new Error('Item não encontrado.');
    this._comandaAberta(item.comanda_id);
    this.db.tx(() => {
      this.db.run('UPDATE itens SET cancelado = 1 WHERE id = ?', [item.id]);
      this.db.run('UPDATE menina_lanc SET cancelado = 1 WHERE item_id = ?', [item.id]);
      // PG e quarto lançados juntos são cancelados juntos
      const ligados = this.db.all(
        'SELECT id FROM itens WHERE cancelado = 0 AND id != ? AND ((programa_id IS NOT NULL AND programa_id = ?) OR id = ?)',
        [item.id, item.id, item.programa_id || -1]
      );
      for (const l of ligados) {
        this.db.run('UPDATE itens SET cancelado = 1 WHERE id = ?', [l.id]);
        this.db.run('UPDATE menina_lanc SET cancelado = 1 WHERE item_id = ?', [l.id]);
      }
      if (item.produto_id) {
        const p = this.db.get('SELECT controla_estoque FROM produtos WHERE id = ?', [item.produto_id]);
        if (p && p.controla_estoque) {
          this.db.run('UPDATE produtos SET estoque = estoque + ? WHERE id = ?', [item.qtd, item.produto_id]);
          this._movEstoque(item.produto_id, 'estorno', item.qtd, `Cancelado na comanda ${item.comanda_id}`);
        }
      }
      this._audit('cancelar_item', 'item', item.id, { comanda_id: item.comanda_id, descricao: item.descricao, total: item.total });
    });
    return this.comanda(item.comanda_id);
  }

  // recebimentos: [{ categoria: 'bar'|'quarto'|'pg', forma, valor }]
  // Para cada categoria, a soma recebida precisa ser igual ao total da categoria na comanda.
  // A taxa de serviço (quando ligada) vem como categoria 'taxa'. sem_taxa: o cliente não quis pagar a taxa.
  // Com o acréscimo da forma de pagamento ligado, a comanda inteira é paga numa forma só e o acréscimo
  // (porcentagem da forma sobre BAR + QUARTO + PG + taxa) vem como categoria 'acrescimo', na mesma forma.
  fecharComanda({ comanda_id, recebimentos, sem_taxa }) {
    this._exigeLogin();
    this._comandaAberta(comanda_id);
    const c = this.comanda(comanda_id);
    // Se o programa já foi pago antes e o cliente não bebeu nada, a comanda fecha sem receber mais nada.
    if (c.subtotal <= 0 && !(c.pagos_antes && c.pagos_antes.length)) throw new Error('A comanda está vazia. Cancele-a em vez de fechar.');
    const pcs = this._percentuais();
    const ativas = this.formasAtivas();
    const taxa = sem_taxa ? 0 : c.taxa;
    const devido = { bar: c.bar, quarto: c.quarto, pg: c.pg, taxa, acrescimo: 0 };
    const lista = (recebimentos || [])
      .map((r) => {
        if (!(r.categoria in devido)) throw new Error('Categoria inválida.');
        if (!ativas.includes(r.forma)) throw new Error('Forma de pagamento inválida.');
        return { categoria: r.categoria, forma: r.forma, valor: centavos(r.valor) };
      })
      .filter((r) => r.valor > 0);
    const acrModo = c.acr_modo;
    let acr = null;
    if (acrModo === 'desligado') {
      if (lista.some((r) => r.categoria === 'acrescimo')) throw new Error('O acréscimo da forma de pagamento está desligado.');
    } else if (lista.length) {
      const formas = [...new Set(lista.map((r) => r.forma))];
      if (formas.length > 1) throw new Error('Com o acréscimo da forma de pagamento ligado, a comanda é paga numa forma só.');
      const forma = formas[0];
      const base = c.bar + c.quarto + c.pg + taxa;
      acr = { forma, perc: pcs[forma], valor: Math.round((base * pcs[forma]) / 100) };
      devido.acrescimo = acr.valor;
    }
    for (const cat of Object.keys(devido)) {
      const soma = lista.filter((r) => r.categoria === cat).reduce((s, r) => s + r.valor, 0);
      if (soma !== devido[cat]) {
        throw new Error(`${NOME_CAT[cat]}: os pagamentos somam ${(soma / 100).toFixed(2)}, mas o valor é ${(devido[cat] / 100).toFixed(2)}.`);
      }
    }
    // Taxa e acréscimo "só do cliente" são gravados à parte para ficar fora do relatório e do faturamento.
    const soCliente = c.taxa_modo === 'cliente';
    const acrSoCliente = acrModo === 'cliente';
    this.db.tx(() => {
      for (const r of lista) {
        let categoria = r.categoria;
        if (categoria === 'taxa' && soCliente) categoria = 'taxa_cliente';
        if (categoria === 'acrescimo' && acrSoCliente) categoria = 'acrescimo_cliente';
        // As porcentagens de registro da dona não incidem sobre a taxa nem sobre o próprio acréscimo.
        const pc = ['taxa_cliente', 'acrescimo', 'acrescimo_cliente'].includes(categoria) ? 0 : pcs[r.forma];
        this.db.run(
          'INSERT INTO recebimentos (comanda_id, categoria, forma, valor, perc_registro, valor_porcentagem, criado_em) VALUES (?,?,?,?,?,?,?)',
          [comanda_id, categoria, r.forma, r.valor, pc, Math.round((r.valor * pc) / 100), agora()]
        );
      }
      this.db.run(
        "UPDATE comandas SET status = 'fechada', fechada_em = ?, taxa_modo = ?, taxa_perc = ?, taxa_valor = ?, acr_modo = ?, acr_forma = ?, acr_perc = ?, acr_valor = ? WHERE id = ?",
        [agora(), c.taxa_modo, c.taxa_perc, taxa, acrModo, acr ? acr.forma : null, acr ? acr.perc : 0, acr ? acr.valor : 0, comanda_id]
      );
      const det = { recebimentos: lista };
      if (acr) det.acrescimo = { modo: acrModo, forma: acr.forma, perc: acr.perc, valor: acr.valor };
      if (c.taxa_modo !== 'desligada') {
        det.taxa = { modo: c.taxa_modo, perc: c.taxa_perc, valor: taxa };
        if (sem_taxa && c.taxa > 0) det.taxa.dispensada = c.taxa;
      }
      this._audit('fechar_comanda', 'comanda', comanda_id, det);
    });
    return this.comanda(comanda_id);
  }

  cancelarComanda({ comanda_id, motivo }) {
    this._exigeLogin();
    this._comandaAberta(comanda_id);
    const m = texto(motivo, 'motivo do cancelamento');
    this.db.tx(() => {
      for (const i of this.db.all('SELECT * FROM itens WHERE comanda_id = ? AND cancelado = 0 AND produto_id IS NOT NULL', [comanda_id])) {
        const p = this.db.get('SELECT controla_estoque FROM produtos WHERE id = ?', [i.produto_id]);
        if (p && p.controla_estoque) {
          this.db.run('UPDATE produtos SET estoque = estoque + ? WHERE id = ?', [i.qtd, i.produto_id]);
          this._movEstoque(i.produto_id, 'estorno', i.qtd, `Comanda ${comanda_id} cancelada`);
        }
      }
      this.db.run('UPDATE itens SET cancelado = 1 WHERE comanda_id = ?', [comanda_id]);
      this.db.run('UPDATE menina_lanc SET cancelado = 1 WHERE comanda_id = ?', [comanda_id]);
      this.db.run("UPDATE comandas SET status = 'cancelada', fechada_em = ? WHERE id = ?", [agora(), comanda_id]);
      const pagos = this.db.all("SELECT id FROM comandas WHERE origem_id = ? AND status = 'fechada'", [comanda_id]).map((r) => r.id);
      // O programa pago antes continua pago (o dinheiro já entrou); só a parte em aberto é cancelada.
      this._audit('cancelar_comanda', 'comanda', comanda_id, pagos.length ? { programa_pago_antes: pagos } : null, m);
    });
    return this.comanda(comanda_id);
  }

  // ---------- conta das meninas ----------
  // Saldo geral (todas as noites): tudo o que ela tem a receber menos o que já foi pago.
  _saldoMenina(meninaId) {
    const ganho = this.db.get(
      `SELECT COALESCE(SUM(l.valor_menina), 0) v FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id
       WHERE l.menina_id = ? AND l.cancelado = 0 AND c.status = 'fechada'`,
      [meninaId]
    ).v;
    const pago = this.db.get("SELECT COALESCE(SUM(valor), 0) v FROM movimentos WHERE menina_id = ? AND tipo = 'repasse' AND cancelado = 0", [meninaId]).v;
    const ajustes = this.db.get('SELECT COALESCE(SUM(valor), 0) v FROM menina_ajustes WHERE menina_id = ? AND cancelado = 0', [meninaId]).v;
    return { ganho, pago, ajustes, saldo: ganho - pago + ajustes };
  }

  // Lista das meninas com totais do expediente (caixa) e saldo geral.
  resumoMeninas({ caixa_id } = {}) {
    this._exigeLogin();
    const caixa = caixa_id || this._caixaAbertoOuNulo() || (this.db.get('SELECT MAX(id) id FROM caixas') || {}).id;
    const fil = Object.fromEntries(
      (caixa ? this.db.all('SELECT * FROM filipetas WHERE caixa_id = ?', [caixa]) : []).map((f) => [f.menina_id, f])
    );
    return this.db.all('SELECT id, nome, codigo, cpf, ativo, senha_hash IS NOT NULL AS tem_senha FROM meninas WHERE excluida = 0 ORDER BY ativo DESC, nome').map((m) => {
      const e = caixa ? this.extratoMenina({ menina_id: m.id, caixa_id: caixa }) : null;
      return {
        id: m.id, nome: m.nome, codigo: m.codigo, cpf: m.cpf, ativo: m.ativo, tem_senha: m.tem_senha,
        caixa_id: caixa,
        noite: e ? e.resumo : { pg: 0, comissao: 0, total: 0, pago: 0 },
        geral: this._saldoMenina(m.id),
        filipeta: fil[m.id] || null,
      };
    });
  }

  // Extrato cronológico de uma menina num expediente (caixa) ou num período.
  extratoMenina(args) {
    this._exigeLogin();
    return this._extratoMenina(args);
  }

  _extratoMenina({ menina_id, caixa_id, de, ate }) {
    const m = this.db.get('SELECT * FROM meninas WHERE id = ?', [menina_id]);
    if (!m) throw new Error('Menina não encontrada.');
    let filtroL = '';
    let filtroM = '';
    const pL = [m.id];
    const pM = [m.id];
    if (caixa_id) {
      filtroL = ' AND l.caixa_id = ?'; pL.push(caixa_id);
      filtroM = ' AND mv.caixa_id = ?'; pM.push(caixa_id);
    } else if (de && ate) {
      filtroL = ' AND l.criado_em >= ? AND l.criado_em < ?'; pL.push(de, ate);
      filtroM = ' AND mv.criado_em >= ? AND mv.criado_em < ?'; pM.push(de, ate);
    } else throw new Error('Informe o expediente ou o período.');
    const lancs = this.db.all(
      `SELECT l.id, l.criado_em, l.tipo, l.descricao, l.valor_venda, l.valor_menina, l.caixa_id, l.comanda_id, c.numero AS comanda_numero,
              u.nome AS responsavel,
              (SELECT GROUP_CONCAT(DISTINCT r.forma) FROM recebimentos r WHERE r.comanda_id = l.comanda_id
                 AND r.categoria = (SELECT categoria FROM itens WHERE id = l.item_id)) AS formas
       FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id LEFT JOIN usuarios u ON u.id = l.usuario_id
       WHERE l.menina_id = ? AND l.cancelado = 0 AND c.status = 'fechada'${filtroL} ORDER BY l.criado_em, l.id`,
      pL
    );
    const pagamentos = this.db.all(
      `SELECT mv.id, mv.criado_em, mv.valor, mv.forma, mv.descricao, mv.caixa_id, u.nome AS responsavel
       FROM movimentos mv LEFT JOIN usuarios u ON u.id = mv.usuario_id
       WHERE mv.menina_id = ? AND mv.tipo = 'repasse' AND mv.cancelado = 0${filtroM} ORDER BY mv.criado_em, mv.id`,
      pM
    );
    // Os estornados também vêm (riscados na tela), mas não entram nas contas.
    const ajustes = this.db.all(
      `SELECT mv.id, mv.criado_em, mv.tipo, mv.valor, mv.descricao, mv.caixa_id, mv.produto_id, mv.qtd, mv.forma,
              mv.cancelado, mv.cancelado_em, mv.cancel_motivo, u.nome AS responsavel, uc.nome AS cancelado_por_nome
       FROM menina_ajustes mv LEFT JOIN usuarios u ON u.id = mv.usuario_id LEFT JOIN usuarios uc ON uc.id = mv.cancelado_por
       WHERE mv.menina_id = ?${filtroM} ORDER BY mv.criado_em, mv.id`,
      pM
    );
    const validos = ajustes.filter((a) => !a.cancelado);
    const pg = lancs.filter((l) => l.tipo === 'pg').reduce((s, l) => s + l.valor_menina, 0);
    const comissao = lancs.filter((l) => l.tipo === 'comissao').reduce((s, l) => s + l.valor_menina, 0);
    const pago = pagamentos.reduce((s, p) => s + p.valor, 0);
    const ajuste = validos.reduce((s, a) => s + a.valor, 0);
    // Débitos do dia: consumo e dívidas lançados (valor positivo). Recebido: o que ela pagou à casa.
    const debitos = validos.filter((a) => a.tipo === 'consumo' || a.tipo === 'divida').reduce((s, a) => s - a.valor, 0);
    const recebido = validos.filter((a) => a.tipo === 'recebido').reduce((s, a) => s + a.valor, 0);
    let caixa = null;
    if (caixa_id) {
      const c = this.db.get('SELECT id, aberto_em, fechado_em, status FROM caixas WHERE id = ?', [caixa_id]);
      caixa = c && { id: c.id, aberto_em: c.aberto_em, fechado_em: c.fechado_em, status: c.status };
    }
    const filipeta = caixa_id ? this.db.get(
      'SELECT f.*, u.nome AS entregue_por_nome FROM filipetas f LEFT JOIN usuarios u ON u.id = f.entregue_por WHERE caixa_id = ? AND menina_id = ?',
      [caixa_id, m.id]
    ) : null;
    return {
      menina: { id: m.id, nome: m.nome, codigo: m.codigo, cpf: m.cpf },
      caixa,
      lancamentos: lancs,
      pagamentos,
      ajustes,
      resumo: {
        pg, comissao, total: pg + comissao, pago, ajustes: ajuste, debitos, recebido,
        saldo: pg + comissao - pago + ajuste, qtd_pg: lancs.filter((l) => l.tipo === 'pg').length,
      },
      geral: this._saldoMenina(m.id),
      filipeta,
    };
  }

  // Pagamento (repasse) à menina. Em dinheiro sai da gaveta e reduz o esperado; por outro meio, não.
  pagarMenina({ menina_id, valor, forma = 'dinheiro', obs }) {
    this._exigeLogin();
    if (!['dinheiro', 'outro'].includes(forma)) throw new Error('Forma de pagamento inválida.');
    const m = this.db.get('SELECT * FROM meninas WHERE id = ?', [menina_id]);
    if (!m) throw new Error('Escolha a menina.');
    const v = centavos(valor);
    if (v <= 0) throw new Error('Informe um valor maior que zero.');
    const { saldo } = this._saldoMenina(m.id);
    if (v > saldo) throw new Error(`O valor é maior que o saldo de ${m.nome} (${(saldo / 100).toFixed(2)}).`);
    const caixa = this._caixaAbertoId();
    this.db.tx(() => {
      const id = this.db.run(
        "INSERT INTO movimentos (caixa_id, tipo, categoria, valor, forma, descricao, menina_id, usuario_id, criado_em) VALUES (?, 'repasse', 'Pagamento de menina', ?, ?, ?, ?, ?, ?)",
        [caixa, v, forma, String(obs || '').trim() || `Pagamento a ${m.nome}`, m.id, this.usuario.id, agora()]
      );
      this._audit('pagar_menina', 'movimento', id, { menina: m.nome, valor: v, forma });
    });
    return this._saldoMenina(m.id);
  }

  // ---------- acerto de conta da menina (sem mexer na gaveta) ----------
  // Dívida: consumo que ela não pagou, vale, multa etc. Desconta do que ela tem a receber; se passar,
  // ela fica devendo à casa (saldo negativo) até o desconto nas próximas noites ou um acerto.
  lancarDividaMenina({ menina_id, valor, descricao }) {
    this._exigeLogin();
    const m = this._meninaCadastro(menina_id);
    const v = centavos(valor);
    if (v <= 0) throw new Error('Informe um valor maior que zero.');
    const desc = texto(descricao, 'descrição (o que ela está devendo)');
    return this._ajusteMenina(m, 'divida', -v, desc);
  }

  // Crédito a favor da menina fora das comandas (ex.: valor que ficou de fora). Só a dona.
  lancarCreditoMenina({ menina_id, valor, descricao }) {
    this._exigeAdmin();
    const m = this._meninaCadastro(menina_id);
    const v = centavos(valor);
    if (v <= 0) throw new Error('Informe um valor maior que zero.');
    return this._ajusteMenina(m, 'credito', v, texto(descricao, 'descrição'));
  }

  // Zera o saldo (a receber ou a dever) SEM apagar nada e sem tirar dinheiro da gaveta: fica no histórico
  // como "acerto", com motivo, e pode ser desfeito. Só a dona.
  acertarSaldoMenina({ menina_id, motivo }) {
    this._exigeAdmin();
    const m = this._meninaCadastro(menina_id);
    const mot = texto(motivo, 'motivo do acerto');
    const { saldo } = this._saldoMenina(m.id);
    if (!saldo) throw new Error(`O saldo de ${m.nome} já está zerado.`);
    const desc = saldo > 0 ? `Acerto: zerou ${reais(saldo)} a receber — ${mot}` : `Acerto: perdoou dívida de ${reais(-saldo)} — ${mot}`;
    return this._ajusteMenina(m, 'acerto', -saldo, desc);
  }

  // Consumo da menina (salgado, miojo, bebida...) lançado direto na conta dela, fora das comandas.
  // Produto do cadastro (preço do cadastro, baixa no estoque) ou item avulso com valor digitado.
  // Vira débito: desconta do que ela tem a receber; se passar, ela fica devendo à casa.
  lancarConsumoMenina({ menina_id, produto_id, qtd = 1, valor, descricao }) {
    this._exigeLogin();
    const m = this._meninaCadastro(menina_id);
    if (m.excluida) throw new Error(`${m.nome} foi removida. Restaure o cadastro antes de lançar.`);
    const q = inteiro(qtd);
    if (!(q > 0)) throw new Error('Quantidade inválida.');
    let p = null;
    let unit;
    let desc;
    const obs = String(descricao || '').trim();
    if (produto_id) {
      p = this.db.get('SELECT * FROM produtos WHERE id = ? AND ativo = 1', [produto_id]);
      if (!p) throw new Error('Produto não encontrado.');
      if (p.controla_estoque && p.estoque < q) throw new Error(`Estoque insuficiente de ${p.nome} (restam ${p.estoque}).`);
      unit = p.preco;
      desc = `Consumo: ${q}x ${p.nome}${obs ? ` (${obs})` : ''}`;
    } else {
      unit = centavos(valor);
      if (unit <= 0) throw new Error('Informe o valor.');
      desc = `Consumo: ${q > 1 ? `${q}x ` : ''}${texto(obs, 'o que ela consumiu')}`;
    }
    const total = unit * q;
    if (total <= 0) throw new Error('Informe um valor maior que zero.');
    let id;
    this.db.tx(() => {
      id = this.db.run(
        'INSERT INTO menina_ajustes (menina_id, caixa_id, tipo, valor, descricao, produto_id, qtd, usuario_id, criado_em) VALUES (?,?,?,?,?,?,?,?,?)',
        [m.id, this._caixaAbertoOuNulo(), 'consumo', -total, desc, p ? p.id : null, q, this.usuario.id, agora()]
      );
      if (p && p.controla_estoque) {
        this.db.run('UPDATE produtos SET estoque = estoque - ? WHERE id = ?', [q, p.id]);
        this._movEstoque(p.id, 'ajuste', -q, `Consumo de ${m.nome}`);
      }
      this._audit('consumo_menina', 'menina', m.id, { ajuste_id: id, nome: m.nome, produto: p ? p.nome : null, qtd: q, valor: -total, descricao: desc });
    });
    return { ...this._saldoMenina(m.id), ajuste_id: id };
  }

  // A menina paga à casa o que está devendo. O dinheiro entra no caixa aberto como "recebido de menina"
  // (não é venda do bar) e a dívida dela diminui. forma: dinheiro (entra na gaveta e no esperado), pix,
  // debito ou credito.
  receberPagamentoMenina({ menina_id, valor, forma = 'dinheiro', obs }) {
    this._exigeLogin();
    const m = this._meninaCadastro(menina_id);
    if (!this.formasAtivas().includes(forma)) throw new Error('Forma de pagamento inválida.');
    const v = centavos(valor);
    if (v <= 0) throw new Error('Informe um valor maior que zero.');
    const { saldo } = this._saldoMenina(m.id);
    if (saldo >= 0) throw new Error(`${m.nome} não está devendo à casa.`);
    if (v > -saldo) throw new Error(`O valor é maior que a dívida de ${m.nome} (${reais(-saldo)}).`);
    const caixa = this._caixaAbertoId();
    const desc = String(obs || '').trim() || `Pagamento de dívida de ${m.nome}`;
    let id;
    this.db.tx(() => {
      const mov = this.db.run(
        "INSERT INTO movimentos (caixa_id, tipo, categoria, valor, forma, descricao, menina_id, usuario_id, criado_em) VALUES (?, 'recebimento_menina', 'Recebido de menina', ?, ?, ?, ?, ?, ?)",
        [caixa, v, forma, desc, m.id, this.usuario.id, agora()]
      );
      id = this.db.run(
        'INSERT INTO menina_ajustes (menina_id, caixa_id, tipo, valor, descricao, movimento_id, forma, usuario_id, criado_em) VALUES (?,?,?,?,?,?,?,?,?)',
        [m.id, caixa, 'recebido', v, `Pagou à casa (${forma === 'dinheiro' ? 'dinheiro' : forma === 'pix' ? 'Pix' : forma === 'debito' ? 'débito' : 'crédito'})`, mov, forma, this.usuario.id, agora()]
      );
      this._audit('receber_menina', 'menina', m.id, { ajuste_id: id, movimento_id: mov, nome: m.nome, valor: v, forma });
    });
    return { ...this._saldoMenina(m.id), ajuste_id: id };
  }

  // Estorno: desfaz um lançamento feito por engano (consumo, dívida, crédito, acerto ou pagamento recebido).
  // Nada é apagado: a linha fica riscada no histórico, com quem estornou, quando e o motivo.
  // A dona estorna qualquer um. A gerente só consumo e dívida lançados no caixa aberto.
  // Consumo de produto devolve ao estoque; pagamento recebido sai do caixa junto.
  cancelarAjusteMenina({ id, motivo }) {
    this._exigeLogin();
    const mot = texto(motivo, 'motivo');
    const a = this.db.get('SELECT * FROM menina_ajustes WHERE id = ?', [id]);
    if (!a) throw new Error('Lançamento não encontrado.');
    if (a.cancelado) throw new Error('Esse lançamento já foi cancelado (estornado).');
    if (!this._ehAdmin()) {
      const aberto = this._caixaAbertoOuNulo();
      if (!['consumo', 'divida'].includes(a.tipo) || !aberto || a.caixa_id !== aberto) {
        throw new Error('Só a dona pode estornar este lançamento.');
      }
    }
    this.db.tx(() => {
      this.db.run('UPDATE menina_ajustes SET cancelado = 1, cancelado_em = ?, cancelado_por = ?, cancel_motivo = ? WHERE id = ?', [agora(), this.usuario.id, mot, a.id]);
      if (a.tipo === 'consumo' && a.produto_id && a.qtd) {
        const p = this.db.get('SELECT controla_estoque FROM produtos WHERE id = ?', [a.produto_id]);
        if (p && p.controla_estoque) {
          this.db.run('UPDATE produtos SET estoque = estoque + ? WHERE id = ?', [a.qtd, a.produto_id]);
          this._movEstoque(a.produto_id, 'ajuste', a.qtd, 'Estorno de consumo de menina');
        }
      }
      if (a.tipo === 'recebido' && a.movimento_id) {
        this.db.run('UPDATE movimentos SET cancelado = 1 WHERE id = ?', [a.movimento_id]);
      }
      this._audit('cancelar_ajuste_menina', 'menina', a.menina_id, { ajuste_id: a.id, tipo: a.tipo, valor: a.valor, descricao: a.descricao }, mot);
    });
    return this._saldoMenina(a.menina_id);
  }

  // Mesmo que cancelarAjusteMenina (nome usado na tela: "Estornar").
  estornarLancamentoMenina(args) {
    return this.cancelarAjusteMenina(args);
  }

  _meninaCadastro(id) {
    const m = this.db.get('SELECT * FROM meninas WHERE id = ?', [id]);
    if (!m) throw new Error('Escolha a menina.');
    return m;
  }

  _ajusteMenina(m, tipo, valor, descricao) {
    this.db.tx(() => {
      const id = this.db.run(
        'INSERT INTO menina_ajustes (menina_id, caixa_id, tipo, valor, descricao, usuario_id, criado_em) VALUES (?,?,?,?,?,?,?)',
        [m.id, this._caixaAbertoOuNulo(), tipo, valor, descricao, this.usuario.id, agora()]
      );
      this._audit(`${tipo}_menina`, 'menina', m.id, { ajuste_id: id, nome: m.nome, valor, descricao });
    });
    return this._saldoMenina(m.id);
  }

  // ---------- histórico detalhado da menina ----------
  // Tudo o que aconteceu com ela no período, separado por dia (dia do expediente em que foi lançado):
  // PGs (valor do programa e a parte dela), quartos/saídas, comissões de bebida, pagamentos recebidos,
  // dívidas/consumos, acertos e o saldo dia a dia. Também mostra o que está em comanda ainda aberta
  // (consumação/programa ainda não pago pelo cliente). Funciona para meninas removidas também.
  historicoMenina({ menina_id, de, ate }) {
    this._exigeLogin();
    const m = this.db.get('SELECT id, nome, codigo, cpf, ativo, excluida, excluida_em FROM meninas WHERE id = ?', [menina_id]);
    if (!m) throw new Error('Menina não encontrada.');
    if (!de || !ate) throw new Error('Informe o período.');
    const diaLocal = (iso) => {
      const d = new Date(iso);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const aberturas = new Map(this.db.all('SELECT id, aberto_em FROM caixas').map((c) => [c.id, c.aberto_em]));
    const diaDe = (caixaId, iso) => diaLocal(aberturas.get(caixaId) || iso);
    const linhas = [];

    // PG e comissão (comandas fechadas), com o valor cobrado do cliente e a parte dela
    for (const l of this.db.all(
      `SELECT l.id, l.criado_em, l.tipo, l.descricao, l.valor_venda, l.valor_menina, l.caixa_id, c.numero AS comanda_numero, u.nome AS responsavel
       FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id LEFT JOIN usuarios u ON u.id = l.usuario_id
       WHERE l.menina_id = ? AND l.cancelado = 0 AND c.status = 'fechada' AND l.criado_em >= ? AND l.criado_em < ?`,
      [m.id, de, ate]
    )) {
      linhas.push({ origem: 'lanc', id: l.id, criado_em: l.criado_em, dia: diaDe(l.caixa_id, l.criado_em), caixa_id: l.caixa_id, tipo: l.tipo,
        descricao: l.descricao, comanda_numero: l.comanda_numero, valor_venda: l.valor_venda, valor: l.valor_menina, responsavel: l.responsavel });
    }
    // Quartos e saídas dela (informativo: o valor é da casa, não entra no saldo dela)
    for (const i of this.db.all(
      `SELECT i.id, i.criado_em, i.descricao, i.total, i.quarto_tipo, i.tempo_min, c.caixa_id, c.numero AS comanda_numero
       FROM itens i JOIN comandas c ON c.id = i.comanda_id
       WHERE i.menina_id = ? AND i.categoria = 'quarto' AND i.cancelado = 0 AND c.status = 'fechada' AND i.criado_em >= ? AND i.criado_em < ?`,
      [m.id, de, ate]
    )) {
      linhas.push({ origem: 'item', id: i.id, criado_em: i.criado_em, dia: diaDe(i.caixa_id, i.criado_em), caixa_id: i.caixa_id,
        tipo: i.quarto_tipo === 'saida' ? 'saida' : 'quarto', descricao: i.descricao + (i.tempo_min ? ` (${i.tempo_min} min)` : ''),
        comanda_numero: i.comanda_numero, valor_venda: i.total, valor: 0, responsavel: null });
    }
    // Pagamentos feitos a ela
    for (const p of this.db.all(
      `SELECT mv.id, mv.criado_em, mv.valor, mv.forma, mv.descricao, mv.caixa_id, u.nome AS responsavel
       FROM movimentos mv LEFT JOIN usuarios u ON u.id = mv.usuario_id
       WHERE mv.menina_id = ? AND mv.tipo = 'repasse' AND mv.cancelado = 0 AND mv.criado_em >= ? AND mv.criado_em < ?`,
      [m.id, de, ate]
    )) {
      linhas.push({ origem: 'pagamento', id: p.id, criado_em: p.criado_em, dia: diaDe(p.caixa_id, p.criado_em), caixa_id: p.caixa_id, tipo: 'pagamento',
        descricao: p.descricao + (p.forma !== 'dinheiro' ? ' (outro meio)' : ''), valor: -p.valor, responsavel: p.responsavel });
    }
    // Dívidas, créditos e acertos (os cancelados aparecem riscados, sem contar)
    for (const a of this.db.all(
      `SELECT a.*, u.nome AS responsavel, uc.nome AS cancelado_por_nome FROM menina_ajustes a
       LEFT JOIN usuarios u ON u.id = a.usuario_id LEFT JOIN usuarios uc ON uc.id = a.cancelado_por
       WHERE a.menina_id = ? AND a.criado_em >= ? AND a.criado_em < ?`,
      [m.id, de, ate]
    )) {
      linhas.push({ origem: 'ajuste', id: a.id, criado_em: a.criado_em, dia: diaDe(a.caixa_id, a.criado_em), caixa_id: a.caixa_id, tipo: a.tipo,
        descricao: a.descricao, valor: a.valor, responsavel: a.responsavel, cancelado: a.cancelado ? 1 : 0,
        cancelamento: a.cancelado ? { em: a.cancelado_em, por: a.cancelado_por_nome, motivo: a.cancel_motivo } : null });
    }
    linhas.sort((x, y) => (x.dia < y.dia ? -1 : x.dia > y.dia ? 1 : x.criado_em < y.criado_em ? -1 : x.criado_em > y.criado_em ? 1 : 0));

    // Saldo antes do período (mesmas regras do saldo geral)
    const antes = (sql) => this.db.get(sql, [m.id, de]).v;
    const saldoAnterior =
      antes(`SELECT COALESCE(SUM(l.valor_menina),0) v FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id
             WHERE l.menina_id = ? AND l.cancelado = 0 AND c.status = 'fechada' AND l.criado_em < ?`) -
      antes("SELECT COALESCE(SUM(valor),0) v FROM movimentos WHERE menina_id = ? AND tipo = 'repasse' AND cancelado = 0 AND criado_em < ?") +
      antes('SELECT COALESCE(SUM(valor),0) v FROM menina_ajustes WHERE menina_id = ? AND cancelado = 0 AND criado_em < ?');

    const vazio = () => ({ qtd_pg: 0, pg_cliente: 0, pg: 0, comissao: 0, qtd_bebidas: 0, quartos: 0, saidas: 0, quarto_valor: 0,
      pago: 0, dividas: 0, consumos: 0, recebido: 0, creditos: 0, acertos: 0, saldo_dia: 0 });
    const somar = (t, l) => {
      if (l.cancelado) return;
      if (l.tipo === 'pg') { t.qtd_pg++; t.pg_cliente += l.valor_venda; t.pg += l.valor; }
      else if (l.tipo === 'comissao') { t.qtd_bebidas++; t.comissao += l.valor; }
      else if (l.tipo === 'quarto') { t.quartos++; t.quarto_valor += l.valor_venda; }
      else if (l.tipo === 'saida') { t.saidas++; t.quarto_valor += l.valor_venda; }
      else if (l.tipo === 'pagamento') t.pago += -l.valor;
      else if (l.tipo === 'divida') t.dividas += -l.valor;
      else if (l.tipo === 'consumo') t.consumos += -l.valor;
      else if (l.tipo === 'recebido') t.recebido += l.valor;
      else if (l.tipo === 'credito') t.creditos += l.valor;
      else if (l.tipo === 'acerto') t.acertos += l.valor;
      t.saldo_dia += l.valor;
    };
    const porDia = new Map();
    const totais = vazio();
    for (const l of linhas) {
      if (!porDia.has(l.dia)) porDia.set(l.dia, { dia: l.dia, ...vazio(), linhas: [] });
      const d = porDia.get(l.dia);
      d.linhas.push(l);
      somar(d, l);
      somar(totais, l);
    }
    let acumulado = saldoAnterior;
    const dias = [...porDia.values()].map((d) => {
      acumulado += d.saldo_dia;
      return { ...d, saldo_acumulado: acumulado };
    });

    // Em comanda ainda aberta: cliente ainda não pagou, ainda não entrou no saldo dela
    const pendentes = this.db.all(
      `SELECT l.id, l.criado_em, l.tipo, l.descricao, l.valor_venda, l.valor_menina AS valor, c.numero AS comanda_numero
       FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id
       WHERE l.menina_id = ? AND l.cancelado = 0 AND c.status = 'aberta' ORDER BY l.criado_em`,
      [m.id]
    );

    return {
      menina: m,
      periodo: { de, ate },
      saldo_anterior: saldoAnterior,
      saldo_final: acumulado,
      totais,
      dias,
      pendentes,
      geral: this._saldoMenina(m.id),
    };
  }

  // Filipetas: geradas no fechamento do caixa. Ficam pendentes até a entrega.
  listarFilipetas({ status } = {}) {
    this._exigeLogin();
    const params = [];
    let where = '1=1';
    if (status) { where += ' AND f.status = ?'; params.push(status); }
    return this.db.all(
      `SELECT f.*, m.nome AS menina_nome, m.codigo, c.aberto_em, c.fechado_em, u.nome AS entregue_por_nome
       FROM filipetas f JOIN meninas m ON m.id = f.menina_id JOIN caixas c ON c.id = f.caixa_id
       LEFT JOIN usuarios u ON u.id = f.entregue_por
       WHERE ${where} ORDER BY f.caixa_id DESC, m.nome LIMIT 500`,
      params
    ).map((f) => ({ ...f, total: this.extratoMenina({ menina_id: f.menina_id, caixa_id: f.caixa_id }).resumo.total }));
  }

  _filipeta(caixa_id, menina_id) {
    const f = this.db.get('SELECT * FROM filipetas WHERE caixa_id = ? AND menina_id = ?', [caixa_id, menina_id]);
    if (!f) throw new Error('A filipeta só existe depois que o caixa é fechado.');
    return f;
  }

  marcarFilipetaImpressa({ caixa_id, menina_id }) {
    this._exigeLogin();
    this._filipeta(caixa_id, menina_id);
    this.db.tx(() => {
      this.db.run('UPDATE filipetas SET impressoes = impressoes + 1, impressa_em = ? WHERE caixa_id = ? AND menina_id = ?', [agora(), caixa_id, menina_id]);
      this._audit('imprimir_filipeta', 'filipeta', menina_id, { caixa_id });
    });
    return this.extratoMenina({ menina_id, caixa_id });
  }

  entregarFilipeta({ caixa_id, menina_id, ciencia, obs }) {
    this._exigeLogin();
    const f = this._filipeta(caixa_id, menina_id);
    if (f.status === 'entregue') throw new Error('Esta filipeta já foi entregue.');
    this.db.tx(() => {
      this.db.run("UPDATE filipetas SET status = 'entregue', entregue_em = ?, entregue_por = ?, ciencia = ?, obs = ? WHERE caixa_id = ? AND menina_id = ?", [
        agora(), this.usuario.id, ciencia ? 1 : 0, String(obs || ''), caixa_id, menina_id,
      ]);
      this._audit('entregar_filipeta', 'filipeta', menina_id, { caixa_id, ciencia: !!ciencia }, obs || null);
    });
    return this.extratoMenina({ menina_id, caixa_id });
  }

  // ---------- comissão do gerente ----------
  listarGerentes() {
    this._exigeLogin();
    const rows = this.db.all("SELECT id, nome, login, perfil, ativo FROM usuarios WHERE perfil = 'gerente' ORDER BY nome");
    return this._ehAdmin() ? rows : rows.filter((u) => u.id === this.usuario.id);
  }

  // Comissão de um caixa (expediente) para quem o abriu.
  // Base do BAR = BAR − comissões de bebida das meninas. QUARTO entra inteiro. PG nunca entra.
  _comissaoCaixa(caixaId, cfg = this._config()) {
    const t = this._totaisCaixa(caixaId);
    const comMeninas = this.db.get(
      `SELECT COALESCE(SUM(l.valor_menina), 0) v FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id
       WHERE l.caixa_id = ? AND l.tipo = 'comissao' AND l.cancelado = 0 AND c.status = 'fechada'`,
      [caixaId]
    ).v;
    // A comissão de bebida (sobre o BAR) só conta se a dona tiver ligado nas Configurações.
    const bebidaAtiva = cfg.com_gerente_bebida_ativa === '1';
    const pb = bebidaAtiva ? Number(cfg.com_gerente_bar || 0) : 0;
    const pq = Number(cfg.com_gerente_quarto || 0);
    const baseBar = Math.max(0, t.bar - comMeninas);
    const comBar = Math.round((baseBar * pb) / 100);
    const comQuarto = Math.round((t.quarto * pq) / 100);
    return {
      bar: t.bar, comissoes_meninas: comMeninas, base_bar: baseBar, perc_bar: pb, comissao_bar: comBar, bebida_ativa: bebidaAtiva,
      quarto: t.quarto, perc_quarto: pq, comissao_quarto: comQuarto, total: comBar + comQuarto,
    };
  }

  comissaoGerente({ gerente_id, de, ate }) {
    this._exigeLogin();
    const gid = Number(gerente_id || this.usuario.id);
    if (!this._ehAdmin() && gid !== this.usuario.id) throw new Error('Você só pode ver a sua própria comissão.');
    const g = this.db.get('SELECT id, nome FROM usuarios WHERE id = ?', [gid]);
    if (!g) throw new Error('Gerente não encontrado.');
    const cfg = this._config();
    const params = [gid];
    let where = 'usuario_id = ?';
    if (de && ate) { where += ' AND aberto_em >= ? AND aberto_em < ?'; params.push(de, ate); }
    const caixas = this.db.all(`SELECT id, aberto_em, fechado_em, status FROM caixas WHERE ${where} ORDER BY id`, params).map((c) => ({
      ...c, ...this._comissaoCaixa(c.id, cfg),
    }));
    const soma = (k) => caixas.reduce((s, c) => s + c[k], 0);
    // Saldo geral (todas as datas) para não pagar duas vezes.
    const geralGerado = this.db.all('SELECT id FROM caixas WHERE usuario_id = ?', [gid]).reduce((s, c) => s + this._comissaoCaixa(c.id, cfg).total, 0);
    const pagamentos = this.db.all(
      `SELECT p.id, p.valor, p.forma, p.obs, p.criado_em, p.caixa_id, u.nome AS responsavel FROM gerente_pag p
       LEFT JOIN usuarios u ON u.id = p.usuario_id WHERE p.gerente_id = ? AND p.cancelado = 0 ORDER BY p.criado_em DESC`,
      [gid]
    );
    const pago = pagamentos.reduce((s, p) => s + p.valor, 0);
    return {
      gerente: g,
      config: { perc_bar: Number(cfg.com_gerente_bar || 0), perc_quarto: Number(cfg.com_gerente_quarto || 0), bebida_ativa: cfg.com_gerente_bebida_ativa === '1' },
      caixas,
      periodo: {
        bar: soma('bar'), comissoes_meninas: soma('comissoes_meninas'), base_bar: soma('base_bar'), comissao_bar: soma('comissao_bar'),
        quarto: soma('quarto'), comissao_quarto: soma('comissao_quarto'), total: soma('total'),
      },
      geral: { gerado: geralGerado, pago, pendente: geralGerado - pago },
      pagamentos,
    };
  }

  // Pagamento da comissão do gerente (só a dona). Em dinheiro da gaveta, precisa de caixa aberto e reduz o esperado.
  pagarGerente({ gerente_id, valor, forma = 'outro', obs }) {
    this._exigeAdmin();
    if (!['dinheiro', 'outro'].includes(forma)) throw new Error('Forma de pagamento inválida.');
    const v = centavos(valor);
    if (v <= 0) throw new Error('Informe um valor maior que zero.');
    const c = this.comissaoGerente({ gerente_id });
    if (v > c.geral.pendente) throw new Error(`O valor é maior que o pendente do gerente (${(c.geral.pendente / 100).toFixed(2)}).`);
    const caixa = forma === 'dinheiro' ? this._caixaAbertoId() : this._caixaAbertoOuNulo();
    this.db.tx(() => {
      const id = this.db.run('INSERT INTO gerente_pag (gerente_id, valor, forma, caixa_id, obs, usuario_id, criado_em) VALUES (?,?,?,?,?,?,?)', [
        c.gerente.id, v, forma, caixa, String(obs || ''), this.usuario.id, agora(),
      ]);
      this._audit('pagar_gerente', 'gerente_pag', id, { gerente: c.gerente.nome, valor: v, forma });
    });
    return this.comissaoGerente({ gerente_id });
  }

  // ---------- painel das meninas (celular) ----------
  // Estas funções não usam a sessão do caixa: cada celular tem a sua própria sessão no servidor do painel.
  painelLogin({ login, senha }) {
    const l = String(login || '').trim();
    const digitos = l.replace(/\D/g, '');
    let m = this.db.get('SELECT * FROM meninas WHERE UPPER(codigo) = UPPER(?) AND excluida = 0', [l]);
    if (!m && digitos.length === 11) m = this.db.get('SELECT * FROM meninas WHERE cpf = ? AND excluida = 0', [formatarCpf(digitos)]);
    if (!m || !m.ativo || m.excluida || !m.senha_hash || !confereSenha(senha, m.senha_hash)) throw new Error('Código/CPF ou senha incorretos.');
    this.db.run(
      'INSERT INTO auditoria (criado_em, usuario_id, usuario_nome, acao, entidade, entidade_id) VALUES (?, NULL, ?, ?, ?, ?)',
      [agora(), `painel: ${m.nome}`, 'login_painel', 'menina', m.id]
    );
    return { id: m.id, nome: m.nome };
  }

  // Tudo o que o painel mostra, somente da própria menina.
  painelDados(meninaId, { caixa_id } = {}) {
    const m = this.db.get('SELECT id, nome, codigo, ativo FROM meninas WHERE id = ?', [meninaId]);
    if (!m || !m.ativo) throw new Error('Acesso desativado.');
    const dias = this.db.all(
      `SELECT x.id, x.aberto_em, x.fechado_em, x.status FROM caixas x
       WHERE x.status = 'aberto' OR EXISTS (SELECT 1 FROM menina_lanc l WHERE l.caixa_id = x.id AND l.menina_id = ? AND l.cancelado = 0)
          OR EXISTS (SELECT 1 FROM movimentos mv WHERE mv.caixa_id = x.id AND mv.menina_id = ? AND mv.tipo = 'repasse' AND mv.cancelado = 0)
          OR EXISTS (SELECT 1 FROM menina_ajustes a WHERE a.caixa_id = x.id AND a.menina_id = ? AND a.cancelado = 0)
       ORDER BY x.id DESC LIMIT 60`,
      [m.id, m.id, m.id]
    ).map((c) => ({ ...c, resumo: this._extratoMenina({ menina_id: m.id, caixa_id: c.id }).resumo }));
    const escolhido = Number(caixa_id) && dias.some((d) => d.id === Number(caixa_id)) ? Number(caixa_id) : dias[0] && dias[0].id;
    const atual = escolhido ? this._extratoMenina({ menina_id: m.id, caixa_id: escolhido }) : null;
    const limpar = (e) => e && {
      caixa: e.caixa,
      resumo: e.resumo,
      lancamentos: e.lancamentos.map((l) => ({ id: l.id, criado_em: l.criado_em, tipo: l.tipo, descricao: l.descricao, valor: l.valor_menina })),
      pagamentos: e.pagamentos.map((p) => ({ id: p.id, criado_em: p.criado_em, valor: p.valor })),
      ajustes: e.ajustes.map((a) => ({ id: a.id, criado_em: a.criado_em, tipo: a.tipo, descricao: a.descricao, valor: a.valor })),
    };
    return {
      menina: { nome: m.nome, codigo: m.codigo },
      empresa: this.marca(),
      saldo: this._saldoMenina(m.id),
      atual: limpar(atual),
      dias: dias.map((d) => ({ id: d.id, aberto_em: d.aberto_em, status: d.status, total: d.resumo.total, qtd_pg: d.resumo.qtd_pg })),
      atualizado_em: agora(),
    };
  }

  // ---------- relatórios ----------
  relatorio({ de, ate }) {
    this._exigeLogin();
    if (!de || !ate) throw new Error('Informe o período.');
    const p = [de, ate];
    const filtro = "c.status = 'fechada' AND c.fechada_em >= ? AND c.fechada_em < ?";
    const linhas = this.db.all(
      // A taxa de serviço e o acréscimo "só do cliente" ficam fora do relatório.
      `SELECT r.categoria, r.forma, SUM(r.valor) valor FROM recebimentos r JOIN comandas c ON c.id = r.comanda_id
       WHERE ${filtro} AND r.categoria NOT IN ('taxa_cliente', 'acrescimo_cliente') GROUP BY r.categoria, r.forma`,
      p
    );
    const cat = { bar: 0, quarto: 0, pg: 0, taxa: 0, acrescimo: 0 };
    const forma = { dinheiro: 0, pix: 0, debito: 0, credito: 0 };
    for (const l of linhas) { cat[l.categoria] += l.valor; forma[l.forma] += l.valor; }
    const produtos = this.db.all(
      `SELECT i.descricao, SUM(i.qtd) qtd, SUM(i.total) total FROM itens i JOIN comandas c ON c.id = i.comanda_id
       WHERE ${filtro} AND i.cancelado = 0 AND i.categoria = 'bar' GROUP BY i.descricao ORDER BY total DESC`,
      p
    );
    const quartos = this.db.all(
      `SELECT COALESCE(NULLIF(i.quarto_ident, ''), '(sem número)') AS nome, COUNT(i.id) qtd, SUM(i.total) total
       FROM itens i JOIN comandas c ON c.id = i.comanda_id
       WHERE ${filtro} AND i.cancelado = 0 AND i.categoria = 'quarto' AND COALESCE(i.quarto_tipo, 'quarto') = 'quarto' GROUP BY nome ORDER BY nome`,
      p
    );
    // Quantas operações foram QUARTO e quantas SAÍDA (no geral e por menina)
    const quartoSaida = { quarto: { qtd: 0, total: 0 }, saida: { qtd: 0, total: 0 } };
    for (const q of this.db.all(
      `SELECT COALESCE(i.quarto_tipo, 'quarto') qt, COUNT(i.id) qtd, SUM(i.total) total FROM itens i JOIN comandas c ON c.id = i.comanda_id
       WHERE ${filtro} AND i.cancelado = 0 AND i.categoria = 'quarto' GROUP BY qt`,
      p
    )) quartoSaida[q.qt] = { qtd: q.qtd, total: q.total };
    const qsMenina = {};
    for (const q of this.db.all(
      `SELECT i.menina_id, SUM(CASE WHEN COALESCE(i.quarto_tipo,'quarto')='quarto' THEN 1 ELSE 0 END) qtd_quarto,
              SUM(CASE WHEN i.quarto_tipo='saida' THEN 1 ELSE 0 END) qtd_saida
       FROM itens i JOIN comandas c ON c.id = i.comanda_id
       WHERE ${filtro} AND i.cancelado = 0 AND i.categoria = 'quarto' AND i.menina_id IS NOT NULL GROUP BY i.menina_id`,
      p
    )) qsMenina[q.menina_id] = q;
    const meninas = this.db.all(
      `SELECT m.id, m.nome, m.codigo,
              SUM(CASE WHEN l.tipo='pg' THEN 1 ELSE 0 END) qtd_pg,
              COALESCE(SUM(CASE WHEN l.tipo='pg' THEN l.valor_menina END),0) pg,
              COALESCE(SUM(CASE WHEN l.tipo='comissao' THEN l.valor_menina END),0) comissao
       FROM menina_lanc l JOIN comandas c ON c.id = l.comanda_id JOIN meninas m ON m.id = l.menina_id
       WHERE ${filtro} AND l.cancelado = 0 GROUP BY m.id ORDER BY m.nome`,
      p
    ).map((m) => ({ ...m, total: m.pg + m.comissao, qtd_quarto: (qsMenina[m.id] || {}).qtd_quarto || 0, qtd_saida: (qsMenina[m.id] || {}).qtd_saida || 0 }));
    const pagos = this.db.get(
      "SELECT COALESCE(SUM(valor),0) v FROM movimentos WHERE tipo = 'repasse' AND cancelado = 0 AND criado_em >= ? AND criado_em < ?",
      p
    ).v;
    // Dívidas que as meninas pagaram à casa (consumo, vale): entra no caixa, mas não é venda do bar.
    const recebidoMeninas = this.db.get(
      "SELECT COALESCE(SUM(valor),0) v FROM movimentos WHERE tipo = 'recebimento_menina' AND cancelado = 0 AND criado_em >= ? AND criado_em < ?",
      p
    ).v;
    // O programa pago antes não conta como outra comanda.
    const comandas = this.db.get(`SELECT COUNT(*) n FROM comandas c WHERE ${filtro} AND c.origem_id IS NULL`, p).n;
    const retiradas = this.db.all(
      `SELECT m.categoria, COUNT(*) qtd, SUM(m.valor) total FROM movimentos m
       WHERE m.tipo = 'retirada' AND m.cancelado = 0 AND m.criado_em >= ? AND m.criado_em < ? GROUP BY m.categoria ORDER BY total DESC`,
      p
    );
    const r = {
      de, ate, comandas, produtos, quartos, quartoSaida, retiradas,
      meninas,
      meninasTotal: {
        pg: meninas.reduce((t, m) => t + m.pg, 0),
        comissao: meninas.reduce((t, m) => t + m.comissao, 0),
        total: meninas.reduce((t, m) => t + m.total, 0),
        pago: pagos,
        recebido: recebidoMeninas,
      },
      bar: cat.bar, quarto: cat.quarto, pg: cat.pg, taxa: cat.taxa, acrescimo: cat.acrescimo,
      casa: cat.bar + cat.quarto + cat.taxa + cat.acrescimo, total: cat.bar + cat.quarto + cat.pg + cat.taxa + cat.acrescimo,
      cartao: forma.debito + forma.credito, debito: forma.debito, credito: forma.credito, pix: forma.pix,
    };
    if (this._ehAdmin()) {
      r.dinheiro = forma.dinheiro;
      // Comissão do gerente dos expedientes abertos no período.
      const cfg = this._config();
      const g = { base_bar: 0, comissao_bar: 0, quarto: 0, comissao_quarto: 0, total: 0, comissoes_meninas: 0 };
      for (const c of this.db.all('SELECT id FROM caixas WHERE aberto_em >= ? AND aberto_em < ?', p)) {
        const x = this._comissaoCaixa(c.id, cfg);
        for (const k of Object.keys(g)) g[k] += x[k];
      }
      r.gerente = { ...g, perc_bar: Number(cfg.com_gerente_bar || 0), perc_quarto: Number(cfg.com_gerente_quarto || 0) };
    }
    return r;
  }

  // Porcentagens registradas à parte (somente consulta da dona; não mexem no caixa).
  relatorioPorcentagens({ de, ate }) {
    this._exigeAdmin();
    if (!de || !ate) throw new Error('Informe o período.');
    const linhas = this.db.all(
      `SELECT r.categoria, r.forma, r.perc_registro perc, COUNT(*) qtd, SUM(r.valor) valor, SUM(r.valor_porcentagem) porcentagem
       FROM recebimentos r JOIN comandas c ON c.id = r.comanda_id
       WHERE c.status = 'fechada' AND c.fechada_em >= ? AND c.fechada_em < ?
         AND r.categoria NOT IN ('taxa_cliente', 'acrescimo', 'acrescimo_cliente')
       GROUP BY r.categoria, r.forma, r.perc_registro ORDER BY r.categoria, r.forma`,
      [de, ate]
    );
    return { de, ate, linhas, total: linhas.reduce((s, l) => s + l.porcentagem, 0) };
  }

  auditoria({ limite = 300, entidade } = {}) {
    this._exigeAdmin();
    const params = [];
    let where = '1=1';
    if (entidade) { where += ' AND entidade = ?'; params.push(entidade); }
    params.push(Math.min(Number(limite) || 300, 2000));
    return this.db.all(`SELECT * FROM auditoria WHERE ${where} ORDER BY id DESC LIMIT ?`, params);
  }
}

module.exports = { numeroComanda, Api, FORMAS, CATEGORIAS, NOME_CAT, TAXA_MODOS, ACR_MODOS, CATEGORIAS_RETIRADA, hashSenha, confereSenha };
