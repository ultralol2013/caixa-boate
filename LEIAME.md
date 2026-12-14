# Caixa Boate

Sistema de controle de caixa offline para estabelecimento com **Bar e Quartos**, feito para rodar no Windows.

## Como rodar

1. Instale o Node.js 20 ou mais novo (https://nodejs.org).
2. Abra o terminal nesta pasta e rode:
   ```
   npm install
   npm start
   ```
3. Entre com usuário `admin` e senha `admin` (perfil da dona) e troque a senha em **Minha senha**.
4. Em **Usuários**, cadastre a gerente com o perfil **Gerente**.

Testes das regras: `npm test`.

## Gerar o instalador (.exe) para o cliente

Faça isso **num computador com Windows** (o instalador só é gerado no Windows).

1. Instale o Node.js (https://nodejs.org), se ainda não tiver.
2. Dê **dois cliques em `GERAR INSTALADOR.bat`**, na pasta do sistema. Na primeira vez ele instala as dependências e baixa uns arquivos do empacotador (precisa de internet só nessa primeira vez); depois funciona sem internet.
3. Quando terminar, ele abre a pasta **`dist`**. O arquivo é **`Caixa Boate 1.0.0 - instalador.exe`**. É esse arquivo que você entrega ao cliente (num pendrive, por exemplo).

Também dá para gerar pelo terminal: `npm run dist`.

O cliente dá dois cliques no instalador, escolhe a pasta e pronto; fica um atalho **Caixa Boate** na área de trabalho. O instalador **não leva** a pasta `gerador` nem a chave privada (o programa é empacotado em `app.asar`), então quem recebe o `.exe` não consegue gerar ativações nem ver o código do gerador. Entregue sempre o `.exe`, nunca a pasta do código.

## Atualização online

Quando você publica uma versão nova, os clientes com internet recebem a atualização sozinhos (a dona confirma, e nunca com o caixa aberto). Os dados e a ativação são mantidos. É grátis, pelo GitHub Releases. O passo a passo está em `ATUALIZACAO-ONLINE.md`, e para publicar há o `PUBLICAR ATUALIZACAO.bat`.

## Ativação

Na primeira vez, o sistema mostra a tela **Ativação do sistema** com o código da máquina. Esse código vai para o Jhou, que gera o código de ativação com o programa da pasta `gerador` (veja `gerador/LEIAME-GERADOR.md`). Sem ativação válida o sistema não abre: nem login, nem funções internas, nem o painel das meninas. A dona vê a licença (tipo, validade, dias restantes) e troca a ativação em **Configurações > Licença**. A pasta `gerador` nunca vai para o cliente e não entra no instalador.

## Onde ficam os dados

No arquivo `caixa.db` em `%APPDATA%\caixa-boate`. Só a dona pode fazer o backup (Configurações), porque o arquivo contém tudo, inclusive o dinheiro esperado.

## Como funciona

- **Abrir comanda (número ou código de barras)**: na tela Comandas há duas opções: **Digitar o número** ou **Ler código de barras**. O leitor USB comum funciona como teclado (lê e aperta Enter); não precisa instalar nada. Se a comanda já estiver aberta, o sistema entra nela; se não, abre uma nova. Zeros à esquerda são ignorados (0007 = 7). Passar o código fora de um campo de texto, em qualquer tela, também abre a comanda. Os códigos (Code 128) são impressos em **Imprimir códigos de barras** (faixa de números) ou no botão **Código de barras** de cada comanda.
- **Impressora térmica**: em Configurações > Impressora escolha a impressora, a largura do papel (58 ou 80 mm) e se imprime direto (sem a janela do Windows). O papel sai do tamanho do conteúdo, sem sobra. Use **Imprimir teste** para conferir. A impressora precisa estar instalada no Windows com o driver do fabricante.
- **Remover menina**: em Meninas, botão **Remover** (pede confirmação). Ela some das listas e perde o acesso ao painel; comandas, relatórios, filipetas e auditoria continuam com o nome dela. Não remove quem tem saldo a receber, está em quarto/saída ou tem lançamento em comanda aberta. Sem nenhum movimento, o cadastro é apagado de vez.
- **Produtos**: a dona e a gerente cadastram e editam produtos (fica na auditoria).
- **Comandas**: cada lançamento é de uma de três categorias independentes: **BAR** (bebidas e itens avulsos), **QUARTO** (número do quarto e valor digitado na hora) ou **PG**.
- **Faturamento da casa**: TOTAL DA CASA = BAR + QUARTO. O PG passa pelo balcão, mas não é faturamento da casa; aparece separado como valor das meninas.
- **Recebimento**: tudo é pago no balcão. BAR, QUARTO e PG são recebidos separadamente, em dinheiro, débito ou crédito (Pix pode ser ligado em Configurações). O cartão passa na maquininha; o sistema só registra o valor integral e a forma. Para cada categoria a soma dos pagamentos tem que bater com o valor.
- **Meninas**: cadastro com nome, CPF (validado), código automático e situação. Cada uma tem extrato próprio, em ordem de horário.
- **PG + QUARTO/SAÍDA**: um formulário só na comanda. Escolha a menina, QUARTO (quarto da casa, com número) ou SAÍDA (saiu com o cliente para a rua), o valor do PG e o valor do quarto/saída. Entram dois itens ligados (cancelar um cancela o outro). QUARTO e SAÍDA ficam na mesma categoria financeira (QUARTO/SAÍDA), mas o caixa e os relatórios mostram quantas operações foram de cada tipo, no geral e por menina.
- **PG**: menina + valor. O valor é recebido no balcão (categoria PG) e a parte dela (porcentagem ou valor fixo, definido pela dona) vai para a conta dela.
- **Tempo do quarto/saída**: no lançamento escolha o tempo (as opções, ex.: 30 min e 1 hora, e o aviso antes do fim ficam em Configurações; também dá para digitar outro tempo ou lançar sem tempo). O tempo começa ao lançar. Na barra lateral aparece "Em andamento" com a contagem regressiva, em qualquer tela. Faltando o tempo de aviso (padrão 5 min) e de novo quando acaba, o programa apita alto (repete a cada 20 s), mostra um alerta no alto da tela e uma notificação do Windows, e a barra de tarefas pisca, mesmo com a janela minimizada. O alerta só some quando a gerente clica em Avisada, Mais tempo ou Saiu do quarto / Voltou. Em **Mais tempo** escolhe-se o tempo a mais e digita-se o valor do quarto/saída e do PG: o sistema já lança os dois na comanda da menina (cada um na sua conta) e estende o cronômetro. Se a comanda já foi fechada, ele abre a comanda <número>-T para o tempo a mais. Também dá para dar só o tempo, sem cobrar. Fechar a comanda não para o tempo.
- **Comissão de bebida**: na venda da bebida escolhe-se a menina; a comissão (cadastrada no produto ou digitada) vai para a conta dela e **não** entra de novo no caixa.
- **Filipeta (opcional)**: com o painel no celular, a filipeta impressa virou opcional. Ela é gerada no fechamento do caixa para cada menina com movimento. Pode ser impressa quantas vezes precisar e fica pendente até ser marcada como entregue (com data, hora, responsável e ciência da menina). Pendentes continuam disponíveis no dia seguinte.
- **Pagar menina**: em dinheiro da gaveta reduz o dinheiro esperado; por outro meio, não. Não deixa pagar mais que o saldo.
- **Retiradas**: sempre com valor, categoria e motivo. O sistema guarda data, hora e responsável, e desconta do dinheiro esperado.
- **Estoque do bar**: inicial (na abertura do caixa), entradas, vendidos, restante e contagem física com diferença.
- **Fechamento cego (gerente)**: a gerente vê BAR, QUARTO, total e cartão, conta o dinheiro e informa o valor contado, o envelope e a identificação. Ela nunca vê o esperado, a diferença nem aviso de sobra ou falta (nem na tela, nem na API, nem no relatório impresso).
- **Conferência (dona)**: vê o esperado, o declarado, o envelope, a diferença (correto, sobra ou falta), registra o valor conferido e vê o histórico.
- **Painel das meninas no celular**: cada menina entra com o código (M001) ou o CPF e uma senha própria, cadastrada pela gerência em Meninas > Editar. Ela vê só os próprios PG, comissões, o que já recebeu e o total a receber, dia a dia, e não pode alterar nada. A tela atualiza sozinha a cada 10 segundos; os valores aparecem quando a comanda é fechada. Para usar:
  - o celular precisa estar no **mesmo roteador** do computador do caixa (o computador pode estar no cabo) (não precisa de internet);
  - o programa do caixa precisa estar aberto;
  - na primeira vez, o Windows pergunta se o "Caixa Boate" pode usar a rede: clique em **Permitir** (marque "Redes privadas");
  - o endereço e o QR Code aparecem na tela Meninas. A porta (padrão 3700) e o liga/desliga ficam em Configurações.
  - "Bloquear o acesso" na edição da menina tira a senha dela; menina inativa também não entra.
  - 8 senhas erradas seguidas do mesmo celular bloqueiam novas tentativas por 10 minutos.
  - **Não abre no celular?** Na tela Meninas, clique em "Não abre no celular?". O programa confere se o painel responde, qual endereço usar, se a rede do Windows está como Pública e se o firewall está bloqueando. O botão "Liberar no firewall" pede permissão de administrador e libera só a porta do painel, só para a rede local. Também mostra o que conferir no roteador (rede de convidados, isolamento de clientes).
- **Comissão do gerente**: a dona define em Configurações uma porcentagem sobre o BAR e outra sobre o QUARTO. A base do BAR é o BAR menos as comissões de bebida das meninas. PG nunca entra. A tela Comissão do gerente mostra o período, o total, o que já foi pago e o pendente; só a dona registra pagamentos (em dinheiro da gaveta, que reduz o esperado, ou por outro meio). A comissão de cada expediente vai para o gerente que abriu o caixa, e o cálculo usa a porcentagem que está nas Configurações no momento.
- **Expediente**: tudo pertence ao caixa aberto, mesmo depois da meia-noite.
- **Correções**: só a dona, sempre com motivo. Caixa fechado não aceita novos lançamentos.
- **Porcentagens**: valem sobre tudo o que foi pago; ficam à parte, só para consulta da dona (Relatórios). Não entram no caixa.
- **Auditoria**: tudo fica registrado com usuário, data e hora. Cada operação tem número próprio.

## Estrutura

- `main.js`: janela, backup, logotipo, impressão e painel das meninas.
- `src/painel.js` e `painel/index.html`: servidor e página do painel no celular (só dentro da rede local).
- `src/licenca.js`: código da máquina e conferência da ativação (assinatura Ed25519).
- `gerador/`: gerador de ativação do Jhou (chave privada). **Não distribuir.**
- `src/rede.js`: escolha do endereço da rede, diagnóstico e liberação do firewall do Windows.
- `src/db.js`: banco SQLite (sql.js, sem precisar compilar nada) e atualização de bancos antigos.
- `src/api.js`: regras do caixa e permissões.
- `renderer/`: telas.
- `test/`: testes.

## Usuário de manutenção (suporte)

Para instalar, atualizar ou consertar no cliente sem saber a senha da dona, entre com o login
`suporte` e a senha de manutenção do Jhou. Ele tem acesso a tudo, não aparece na tela de Usuários
e tudo o que fizer fica na Auditoria como "Suporte técnico". Detalhes e como trocar a senha:
`ferramentas/LEIAME-SUPORTE.md`.

## Taxa de serviço (porcentagem do cliente)

Em Configurações > Taxa de serviço a dona escolhe:

- **Não cobrar** (padrão).
- **Cobrar e mostrar só para o cliente:** a porcentagem aparece na comanda e no comprovante e o
  cliente paga a mais, mas ela fica fora do relatório e do faturamento/lucro. Como o dinheiro entra
  no caixa, conta no dinheiro esperado da conferência.
- **Cobrar e lançar no relatório e no lucro:** a taxa entra no TOTAL DA CASA e nos relatórios.

Também escolhe a porcentagem e sobre o que ela é calculada (comanda inteira, BAR + QUARTO/SAÍDA ou
só o BAR). Na hora de receber, se o cliente não quiser pagar a taxa, marque "Cliente não quis pagar
a taxa de serviço" (fica registrado na Auditoria).

## Conta e histórico das meninas (1.5.0)

- **Remover nunca apaga.** "Remover" só tira a menina da lista (arquivada): o cadastro, o código, o CPF e todo o histórico ficam guardados. Pede confirmação (digitar REMOVER) e fica na tela **Meninas > Removidas**, de onde dá para ver o histórico e **Restaurar**.
- **Acertar conta** (tela Meninas): zera o valor a receber sem apagar a menina e sem tirar dinheiro da gaveta.
  - *Lançar dívida / consumo não pago* (gerente ou dona): desconta do que ela tem a receber; se passar, ela fica devendo e o valor sai das próximas noites.
  - *Zerar saldo* e *Lançar crédito* (só a dona): pedem motivo e podem ser desfeitos no histórico.
- **Histórico** (tela Meninas > Histórico): por período e dia a dia, mostra PG (valor cobrado e a parte dela), comissões de bebida, quartos/saídas, pagamentos feitos a ela, dívidas, acertos e o saldo no fim de cada dia, além do que está em comanda ainda aberta (cliente ainda não pagou). Dá para imprimir o resumo.
- O painel do celular da menina também mostra as dívidas e acertos, e "Você está devendo" quando o saldo fica negativo.
- **Código de cada menina:** dá para escolher o código no cadastro (letras, números e hífen, até 12). Ele não se repete, nem com as removidas. Sem código, o sistema dá o próximo M000 livre. Na tela Meninas, a busca acha pelo código ou pelo nome; Enter com o código exato abre o extrato dela.
- **Lançar consumo** (gerente ou dona): escolhe o produto do cardápio (sai do estoque) ou "Outro" com descrição e valor. Data e hora ficam automáticas e o valor vira débito dela.
- **Receber pagamento:** quando ela está devendo e paga, registra o valor e a forma. Em dinheiro, entra no esperado da gaveta ("Recebido de meninas").
- **Estornar:** nada é apagado. O lançamento fica riscado com quem estornou, quando e o motivo. O gerente só estorna consumo e dívida do caixa aberto; o resto é da dona. Estornar um consumo devolve o produto ao estoque.

## Acréscimo da forma de pagamento (cliente paga a porcentagem)

As porcentagens de Configurações > Porcentagens por forma de pagamento (por exemplo Pix 10%, débito 20%, crédito 30%) podem ser cobradas do cliente ao fechar a comanda. A dona escolhe:

- **Não cobrar** (padrão, como antes): a porcentagem é só registro para a dona.
- **Cobrar do cliente e NÃO mostrar no relatório:** o cliente paga a mais, o valor aparece na comanda e no comprovante impresso, conta no dinheiro esperado da gaveta, mas fica fora do relatório e do faturamento.
- **Cobrar do cliente e mostrar no relatório:** o acréscimo entra no TOTAL DA CASA e nos relatórios.

Com a cobrança ligada, a comanda é paga numa forma só (não há pagamento dividido). O acréscimo é calculado sobre BAR + QUARTO/SAÍDA + PG + taxa de serviço e sai no comprovante como "Acréscimo Crédito (30%)". Depois de fechada, a forma de pagamento dessa comanda não pode ser trocada.

## Acesso de casa (1.5.0)

A dona acessa o sistema da boate de casa pelo navegador, via Tailscale, sem instalar outra cópia. Passo a passo em [ACESSO-DE-CASA.md](ACESSO-DE-CASA.md). O firewall agora libera a porta para a rede local e para a faixa do Tailscale; quem já usava precisa clicar uma vez em "Liberar no firewall".
