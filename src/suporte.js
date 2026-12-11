// Acesso de manutenção do Jhou (suporte técnico).
//
// Serve para entrar no sistema do cliente na hora de instalar, atualizar ou consertar algo,
// mesmo sem saber a senha da dona. Entra com perfil de administradora (acesso a tudo).
//
// - Login: "suporte".
// - A senha NÃO fica escrita no programa: aqui só existe o "resumo" (hash scrypt) dela.
//   Quem abrir o instalador não descobre a senha.
// - O usuário de suporte não aparece na tela de Usuários do cliente, não pode ser editado
//   nem desativado por ela, e a senha dele não muda em "Minha senha".
// - Tudo o que o suporte faz fica na Auditoria com o nome "Suporte técnico".
//
// Para trocar a senha: node ferramentas/senha-suporte.js "NovaSenha" (veja ferramentas/LEIAME-SUPORTE.md).
module.exports = {
  LOGIN: 'suporte',
  NOME: 'Suporte técnico',
  SENHA_HASH: '9beb90ae2def8e0a564b8fb90c68d9cd:cbf6c089a3dc8c074df9bfd6bb89154077c8963eb349136f5626015c1d7fa148',
};
