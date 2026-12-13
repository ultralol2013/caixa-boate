const { app, BrowserWindow, ipcMain, dialog, shell, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { Database } = require('./src/db');
const { Api } = require('./src/api');
const QRCode = require('qrcode');
const { criarPainel } = require('./src/painel');
const rede = require('./src/rede');
const licenca = require('./src/licenca');

let updater = null; // atualização online (só no app instalado e com internet)

if (process.env.CAIXA_DADOS) app.setPath('userData', path.resolve(process.env.CAIXA_DADOS));

let api;
let painel;
let db;
let win;
let lic = { ativo: false };

const dbFile = () => path.join(app.getPath('userData'), 'caixa.db');

// Funções da Api que a tela pode chamar.
const PERMITIDAS = new Set(
  Object.getOwnPropertyNames(Api.prototype).filter((n) => n !== 'constructor' && !n.startsWith('_'))
);

async function iniciar() {
  db = await new Database(dbFile()).open();
  api = new Api(db);
  painel = criarPainel(api);
  let painelErro = null;
  const ligarPainel = async () => {
    const cfg = api._config();
    await painel.parar();
    painelErro = null;
    if (cfg.painel_ativo !== '1') return;
    try {
      await painel.iniciar(Number(cfg.painel_porta) || 3700);
    } catch (e) {
      painelErro = e.code === 'EADDRINUSE' ? `A porta ${cfg.painel_porta} já está em uso. Troque a porta nas Configurações.` : e.message;
    }
  };
  // Licença: sem ativação válida, nada funciona (nem login, nem o painel das meninas).
  const dirDados = app.getPath('userData');
  const conferirLicenca = async () => {
    const antes = lic.ativo;
    lic = licenca.status(dirDados);
    if (lic.ativo && !antes) await ligarPainel();
    if (!lic.ativo && antes) {
      await painel.parar();
      if (api.sessao()) api.logout();
      if (win) win.webContents.send('licencaMudou', lic);
    }
    return lic;
  };
  lic = licenca.status(dirDados);
  if (lic.ativo) await ligarPainel();
  // Confere de novo de tempos em tempos (licença com prazo vencendo com o programa aberto).
  setInterval(() => { conferirLicenca().catch(() => {}); }, 10 * 60 * 1000);

  // Endereço do servidor de vendas (para renovar o plano mensal de dentro do programa).
  const URL_VENDAS = (process.env.CAIXA_VENDAS_URL || 'https://vendas.sistemaboate.com.br').replace(/\/+$/, '');

  ipcMain.handle('licenca', async () => {
    const st = await conferirLicenca();
    // O aviso de renovação aparece uma vez por dia (a dona pode fechar e continuar).
    st.aviso_renovar = !!(st.ativo && st.renovar && licenca.avisoRenovacaoPendente(dirDados));
    // Para a gerente não mostramos detalhes; a dona vê tudo em Configurações.
    return st;
  });
  ipcMain.handle('fecharAvisoRenovacao', async () => { try { licenca.fecharAvisoRenovacao(dirDados); } catch {} return { ok: true }; });

  // Renovação do plano mensal: cria uma compra no servidor de vendas para ESTA máquina e devolve o Pix.
  ipcMain.handle('renovarIniciar', async () => {
    try {
      const r = await fetch(URL_VENDAS + '/api/comprar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plano: 'mensal', codigo_maquina: lic.codigo_maquina }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.erro) throw new Error(d.erro || ('Erro ' + r.status));
      return { ok: true, venda_id: d.venda_id, valor_texto: d.valor_texto, qr_code: d.qr_code, qr_code_base64: d.qr_code_base64, simulado: !!d.simulado, url: URL_VENDAS };
    } catch (e) {
      return { ok: false, erro: 'Não foi possível falar com o servidor de pagamento. Confira a internet. (' + e.message + ')', url: URL_VENDAS };
    }
  });
  // Consulta o pagamento; quando aprova, já aplica a nova ativação (+30 dias) nesta máquina.
  ipcMain.handle('renovarChecar', async (_e, vendaId) => {
    try {
      const r = await fetch(URL_VENDAS + '/api/status?venda=' + encodeURIComponent(vendaId));
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.erro) throw new Error(d.erro || ('Erro ' + r.status));
      if (d.status === 'aprovado' && d.ativacao) {
        licenca.ativar(dirDados, d.ativacao);
        const st = await conferirLicenca();
        try { api._audit('renovar_licenca', 'sistema', null, { validade: st.validade, maquina: st.codigo_maquina }); } catch {}
        return { ok: true, status: 'aprovado', licenca: st };
      }
      return { ok: true, status: d.status || 'pendente' };
    } catch (e) {
      return { ok: false, erro: e.message };
    }
  });
  ipcMain.handle('ativarLicenca', async (_e, codigo) => {
    try {
      licenca.ativar(dirDados, codigo);
      const st = await conferirLicenca();
      if (st.ativo && db) {
        try { api._audit('ativar_licenca', 'sistema', null, { tipo: st.tipo, validade: st.validade, maquina: st.codigo_maquina }); } catch {}
      }
      return st;
    } catch (e) {
      return { ...licenca.status(dirDados), erro: e.message };
    }
  });

  // Endereço do painel das meninas e QR Code para abrir no celular.
  ipcMain.handle('painelInfo', async () => {
    if (!api.sessao()) return { erro: 'Faça login.' };
    const info = await painel.info();
    for (const e of info.enderecos) {
      if (e.tipo === 'principal' || e.tipo === 'rede' || e.tipo === 'outro') e.qr = await QRCode.toDataURL(e.url, { margin: 1, width: 240 });
    }
    return { ...info, erro: painelErro, qr: info.enderecos[0] && info.enderecos[0].qr ? info.enderecos[0].qr : null };
  });
  // Mesma coisa, mas para o PAINEL COMPLETO no celular (dona e gerente): endereço /sistema + QR Code.
  ipcMain.handle('painelSistemaInfo', async () => {
    if (!api.sessao()) return { erro: 'Faça login.' };
    const info = await painel.info();
    const enderecos = [];
    for (const e of info.enderecos) {
      if (e.tipo === 'principal' || e.tipo === 'rede' || e.tipo === 'outro' || e.tipo === 'remoto') {
        const url = String(e.url).replace(/\/+$/, '') + '/sistema';
        enderecos.push({ ...e, url, qr: await QRCode.toDataURL(url, { margin: 1, width: 240 }) });
      }
    }
    return { ativo: info.ativo, erro: painelErro, enderecos };
  });
  // Diagnóstico do painel: responde neste computador? rede Pública ou Privada? firewall bloqueando?
  ipcMain.handle('painelDiagnostico', async () => {
    if (!api.sessao()) return { erro: 'Faça login.' };
    const info = await painel.info();
    const testes = [];
    for (const e of info.enderecos.filter((x) => x.tipo !== 'sem_rede')) testes.push({ ...e, responde: await rede.testarEndereco(e.url) });
    const sistema = await rede.diagnosticoWindows(process.execPath, info.porta);
    return {
      remoto_liberado: !!(sistema && !sistema.erro && rede.regraAceitaRemoto(sistema.nossa)),
      ativo: info.ativo,
      porta: info.porta || Number(api._config().painel_porta) || 3700,
      erro: painelErro,
      windows: process.platform === 'win32',
      testes,
      sistema,
      comando: rede.comandoManual(info.porta || Number(api._config().painel_porta) || 3700),
    };
  });
  ipcMain.handle('painelLiberarFirewall', async () => {
    if (!api.sessao()) return { erro: 'Faça login.' };
    const porta = (await painel.info()).porta || Number(api._config().painel_porta) || 3700;
    const r = await rede.liberarFirewall(process.execPath, porta);
    api._audit('liberar_firewall', 'sistema', null, { porta, ok: !!r.ok });
    return r;
  });
  ipcMain.handle('painelAbrirNoPC', async (_e, url) => {
    const info = await painel.info();
    if (info.enderecos.some((e) => e.url === url)) await shell.openExternal(url);
  });
  ipcMain.handle('painelReiniciar', async () => {
    if (!api._ehAdmin()) return { erro: 'Somente a dona.' };
    await ligarPainel();
    return { ok: !painelErro, erro: painelErro };
  });

  ipcMain.handle('api', async (_e, nome, args) => {
    try {
      if (!lic.ativo) throw new Error('Sistema não ativado.');
      if (!PERMITIDAS.has(nome)) throw new Error(`Função desconhecida: ${nome}`);
      return { ok: true, data: api[nome](args || {}) };
    } catch (err) {
      return { ok: false, erro: err.message };
    }
  });

  ipcMain.handle('escolherLogo', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Escolha o logotipo',
      filters: [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
      properties: ['openFile'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const f = r.filePaths[0];
    if (fs.statSync(f).size > 2 * 1024 * 1024) return { erro: 'A imagem precisa ter menos de 2 MB.' };
    const ext = path.extname(f).slice(1).toLowerCase();
    const mime = ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    return { dataUrl: `data:${mime};base64,${fs.readFileSync(f).toString('base64')}` };
  });

  ipcMain.handle('backup', async () => {
    // O arquivo tem todos os dados (inclusive o dinheiro esperado), então só a dona pode exportar.
    if (!api._ehAdmin()) return { erro: 'Somente a dona pode fazer backup.' };
    const nome = `backup-caixa-${new Date().toISOString().slice(0, 10)}.db`;
    const r = await dialog.showSaveDialog(win, { title: 'Salvar backup', defaultPath: nome, filters: [{ name: 'Backup', extensions: ['db'] }] });
    if (r.canceled || !r.filePath) return null;
    db.save();
    fs.copyFileSync(dbFile(), r.filePath);
    api._audit('backup', 'sistema', null, { arquivo: r.filePath });
    return { arquivo: r.filePath };
  });

  // Aviso do tempo do quarto/saída: notificação do Windows e a barra de tarefas piscando,
  // mesmo com a janela minimizada ou atrás de outras.
  ipcMain.handle('alertaTempo', async (_e, { titulo, texto } = {}) => {
    if (!win) return;
    if (!win.isFocused()) win.flashFrame(true);
    if (Notification.isSupported()) {
      const n = new Notification({ title: String(titulo || 'Tempo'), body: String(texto || ''), urgency: 'critical', timeoutType: 'never' });
      n.on('click', () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
      n.show();
    }
  });

  ipcMain.handle('verificarAtualizacao', async () => {
    if (!updater) return { ok: false, motivo: app.isPackaged ? 'indisponivel' : 'desenvolvimento' };
    updater.checkForUpdates().catch(() => {});
    return { ok: true, versao: app.getVersion() };
  });
  ipcMain.handle('baixarAtualizacao', async () => {
    if (!updater) return { erro: 'Atualização indisponível.' };
    try { await updater.downloadUpdate(); return { ok: true }; } catch (e) { return { erro: String((e && e.message) || e) }; }
  });
  ipcMain.handle('instalarAtualizacao', async () => {
    if (!updater) return { erro: 'Atualização indisponível.' };
    if (db) db.save(); // garante o banco salvo antes de reiniciar
    setImmediate(() => updater.quitAndInstall(false, true));
    return { ok: true };
  });
  ipcMain.handle('versaoApp', async () => app.getVersion());

  // Impressão (térmica 58/80 mm ou comum). opcoes: { impressora, largura (mm), altura (mm), silenciosa }
  // A página tem a largura do papel e a altura do conteúdo, para a térmica não puxar papel em branco.
  ipcMain.handle('imprimir', async (_e, opcoes = {}) => {
    const largura = Number(opcoes.largura) === 58 ? 58 : 80;
    const altura = Math.min(Math.max(Math.ceil(Number(opcoes.altura) || 0) + 10, 50), 3000);
    const silenciosa = !!opcoes.silenciosa;
    let deviceName = String(opcoes.impressora || '');
    if (deviceName) {
      const lista = await win.webContents.getPrintersAsync().catch(() => []);
      if (!lista.some((p) => p.name === deviceName)) {
        if (silenciosa) return { ok: false, motivo: `Impressora "${deviceName}" não encontrada. Confira em Configurações > Impressora.` };
        deviceName = '';
      }
    }
    const config = {
      silent: silenciosa,
      printBackground: true,
      margins: { marginType: 'none' },
      pageSize: { width: largura * 1000, height: altura * 1000 }, // em mícrons
    };
    if (deviceName) config.deviceName = deviceName;
    return new Promise((resolve) => {
      win.webContents.print(config, (ok, motivo) => resolve({ ok, motivo: ok ? null : motivo }));
    });
  });
  ipcMain.handle('listarImpressoras', async () => {
    const lista = await win.webContents.getPrintersAsync().catch(() => []);
    return lista.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }));
  });

  win = new BrowserWindow({
    icon: path.join(__dirname, 'assets', 'icone.ico'),
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 680,
    title: 'Caixa Boate',
    backgroundColor: '#14121a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // O cronômetro e o apito continuam funcionando com a janela minimizada.
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.on('focus', () => win.flashFrame(false));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  iniciarAtualizacao();
}

// Atualização automática pelo GitHub Releases (grátis). O app continua funcionando sem internet;
// se houver internet, ele avisa a dona quando sai uma versão nova. Nada é instalado sem o OK dela.
function iniciarAtualizacao() {
  if (!app.isPackaged) return; // só no programa instalado (não no modo de desenvolvimento)
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return; }
  autoUpdater.autoDownload = false;        // só baixa quando a dona mandar
  autoUpdater.autoInstallOnAppQuit = false; // nunca instala sozinho ao fechar
  const envia = (dados) => { if (win && !win.isDestroyed()) win.webContents.send('atualizacao', dados); };
  autoUpdater.on('checking-for-update', () => envia({ estado: 'verificando' }));
  autoUpdater.on('update-available', (i) => envia({ estado: 'disponivel', versao: i.version, notas: i.releaseNotes }));
  autoUpdater.on('update-not-available', () => envia({ estado: 'atual', versao: app.getVersion() }));
  autoUpdater.on('error', (e) => envia({ estado: 'erro', erro: String((e && e.message) || e) }));
  autoUpdater.on('download-progress', (pr) => envia({ estado: 'baixando', porcento: Math.round(pr.percent) }));
  autoUpdater.on('update-downloaded', (i) => envia({ estado: 'pronta', versao: i.version }));
  updater = autoUpdater;
  const checar = () => { updater.checkForUpdates().catch(() => {}); };
  setTimeout(checar, 8000);                 // confere pouco depois de abrir
  setInterval(checar, 3 * 60 * 60 * 1000);  // e de 3 em 3 horas
}

if (process.platform === 'win32') app.setAppUserModelId('br.com.caixaboate'); // necessário para notificações no Windows
app.whenReady().then(iniciar);
app.on('window-all-closed', () => {
  if (db) db.save();
  app.quit();
});
