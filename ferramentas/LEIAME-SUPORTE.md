# Usuário de manutenção (suporte)

Acesso do Jhou para instalar, atualizar e dar manutenção no cliente, mesmo sem a senha da dona.

- **Login:** `suporte`
- **Senha:** a que o Jhou recebeu (não fica escrita no programa, só o hash dela).
- **Perfil:** administradora (acesso a tudo: configurações, usuários, conferência, relatórios, auditoria).

## O que dá para fazer com ele

- Entrar quando o cliente esqueceu a senha e, em **Usuários**, colocar uma senha nova para a dona.
- Mexer em qualquer configuração depois de instalar ou atualizar.

## Segurança

- O usuário `suporte` **não aparece** na tela de Usuários do cliente e não pode ser editado, desativado
  nem ter a senha trocada por ela. Ninguém consegue cadastrar outro usuário com o login `suporte`.
- Tudo o que for feito com ele fica na **Auditoria** com o nome "Suporte técnico".
- O programa guarda só o hash (scrypt) da senha. Mesmo abrindo o instalador, não dá para descobrir a senha.

## Trocar a senha

No computador do Jhou, dentro da pasta do sistema:

```
node ferramentas/senha-suporte.js "NovaSenhaForte"
```

Depois gere o instalador (`GERAR INSTALADOR.bat`) ou publique a atualização (`PUBLICAR ATUALIZACAO.bat`).
Os clientes passam a aceitar a senha nova quando receberem essa versão.
