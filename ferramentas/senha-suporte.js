// Troca a senha do usuário de manutenção ("suporte").
// Uso: node ferramentas/senha-suporte.js "NovaSenhaForte"
// Grava só o resumo (hash) da senha em src/suporte.js. Depois gere o instalador / publique a atualização.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const senha = process.argv[2];
if (!senha || senha.length < 10) {
  console.error('Informe a nova senha (pelo menos 10 caracteres), entre aspas:\n  node ferramentas/senha-suporte.js "NovaSenhaForte"');
  process.exit(1);
}
const salt = crypto.randomBytes(16).toString('hex');
const hash = `${salt}:${crypto.scryptSync(senha, salt, 32).toString('hex')}`;
const arq = path.join(__dirname, '..', 'src', 'suporte.js');
const txt = fs.readFileSync(arq, 'utf8');
const novo = txt.replace(/SENHA_HASH: '[^']*'/, `SENHA_HASH: '${hash}'`);
if (novo === txt) {
  console.error('Não achei SENHA_HASH em src/suporte.js.');
  process.exit(1);
}
fs.writeFileSync(arq, novo);
console.log('Senha do suporte trocada em src/suporte.js. Gere o instalador ou publique a atualização para valer nos clientes.');
