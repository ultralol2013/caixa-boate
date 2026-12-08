// Ativação offline do sistema, com assinatura criptográfica (Ed25519).
//
// Como funciona, em resumo:
// - Cada computador gera um "código da máquina" preso ao hardware dele.
// - A dona passa esse código para o Jhou. No computador do Jhou, um programa à parte
//   (a pasta "gerador", que NÃO vai no instalador do cliente) tem a CHAVE PRIVADA e
//   assina uma licença só para aquela máquina (com tipo e validade, se quiser).
// - O cliente digita o código de ativação. O app confere a assinatura com a CHAVE PÚBLICA
//   (que fica embutida aqui) e libera o sistema. Sem a chave privada, ninguém consegue
//   gerar um código válido.
//
// Nenhuma proteção offline é 100% inquebrável (quem tem o computador pode, com esforço,
// mexer no programa), mas sem a chave privada não dá para FORJAR uma ativação, e a licença
// não serve em outra máquina. Veja gerador/LEIAME-GERADOR.md.

const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Chave pública do sistema (a privada fica só no gerador do Jhou).
const CHAVE_PUBLICA_B64 = 'MCowBQYDK2VwAyEA6yVRflk3B0tDql19sXAo2q/l1nO9MHYyniQtm93tKaI=';

const TIPOS = { completa: 'Completa', teste: 'Teste', anual: 'Anual', mensal: 'Mensal' };
const FOLGA_RELOGIO_MS = 36 * 60 * 60 * 1000; // tolera o relógio atrasar até 36h (fuso, horário de verão)
const TOLERANCIA_DIAS = 15; // plano mensal: depois de vencer, ainda funciona por 15 dias (com aviso) antes de bloquear

function chavePublica() {
  return crypto.createPublicKey({ key: Buffer.from(CHAVE_PUBLICA_B64, 'base64'), format: 'der', type: 'spki' });
}

// Identificação do hardware: junta dados estáveis da máquina e resume em um código curto.
// No Windows usa a identificação da instalação do Windows (MachineGuid), o número de série
// do disco C: e o processador. Não usa a placa de rede, porque o Windows esconde a placa
// quando o cabo está desligado ou o Wi-Fi desativado, e o código mudaria à toa.
let cacheMaquina = null;
function dadosWindows() {
  const { execFileSync } = require('child_process');
  const rodar = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    } catch {
      return '';
    }
  };
  const guid = (/MachineGuid\s+REG_SZ\s+([0-9a-f-]{36})/i.exec(rodar('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'])) || [])[1];
  const serie = (/([0-9A-F]{4}-[0-9A-F]{4})/i.exec(rodar('cmd', ['/d', '/c', 'vol', 'C:'])) || [])[1];
  if (!guid) return null;
  const cpu = (os.cpus()[0] || {}).model || '';
  return ['win', os.arch(), cpu.trim(), guid.toLowerCase(), (serie || '').toUpperCase()].join('|');
}
function dadosMaquina() {
  if (cacheMaquina) return cacheMaquina;
  if (process.platform === 'win32') {
    const w = dadosWindows();
    if (w) return (cacheMaquina = w);
  }
  cacheMaquina = dadosGenericos();
  return cacheMaquina;
}
// Outros sistemas (e reserva, se o Windows não responder): placas de rede físicas + processador.
function dadosGenericos() {
  const macs = [];
  for (const [nome, ifs] of Object.entries(os.networkInterfaces())) {
    if (/virtual|vbox|vmware|vethernet|hyper-v|wsl|docker|loopback|bluetooth|\btap\b|\btun\b|vpn/i.test(nome)) continue;
    for (const i of ifs || []) {
      if (!i.internal && i.mac && i.mac !== '00:00:00:00:00:00') macs.push(i.mac.toLowerCase());
    }
  }
  const cpu = (os.cpus()[0] || {}).model || '';
  return [os.platform(), os.arch(), cpu, [...new Set(macs)].sort().join(','), os.hostname()].join('|');
}

// Código da máquina mostrado para o cliente: 20 caracteres em grupos de 5.
function codigoMaquina() {
  const h = crypto.createHash('sha256').update(dadosMaquina()).digest('hex').toUpperCase();
  // base32 sem caracteres ambíguos (sem 0/O, 1/I)
  const alfabeto = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let num = BigInt('0x' + h.slice(0, 32));
  let s = '';
  for (let i = 0; i < 20; i++) { s = alfabeto[Number(num % 32n)] + s; num /= 32n; }
  return s.replace(/(.{5})(.{5})(.{5})(.{5})/, '$1-$2-$3-$4');
}

const normaliza = (c) => String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

// corpo = "v1|tipo|validade"  (validade = '' sem prazo, ou AAAA-MM-DD)
// A assinatura é feita sobre  codigoMaquina + '|' + corpo  (o código da máquina não viaja no token).
function mensagem(codMaquina, corpo) {
  return Buffer.from(normaliza(codMaquina) + '|' + corpo, 'utf8');
}

// Decodifica e confere a assinatura de um código de ativação para ESTA máquina.
function conferir(codigoAtivacao, codMaquina = codigoMaquina(), chave = chavePublica()) {
  const limpo = String(codigoAtivacao || '').trim().replace(/\s+/g, '');
  const ponto = limpo.indexOf('.');
  if (ponto < 0) throw new Error('Código de ativação incompleto.');
  let corpo, assinatura;
  try {
    corpo = Buffer.from(limpo.slice(0, ponto), 'base64url').toString('utf8');
    assinatura = Buffer.from(limpo.slice(ponto + 1), 'base64url');
  } catch {
    throw new Error('Código de ativação inválido.');
  }
  const partes = corpo.split('|');
  if (partes[0] !== 'v1') throw new Error('Código de ativação de outra versão.');
  const tipo = partes[1] || 'completa';
  const validade = partes[2] || '';
  if (assinatura.length !== 64 || !crypto.verify(null, mensagem(codMaquina, corpo), chave, assinatura)) {
    throw new Error('Código de ativação não confere com esta máquina.');
  }
  if (validade && !/^\d{4}-\d{2}-\d{2}$/.test(validade)) throw new Error('Validade inválida na licença.');
  return { tipo, validade, corpo, assinatura: assinatura.toString('base64url') };
}

