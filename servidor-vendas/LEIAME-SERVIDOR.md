# Servidor de vendas — como subir no CyberPanel (vendas.sistemaboate.com.br)

Este é o servidor que mostra a **página de compra**, cobra pelo **Pix (Mercado Pago)**,
confirma o pagamento **consultando o Mercado Pago** (sem webhook) e **gera a ativação na hora**.
Também tem o seu **painel de administrador**.

> **Importante:** é um programa em **Node.js**, **não** é um site em PHP. No CyberPanel, o site
> `vendas.sistemaboate.com.br` vai apenas **encaminhar (proxy)** para o programa Node rodando na
> porta interna 3800. Não adianta deixar como alias de PHP.

Há duas coisas que **só você** coloca no servidor (nunca me mande):
1. A **chave privada** do gerador (a mesma que casa com a chave pública dentro do programa).
2. O **token de produção do Mercado Pago** (melhor cadastrar depois, pelo painel).

---

## Resumo do que vai acontecer
- O programa Node fica rodando sozinho na porta **3800** (com o PM2, que religa se o VPS reiniciar).
- O site **https://vendas.sistemaboate.com.br** encaminha tudo para essa porta.
- O cliente acessa **https://vendas.sistemaboate.com.br** → compra.
- Você acessa **https://vendas.sistemaboate.com.br/admin** → seu painel.

---

## Passo 1 — Enviar a pasta para o VPS
Copie a pasta `servidor-vendas` inteira para o servidor, por exemplo para:
```
/home/vendas.sistemaboate.com.br/servidor-vendas
```
Dá para usar o **Gerenciador de Arquivos** do CyberPanel (Websites → vendas... → File Manager)
ou um programa de FTP/SFTP (FileZilla).

## Passo 2 — Colocar a chave privada do gerador
Coloque o arquivo da **chave privada** (o `.pem` do gerador) no servidor, por exemplo:
```
/home/vendas.sistemaboate.com.br/chave_privada.pem
```
E deixe ele **protegido** (só leitura do dono). No terminal do VPS (SSH):
```
chmod 600 /home/vendas.sistemaboate.com.br/chave_privada.pem
```
> Tem que ser a **mesma** chave privada que você já usa no gerador. Se gerar uma nova, as ativações
> não vão ser aceitas pelo programa dos clientes (a chave pública embutida no programa não casaria).

## Passo 3 — Instalar o Node e o PM2 (uma vez só)
No terminal do VPS (SSH como root):
```
# Node 18+ (se ainda não tiver)
curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -    # AlmaLinux/CentOS
dnf install -y nodejs                                         # (no Ubuntu: apt-get install -y nodejs)

# PM2 (mantém o programa sempre no ar)
npm install -g pm2
```

## Passo 4 — Ligar o servidor com o PM2
Abra o arquivo `ecosystem.config.js` (está na pasta) e confira o caminho da chave privada
na linha `PRIVATE_KEY_FILE`. Depois:
```
cd /home/vendas.sistemaboate.com.br/servidor-vendas
pm2 start ecosystem.config.js
pm2 save
pm2 startup        # mostra um comando; copie e rode esse comando para ligar sozinho no boot
```
Para conferir que está rodando: `pm2 status` e `curl http://127.0.0.1:3800/api/planos`
(deve responder com os planos em JSON).

## Passo 5 — Fazer o site encaminhar para a porta 3800 (proxy)
No **CyberPanel**: Websites → List Websites → **Manage** o `vendas.sistemaboate.com.br` →
procure **"vHost Conf"** (configuração do site) e, **dentro do bloco do virtualhost**, cole:
```
extprocessor vendasnode {
  type                    proxy
  address                 127.0.0.1:3800
  maxConns                100
  initTimeout             60
  retryTimeout            0
  respBuffer              0
}
context / {
  type                    proxy
  handler                 vendasnode
  addDefaultCharset       off
}
```
Salve e **reinicie o servidor web**: no CyberPanel, botão **Restart OpenLiteSpeed**
(ou no SSH: `systemctl restart lsws`).

> Se o seu CyberPanel tiver a opção pronta **"Create Node.js App"** (em Websites), você pode usá-la
> em vez do passo acima: aponte para a pasta `servidor-vendas`, arquivo de início `servidor.js`,
> porta `3800`. O efeito é o mesmo (encaminhar o site para o programa Node).

## Passo 6 — SSL (cadeado https)
Seu domínio já apareceu com SSL. Se precisar, no CyberPanel: Websites → vendas... → **Issue SSL**
(Let's Encrypt). Com o SSL ativo, deixe `COOKIE_SEGURO=1` (já vem assim no `ecosystem.config.js`).

## Passo 7 — Primeiro acesso ao painel
1. Abra **https://vendas.sistemaboate.com.br/admin**.
2. Na primeira vez ele pede para **criar a senha** do painel. Escolha uma senha sua.
3. Dentro do painel, em **Mercado Pago**, cole o seu **Access Token de produção** e salve.
   (Enquanto não colar, as compras ficam em **modo de teste** e aprovam sozinhas.)
4. Em **Notificações por e-mail** (Cloudflare), cole o **API Token** da Cloudflare, confira o
   **Account ID** e o **remetente** (ex.: `vendas@email.sistemaboate.com.br`) e use **"Enviar teste"**
   para conferir. Assim o cliente recebe o código por e-mail na compra e o aviso de vencimento do mensal.
   (O token da Cloudflare, como o do Mercado Pago, fica só no servidor.)
5. Confira os **preços** dos planos e crie **cupons** se quiser.

Pronto. A partir daí o cliente compra em **https://vendas.sistemaboate.com.br** e recebe a ativação na hora.

---

## Atualizar o servidor depois (quando eu mandar uma versão nova)
```
# substitua os arquivos da pasta servidor-vendas pelos novos e rode:
cd /home/vendas.sistemaboate.com.br/servidor-vendas
pm2 restart vendas
```

## Conferir se está tudo certo (testes)
Na pasta do servidor, no VPS:
```
npm test
```
Deve terminar com "Todos os ... testes passaram".

## Dúvidas comuns
- **A página não abre / erro 503:** o programa Node não está rodando. Veja `pm2 status` e
  `pm2 logs vendas`. Normalmente é o caminho da chave privada errado no `ecosystem.config.js`.
- **"Chave de ativação não configurada":** o `PRIVATE_KEY_FILE` não aponta para o arquivo certo.
- **Compra aprova sozinha:** ainda está em modo de teste — falta cadastrar o token do Mercado Pago no painel.
- **Segurança:** a chave privada e o token ficam **só no servidor**. Faça backup da chave privada
  num lugar seguro (sem ela, você não consegue gerar ativações).
