# Acessar o sistema da boate de casa

A dona usa **o mesmo sistema da boate**, ao vivo, pelo navegador de casa (computador ou celular).
Não se instala o Caixa Boate em casa: seria outra cópia, com outro banco de dados, e não mostraria o movimento da boate.

O acesso passa pelo **Tailscale** (gratuito para uso pessoal): uma rede privada e criptografada só entre os
aparelhos da conta da dona. Não precisa abrir porta no roteador, e ninguém de fora alcança o sistema.
A partir da versão 1.5.0 o Caixa Boate mostra o endereço de casa e o firewall já aceita esse acesso.

## Passo a passo para a dona

### Uma vez só, no computador da boate
1. Baixe e instale o Tailscale: **https://tailscale.com/download** (Windows).
2. Abra o Tailscale e entre com uma conta Google ou Microsoft **da dona**. Use sempre essa mesma conta.
3. No Caixa Boate: **Meninas > Não abre no celular? > Liberar no firewall** e clique em **Sim** na janela do Windows.
4. Deixe o computador **ligado** e com o Caixa Boate aberto. Em Configurações do Windows > Sistema > Energia,
   coloque "Suspender" em **Nunca**.
5. Em **Configurações** do Caixa Boate, no quadro "Acessar de casa", aparece o endereço (começa com `http://100.`).
   Anote.

### No computador ou celular de casa
1. Instale o Tailscale (no celular, pela Play Store ou App Store) e entre com **a mesma conta**.
2. No navegador, digite o endereço anotado, por exemplo `http://100.101.7.9:3700/sistema`, e salve nos favoritos.
3. Entre com o usuário e a senha de dona, os mesmos do computador da boate.

Se não abrir: confira se o Tailscale está **ligado ("Connected")** nos dois aparelhos e se o computador da boate
está ligado com o programa aberto. No computador da boate, "Não abre no celular?" mostra a linha
"Acesso de casa (Tailscale)" com o que falta.

## Para quem instala (Jhou)
- No painel do Tailscale (login.tailscale.com > Machines), no computador da boate, use **Disable key expiry**.
  Sem isso o acesso para de funcionar depois de alguns meses até alguém entrar de novo.
- Em Settings do aplicativo do Tailscale no Windows, ligue **Run unattended** e **Start on login**.
- Não compartilhe a conta: quem entrar na mesma conta Tailscale enxerga a porta do sistema (ainda precisa de
  usuário e senha do Caixa Boate). Para a gerente acessar de fora, crie o usuário dela no Caixa Boate e
  convide pelo Tailscale ("Share" da máquina) em vez de dar a senha da conta.
- Segurança: a regra do firewall libera só a porta do painel, só para a rede local e para a faixa do
  Tailscale (`100.64.0.0/10`). O tráfego vai criptografado pelo Tailscale (WireGuard). O login do sistema
  continua com limite de tentativas.
- Comando manual (Prompt como administrador), se o botão não funcionar:
  `netsh advfirewall firewall add rule name="Caixa Boate - painel das meninas" dir=in action=allow protocol=TCP localport=3700 profile=any remoteip=localsubnet,100.64.0.0/10`