function arquivo(dir) {
  return path.join(dir, 'licenca.json');
}

function ler(dir) {
  try {
    return JSON.parse(fs.readFileSync(arquivo(dir), 'utf8'));
  } catch {
    return null;
  }
}

function salvar(dir, dados) {
  const tmp = arquivo(dir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(dados));
  fs.renameSync(tmp, arquivo(dir));
}

// Marca o horário mais recente já visto (para detectar o relógio voltando no tempo).
function registrarUso(dir, lic) {
  const agora = new Date().toISOString();
  if (!lic) return;
  if (!lic.ultimo_uso || agora > lic.ultimo_uso) {
    lic.ultimo_uso = agora;
    try { salvar(dir, lic); } catch {}
  }
}

// Situação atual da licença nesta máquina.
function status(dir, chave) {
  const cod = codigoMaquina();
  const lic = ler(dir);
  if (!lic || !lic.ativacao) return { ativo: false, motivo: 'sem_licenca', codigo_maquina: cod };
  let info;
  try {
    info = conferir(lic.ativacao, cod, chave);
  } catch (e) {
    return { ativo: false, motivo: 'invalida', erro: e.message, codigo_maquina: cod };
  }
  const agoraMs = Date.now();
  // Relógio atrasado: alguém pode ter voltado a data para burlar a validade.
  const relogioVoltou = lic.ultimo_uso && agoraMs < Date.parse(lic.ultimo_uso) - FOLGA_RELOGIO_MS;
  if (info.validade) {
    const fimMs = Date.parse(info.validade + 'T23:59:59');
    if (relogioVoltou) {
      return { ativo: false, motivo: 'relogio', codigo_maquina: cod, tipo: info.tipo, validade: info.validade, ultimo_uso: lic.ultimo_uso };
    }
    if (agoraMs > fimMs) {
      // Plano mensal: depois de vencer, ainda funciona por 15 dias (com aviso diário) antes de bloquear.
      if (info.tipo === 'mensal') {
        const fimToleranciaMs = fimMs + TOLERANCIA_DIAS * 86400000;
        if (agoraMs <= fimToleranciaMs) {
          registrarUso(dir, lic);
          const diasTolerancia = Math.max(0, Math.ceil((fimToleranciaMs - agoraMs) / 86400000));
          return {
            ativo: true,
            em_tolerancia: true,
            renovar: true,
            codigo_maquina: cod,
            tipo: info.tipo,
            tipo_nome: TIPOS[info.tipo] || info.tipo,
            validade: info.validade,
            dias_restantes: 0,
            dias_tolerancia: diasTolerancia,
            ultimo_dia: diasTolerancia <= 1,
            relogio_suspeito: !!relogioVoltou,
            ativado_em: lic.ativado_em || null,
          };
        }
      }
      return { ativo: false, motivo: 'expirada', codigo_maquina: cod, tipo: info.tipo, validade: info.validade };
    }
  }
  registrarUso(dir, lic);
  const diasRestantes = info.validade ? Math.ceil((Date.parse(info.validade + 'T23:59:59') - agoraMs) / 86400000) : null;
  // Plano mensal perto de vencer: já convida a renovar (sem bloquear nada).
  const renovarEmBreve = info.tipo === 'mensal' && diasRestantes != null && diasRestantes <= 5;
  return {
    ativo: true,
    codigo_maquina: cod,
    tipo: info.tipo,
    tipo_nome: TIPOS[info.tipo] || info.tipo,
    validade: info.validade || null,
    dias_restantes: diasRestantes,
    renovar: renovarEmBreve,
    em_tolerancia: false,
    relogio_suspeito: !!relogioVoltou,
    ativado_em: lic.ativado_em || null,
  };
}

// Aviso de renovação: deve aparecer uma vez por dia. Guarda a data (AAAA-MM-DD) da última vez
// que a dona fechou o aviso; no dia seguinte ele volta a aparecer.
function hojeLocal() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function avisoRenovacaoPendente(dir) {
  const lic = ler(dir);
  return !lic || lic.aviso_renovacao_data !== hojeLocal();
}
function fecharAvisoRenovacao(dir) {
  const lic = ler(dir);
  if (!lic) return;
  lic.aviso_renovacao_data = hojeLocal();
  try { salvar(dir, lic); } catch {}
}

// Tenta ativar com o código digitado. Guarda a licença se for válida para esta máquina.
function ativar(dir, codigoAtivacao, chave) {
  const cod = codigoMaquina();
  const info = conferir(codigoAtivacao, cod, chave); // lança se não valer
  if (info.validade) {
    const fimMs = Date.parse(info.validade + 'T23:59:59');
    if (Date.now() > fimMs) throw new Error(`Esta licença venceu em ${info.validade}.`);
  }
  salvar(dir, {
    ativacao: String(codigoAtivacao).trim().replace(/\s+/g, ''),
    codigo_maquina: cod,
    ativado_em: new Date().toISOString(),
    ultimo_uso: new Date().toISOString(),
  });
  return status(dir, chave);
}

module.exports = { codigoMaquina, dadosMaquina, conferir, status, ativar, registrarUso, mensagem, normaliza, TIPOS, CHAVE_PUBLICA_B64, avisoRenovacaoPendente, fecharAvisoRenovacao };
