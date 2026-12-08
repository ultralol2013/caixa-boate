# Atualização online (automática)

Quando você publica uma versão nova, os clientes que estiverem **com internet** recebem a atualização sozinhos: ao abrir o programa, aparece um aviso, a dona clica para baixar e, quando estiver pronta, clica em **Instalar e reiniciar**. Sem internet, o programa continua funcionando normal; ele só não recebe a atualização naquele momento.

- **Os dados e a ativação são mantidos.** A atualização troca só o programa; o banco (caixa, meninas, histórico) e a licença ficam onde estão.
- **Nunca instala sozinho.** Só baixa e só instala quando a dona manda, e o programa avisa para **fechar o caixa antes** de reiniciar.
- A hospedagem é o **GitHub Releases**, que é **gratuito**.

## O que você (Jhou) precisa fazer uma vez

1. **Crie uma conta no GitHub** (grátis): https://github.com
2. **Crie um repositório** chamado `caixa-boate`. Pode ser **público** — é o mais simples, e tudo bem: o instalador até pode ser baixado por qualquer um, mas sem a ativação o sistema não abre, e o programa confere a assinatura do arquivo (hash) antes de instalar, então ninguém troca a atualização por outra coisa. (Repositório privado também dá, mas aí a atualização automática fica mais chata de configurar. Recomendo público.)
3. No `package.json`, na parte `"publish"`, troque **`SEU-USUARIO-GITHUB`** pelo seu nome de usuário do GitHub (o `repo` já está como `caixa-boate`).
4. **Gere um token** no GitHub: Foto do perfil > Settings > Developer settings > Personal access tokens > **Tokens (classic)** > Generate new token (classic). Marque a permissão **`repo`**, gere e **copie o token** (guarde num lugar seguro; ele só aparece uma vez).

Me avise quando criar o repositório e me diga seu usuário do GitHub: eu já deixo o `package.json` certinho para você.

## Como publicar uma versão nova (toda vez)

1. No `package.json`, aumente a **versão** (ex.: de `1.0.0` para `1.0.1`). É isso que faz os clientes entenderem que saiu coisa nova.
2. Dê dois cliques em **`PUBLICAR ATUALIZACAO.bat`**.
3. Cole o seu **token** quando ele pedir (ou deixe guardado numa variável `GH_TOKEN` do Windows para não precisar colar toda vez).
4. Ele gera o instalador e **envia para o GitHub**. Pronto: quem abrir o programa com internet vai receber.

Pelo terminal, o comando é `npm run publicar` (com a variável `GH_TOKEN` preenchida).

## Observações

- A **primeira** versão que o cliente instala tem que ser feita com `GERAR INSTALADOR.bat` e entregue na mão (pendrive). A partir daí, as próximas chegam sozinhas pela internet.
- Como o instalador não é assinado com certificado pago, na **primeira** instalação o Windows pode mostrar um aviso azul (SmartScreen); é só clicar em "Mais informações" > "Executar assim mesmo". As atualizações seguintes, já instaladas pelo próprio programa, não mostram esse aviso.
- Quer que eu ligue o aviso de atualização também para quando houver uma versão **obrigatória** (ex.: correção importante)? Dá para fazer. É só pedir.
