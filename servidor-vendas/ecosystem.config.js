// Configuração do PM2 para manter o servidor de vendas sempre no ar (e voltar sozinho se o VPS reiniciar).
// Preencha os dois caminhos/valores marcados com <<< e rode:  pm2 start ecosystem.config.js
module.exports = {
  apps: [{
    name: 'vendas',
    script: 'servidor.js',
    cwd: __dirname,
    env: {
      PORT: '3800',                 // porta interna (o CyberPanel faz o proxy do site para cá)
      COOKIE_SEGURO: '1',           // o painel é servido por HTTPS
      // Caminho do arquivo com a CHAVE PRIVADA do gerador (a MESMA que casa com a chave pública do programa):
      PRIVATE_KEY_FILE: '/home/vendas.sistemaboate.com.br/chave_privada.pem',   // <<< ajuste se o caminho for outro
      // O token do Mercado Pago você cadastra no PAINEL DE ADMIN (recomendado). Se preferir por aqui, descomente:
      // MP_TOKEN: 'APP_USR-...'    // <<< token de produção (opcional; o painel é mais seguro)
      // Onde guardar os dados (planos, cupons, vendas). Deixe assim ou escolha outra pasta gravável:
      DADOS_FILE: __dirname + '/dados.json',
    },
    autorestart: true,
    max_restarts: 10,
  }],
};
