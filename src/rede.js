// Rede local e firewall do Windows para o painel das meninas.
const os = require('os');
const dgram = require('dgram');
const http = require('http');
const { execFile } = require('child_process');

// Placas que não levam ao roteador da casa (máquinas virtuais, VPN, WSL...).
const VIRTUAL = /virtual|vbox|vmware|vethernet|hyper-v|wsl|docker|tailscale|zerotier|hamachi|radmin|loopback|bluetooth|\btap\b|\btun\b|vpn|npcap|teredo|isatap|nordlynx|wireguard/i;

// Endereços do Tailscale (100.64.0.0/10): rede privada e criptografada entre os aparelhos da conta da casa.
// É por eles que a dona acessa o sistema de casa, sem abrir porta no roteador.
const FAIXA_TAILSCALE = '100.64.0.0/10';
function ehTailscale(ip) {
  const m = /^100\.(\d+)\./.exec(String(ip));
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

function ipPrivado(ip) {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

// IP da placa que o Windows usa para chegar ao roteador. Não envia nada pela rede.
function ipPrincipal() {
  return new Promise((resolve) => {
    let feito = false;
    const s = dgram.createSocket('udp4');
    const fim = (v) => {
      if (feito) return;
      feito = true;
      try { s.close(); } catch {}
      resolve(v);
    };
    s.on('error', () => fim(null));
    setTimeout(() => fim(null), 1000);
    try {
      s.connect(53, '8.8.8.8', () => {
        try { fim(s.address().address); } catch { fim(null); }
      });
    } catch {
      fim(null);
    }
  });
}

// Lista os endereços do computador, o mais provável (o da rede da casa) primeiro.
function classificarEnderecos(interfaces, principal) {
  const lista = [];
  for (const [nome, ifs] of Object.entries(interfaces || {})) {
    for (const i of ifs || []) {
      if (i.family !== 'IPv4' && i.family !== 4) continue;
      if (i.internal) continue;
      let tipo;
      if (i.address.startsWith('169.254.')) tipo = 'sem_rede';
      else if (ehTailscale(i.address)) tipo = 'remoto';
      else if (VIRTUAL.test(nome)) tipo = 'virtual';
      else if (i.address === principal) tipo = 'principal';
      else if (ipPrivado(i.address)) tipo = 'rede';
      else tipo = 'outro';
      lista.push({ nome, ip: i.address, tipo });
    }
  }
  const ordem = { principal: 0, rede: 1, outro: 2, remoto: 3, virtual: 4, sem_rede: 5 };
  return lista.sort((a, b) => ordem[a.tipo] - ordem[b.tipo]);
}

async function enderecosLocais() {
  return classificarEnderecos(os.networkInterfaces(), await ipPrincipal());
}

// Confere se o painel responde em cada endereço (teste feito no próprio computador).
function testarEndereco(url) {
  return new Promise((resolve) => {
    const req = http.get(url + '/api/marca', { timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

const NOME_REGRA = 'Caixa Boate - painel das meninas';
const aspas = (s) => String(s).replace(/'/g, "''");

function scriptDiagnostico(exe, porta) {
  return `
$ErrorActionPreference = 'SilentlyContinue'
$exe = '${aspas(exe)}'
$perfis = @(Get-NetConnectionProfile | ForEach-Object { @{ placa = $_.InterfaceAlias; rede = $_.Name; categoria = [string]$_.NetworkCategory } })
$gw = @(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | ForEach-Object { @{ placa = $_.InterfaceAlias; roteador = $_.IPv4DefaultGateway.NextHop; ip = ($_.IPv4Address | Select-Object -First 1).IPAddress } })
$regras = @(Get-NetFirewallApplicationFilter | Where-Object { $_.Program -eq $exe } | Get-NetFirewallRule | Where-Object { [string]$_.Direction -eq 'Inbound' } | ForEach-Object { @{ nome = $_.DisplayName; acao = [string]$_.Action; perfil = [string]$_.Profile; ativa = [string]$_.Enabled } })
$nossa = @(Get-NetFirewallRule -DisplayName '${NOME_REGRA}' | ForEach-Object { @{ nome = $_.DisplayName; acao = [string]$_.Action; perfil = [string]$_.Profile; ativa = [string]$_.Enabled; remoto = ((@($_ | Get-NetFirewallAddressFilter | ForEach-Object { $_.RemoteAddress })) -join ',') } })
@{ perfis = $perfis; roteadores = $gw; regras = $regras; nossa = $nossa } | ConvertTo-Json -Depth 4 -Compress
`;
}

// Roda como administrador: tira os bloqueios do programa e libera a porta só para a rede local e para os
// aparelhos do Tailscale da casa (acesso de casa). Ninguém de fora, pela internet aberta, alcança a porta.
function scriptLiberar(exe, porta) {
  return `
$ErrorActionPreference = 'Stop'
$exe = '${aspas(exe)}'
Get-NetFirewallApplicationFilter | Where-Object { $_.Program -eq $exe } | Get-NetFirewallRule | Where-Object { [string]$_.Direction -eq 'Inbound' -and [string]$_.Action -eq 'Block' } | Remove-NetFirewallRule
Get-NetFirewallRule -DisplayName '${NOME_REGRA}' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName '${NOME_REGRA}' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${Number(porta)} -Program $exe -Profile Any -RemoteAddress @('LocalSubnet','${FAIXA_TAILSCALE}') | Out-Null
`;
}

const codificar = (script) => Buffer.from(script, 'utf16le').toString('base64');

function powershell(args, timeout = 60000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), erro: err && err.message, codigo: err ? err.code : 0 });
    });
  });
}

async function diagnosticoWindows(exe, porta) {
  if (process.platform !== 'win32') return null;
  const r = await powershell(['-EncodedCommand', codificar(scriptDiagnostico(exe, porta))]);
  try {
    const d = JSON.parse(r.stdout.trim() || '{}');
    const lista = (v) => (Array.isArray(v) ? v : v ? [v] : []);
    return { perfis: lista(d.perfis), roteadores: lista(d.roteadores), regras: lista(d.regras), nossa: lista(d.nossa) };
  } catch {
    return { erro: 'Não foi possível ler as configurações do Windows.' };
  }
}

// A regra do firewall já aceita o Tailscale? (versões até a 1.4 liberavam só a rede local)
function regraAceitaRemoto(nossa) {
  return (nossa || []).some((r) => r.acao === 'Allow' && r.ativa === 'True' && /100\.64\.0\.0/.test(String(r.remoto || '')));
}

// Abre a janela de permissão do Windows (UAC). A pessoa precisa clicar em "Sim".
async function liberarFirewall(exe, porta) {
  if (process.platform !== 'win32') return { erro: 'Só funciona no Windows.' };
  const interno = codificar(scriptLiberar(exe, porta));
  const externo = `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${interno}'; exit $p.ExitCode } catch { exit 1223 }`;
  const r = await powershell(['-Command', externo], 120000);
  if (r.ok) return { ok: true };
  if (r.codigo === 1223) return { erro: 'A permissão de administrador não foi dada.' };
  return { erro: 'Não foi possível liberar o firewall. Use o comando manual abaixo.' };
}

function comandoManual(porta) {
  return `netsh advfirewall firewall add rule name="${NOME_REGRA}" dir=in action=allow protocol=TCP localport=${Number(porta)} profile=any remoteip=localsubnet,${FAIXA_TAILSCALE}`;
}

module.exports = { ehTailscale, regraAceitaRemoto, FAIXA_TAILSCALE, enderecosLocais, classificarEnderecos, ipPrincipal, testarEndereco, diagnosticoWindows, liberarFirewall, comandoManual, scriptLiberar, scriptDiagnostico };
