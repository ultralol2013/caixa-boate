// Teste da regra de renovação do plano mensal (tolerância de 15 dias antes de bloquear).
// Gera ativações mensais com validades diferentes e confere o status que o programa veria.
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');

const licenca = require('../src/licenca');
const ativacao = require('./ativacao');

const par = crypto.generateKeyPairSync('ed25519');
const pub = par.publicKey;
const MAQ = licenca.codigoMaquina(); // código desta máquina (o teste assina para ela)

function emDias(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }

// Cria uma pasta com um licenca.json já ativado para a validade pedida (tipo mensal, salvo vitalício).
function prepara(validade, tipo = 'mensal') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lic-'));
  const codigo = ativacao.gerar(MAQ, tipo, validade, par.privateKey);
  fs.writeFileSync(path.join(dir, 'licenca.json'), JSON.stringify({
    ativacao: codigo, codigo_maquina: MAQ,
    ativado_em: new Date().toISOString(), ultimo_uso: new Date().toISOString(),
  }));
  return dir;
}

let ok = 0; const teste = (n, c) => { if (c) { console.log('ok  -', n); ok++; } else { console.log('ERRO -', n); process.exitCode = 1; } };

// 1) mensal vigente (faltam 10 dias): ativo, sem aviso de renovação
let st = licenca.status(prepara(emDias(10)), pub);
teste('mensal vigente: ativo e sem aviso', st.ativo === true && st.em_tolerancia === false && st.renovar === false);

// 2) mensal perto de vencer (faltam 3 dias): ativo, mas já convida a renovar
st = licenca.status(prepara(emDias(3)), pub);
teste('mensal perto de vencer (3 dias): ativo e renovar=true', st.ativo === true && st.renovar === true && st.em_tolerancia === false);

// 3) mensal vencido ontem: ainda ATIVO, em tolerância, com aviso
st = licenca.status(prepara(emDias(-1)), pub);
teste('mensal vencido ontem: ativo em tolerância, com aviso', st.ativo === true && st.em_tolerancia === true && st.renovar === true);
teste('tolerância ~14/15 dias restantes', st.dias_tolerancia >= 13 && st.dias_tolerancia <= 15);

// 4) mensal vencido há 15 dias: último dia da tolerância
st = licenca.status(prepara(emDias(-15)), pub);
teste('mensal no fim da tolerância (15 dias): ainda ativo e é o último dia', st.ativo === true && st.em_tolerancia === true && st.ultimo_dia === true);

// 5) mensal vencido há 20 dias: BLOQUEADO
st = licenca.status(prepara(emDias(-20)), pub);
teste('mensal vencido há 20 dias: bloqueado (expirada)', st.ativo === false && st.motivo === 'expirada');

// 6) vitalício (completa, sem validade): sempre ativo, sem renovação
st = licenca.status(prepara('', 'completa'), pub);
teste('vitalício: ativo, sem validade e sem renovação', st.ativo === true && st.validade === null && st.renovar === false);

// 7) renovar = ativar um novo código mensal com +30 dias volta a ficar vigente e tira o aviso
const dir = prepara(emDias(-5)); // estava em tolerância
const novo = ativacao.gerar(MAQ, 'mensal', emDias(30), par.privateKey);
licenca.ativar(dir, novo, pub);
st = licenca.status(dir, pub);
teste('após renovar (+30 dias): vigente de novo, sem aviso', st.ativo === true && st.em_tolerancia === false && st.renovar === false && st.dias_restantes > 25);

if (!process.exitCode) console.log(`\nTodos os ${ok} testes de renovação passaram.`);
