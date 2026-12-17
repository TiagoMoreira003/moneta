// Validação da interface com Playwright.
// Arranca um servidor Moneta descartável (porta livre, cópia dos dados SEM chaves API, numa pasta temporária),
// dá à página uma carteira fictícia e percorre todas as páginas em ecrã largo e telemóvel.
// Uso: node scripts/validar.mjs   (sai com código 1 se alguma verificação falhar)
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.validacao');
const VIEWS = ['visao', 'investimentos', 'impostos', 'poupanca', 'objetivos', 'assistente', 'recursos'];
const SIZES = [{ name: 'desktop', width: 1440, height: 900 }, { name: 'telemovel', width: 375, height: 812, isMobile: true }];

// Carteira fictícia: só para exercitar a página de Investimentos sem tocar na corretora
const FAKE_POSITIONS = [
  { ticker: 'AAA_US_EQ', short: 'AAA', name: 'Alpha Tech Inc.', type: 'STOCK', sector: 'Tecnologia', quantity: 10.5, averagePrice: 100, currentPrice: 120, priceCcy: 'USD', value: 1160, ppl: 190, pplPct: 19.6, dividend: { status: 'paga', freq: 'trimestral', months: 'mar · jun · set · dez' } },
  { ticker: 'BBB_EQ', short: 'BBB', name: 'Beta Saúde SA', type: 'STOCK', sector: 'Saúde', quantity: 20, averagePrice: 40, currentPrice: 35, priceCcy: 'EUR', value: 700, ppl: -100, pplPct: -12.5, dividend: { status: 'nao' } },
  { ticker: 'CCCa_EQ', short: 'CCC', isin: 'XX0000000CCC', broker: 't212', name: 'iShares Core MSCI World UCITS ETF (Acc)', type: 'ETF', sector: 'Diversificado (ETF)', quantity: 5.25, averagePrice: 90, currentPrice: 100, priceCcy: 'EUR', value: 525, ppl: 52.5, pplPct: 11.1, dividend: { status: 'acumula' } },
  { ticker: 'DDD_EQ', short: 'DDD', name: 'Delta Ouro ETC', type: 'ETF', sector: 'Ouro e matérias-primas', quantity: 1, averagePrice: 300, currentPrice: 290, priceCcy: 'EUR', value: 290, ppl: -10, pplPct: -3.3, dividend: { status: 'desconhecido' } },
];
const FAKE_BROKER = { currency: 'EUR', total: 3181.7, free: 506.7, invested: 2542.5, ppl: 132.5, result: -20, totalEUR: 3181.7, freeEUR: 506.7, positions: FAKE_POSITIONS, fetchedAt: new Date().toISOString() };
// IBKR fictícia (extrato de ontem): CCC também está na Trading 212 (mesmo ISIN), EEE só aqui, e dinheiro em euros e dólares
const localYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const FAKE_IBKR_POSITIONS = [
  { ticker: 'ibkr:1001', broker: 'ibkr', short: 'CCC', isin: 'XX0000000CCC', name: 'ISHARES CORE MSCI WORLD', type: 'ETF', sector: 'Diversificado (ETF)', quantity: 3, averagePrice: 90, currentPrice: 100, priceCcy: 'EUR', value: 300, ppl: 30, pplPct: 11.1, dividend: { status: 'acumula' } },
  { ticker: 'ibkr:1002', broker: 'ibkr', short: 'EEE', isin: 'XX0000000EEE', name: 'Epsilon Energia', type: 'STOCK', sector: 'Energia', quantity: 40, averagePrice: 10.5, currentPrice: 10, priceCcy: 'EUR', value: 400, ppl: -20, pplPct: -4.8, dividend: { status: 'paga', freq: 'anual', months: 'mai' } },
];
const FAKE_IBKR = { broker: 'ibkr', currency: 'EUR', total: 1238, totalEUR: 1238, free: 538, freeEUR: 538, invested: 690, ppl: 10,
  cash: [{ ccy: 'EUR', amount: 150, eur: 150 }, { ccy: 'USD', amount: 420, eur: 388 }], positions: FAKE_IBKR_POSITIONS,
  statementDate: localYmd(new Date(Date.now() - 864e5)), fxDate: localYmd(new Date(Date.now() - 864e5)), fetchedAt: new Date().toISOString() };
const FAKE_IBKR_KEY = { id: 'fake-ibkr', platform: 'ibkr', label: 'IBKR (teste)', env: 'live', hint: '••••0000', hasSecret: true, active: true, createdAt: new Date().toISOString() };
// Binance e Kraken fictícias, com a forma de summary.exchanges. ADA está nas duas contas, com preços diferentes
const EX_NAME = { binance: 'Binance', kraken: 'Kraken' };
const coin = (asset, qty, price, earnQty = 0, kind = 'cripto') => ({ asset, qty, price, value: Math.round(qty * price * 100) / 100, kind, earnQty });
const fakeEx = (id, items, extra = {}) => {
  const sum = (f) => Math.round(items.filter(f).reduce((s, i) => s + i.value, 0) * 100) / 100;
  return { id, name: EX_NAME[id], at: new Date(Date.now() - 3 * 6e4).toISOString(), totalEUR: sum(() => true), freeEUR: sum((i) => i.kind === 'dinheiro'), items, unpriced: [], missing: [], ...extra };
};
const BINANCE = fakeEx('binance', [coin('BTC', 0.01234567, 50000), coin('ADA', 1000, 0.5, 250), coin('SHIB', 1500000.5, 0.0000081), coin('EUR', 40, 1, 0, 'dinheiro')]);
const KRAKEN = fakeEx('kraken', [coin('ADA', 500, 0.52, 500), coin('SOL', 2, 100), coin('USD', 100, 0.9, 0, 'dinheiro')]);
const exKey = (id) => ({ id: 'fake-' + id, platform: id, label: `${EX_NAME[id]} (teste)`, env: 'live', hint: '••••0000', hasSecret: true, active: true, createdAt: new Date().toISOString(), summary: { positions: 3 } });
const FAKE_RETURNS = { configured: true, missing: [], since: '2024-01-10', count: 3, netIn: 2500, deposited: 2500, withdrawn: 0, value: 3181.7, gain: 681.7, irr: 0.11, invested: null,
  benchmark: { id: 'world', name: 'Mundo (VWCE)', value: 3000, gain: 500, irr: 0.08, options: [{ id: 'world', name: 'Mundo (VWCE)' }] } };
const ALL_ROWS =FAKE_POSITIONS.length + 1; // CCC junta-se numa linha; EEE é a linha a mais

// ---------- Impostos, dividendos e recuperação: respostas fictícias, com a forma que o servidor devolve ----------
const YEAR = new Date().getFullYear();
const ymAt = (n) => { const d = new Date(); return localYmd(new Date(d.getFullYear(), d.getMonth() + n, 1)).slice(0, 7); };
const IB_OK = { missing: [], from: `${YEAR - 1}-01-02`, to: localYmd(new Date()), partial: false, error: null };
const add2 = (items) => Math.round(items.reduce((s, i) => s + (i.net || 0), 0) * 100) / 100;

// T212: +200 e -50 em vendas, 40 de dividendos, 10 de juros. IBKR: -100 em vendas, 20 de dividendos, 5 de juros (1 retido)
function fakeTax({ t212 = true, ibkr = IB_OK, missing = [] } = {}) {
  const noIb = (s) => !ibkr || ibkr.missing.includes(s) || (ibkr.error && !ibkr.from);
  const list = [
    ...(t212 && !missing.includes('history:orders') ? [{ date: `${YEAR}-03-10`, ticker: 'AAA_US_EQ', short: 'AAA', broker: 't212', name: 'Alpha', qty: 1, pnl: 200 }, { date: `${YEAR}-02-10`, ticker: 'BBB_EQ', short: 'BBB', broker: 't212', name: 'Beta', qty: 1, pnl: -50 }] : []),
    ...(noIb('trades') ? [] : [{ date: `${YEAR}-01-20`, ticker: 'ibkr:1002', short: 'EEE', broker: 'ibkr', name: 'Epsilon', qty: 2, pnl: -100 }]),
  ];
  const sum = (f) => list.filter(f).reduce((s, x) => s + x.pnl, 0), gains = sum((x) => x.pnl > 0), losses = sum((x) => x.pnl < 0), net = gains + losses;
  const cash = !noIb('cash'), gross = (t212 ? 40 : 0) + (cash ? 20 : 0), withheld = gross * 0.15, received = (t212 ? 10 : 0) + (cash ? 5 : 0);
  return { configured: true, year: YEAR, fetchedAt: Date.now(), t212, missing, errors: [], ibkr,
    sales: { count: list.length, gains, losses, net, fees: 0, tax: Math.max(0, net * 0.28), list },
    dividends: { count: (t212 ? 2 : 0) + (cash ? 1 : 0), gross, net: gross - withheld, withheld, credit: withheld, tax: gross * 0.13, ptGross: 0 },
    interest: { received, withheld: cash ? 1 : 0, tax: received * 0.28 } };
}
// T212: 10,50 recebidos e 11 estimados. IBKR: 20,25 recebidos, 21 estimados e 1 pagamento por saber
function fakeDividends({ t212 = true, ibkr = IB_OK, t212Error = null, dvErrors = [] } = {}) {
  if (t212Error) t212 = false;
  const cash = ibkr && !ibkr.missing.includes('cash') && !(ibkr.error && !ibkr.from);
  const A = { ticker: 'AAA_US_EQ', short: 'AAA', name: 'Alpha Tech Inc.', broker: 't212' }, E = { ticker: 'ibkr:1002', short: 'EEE', name: 'Epsilon Energia', broker: 'ibkr' };
  const got = [...(t212 ? [{ ...A, net: 10.5, gross: 12, withheld: 1.5 }] : []), ...(cash ? [{ ...E, net: 20.25, gross: 25, withheld: 4.75 }] : [])];
  const est = [...(t212 ? [{ ...A, net: 11, estimated: true }] : []), ...(cash ? [{ ...E, net: 21, estimated: true }] : [])];
  const unk = ibkr ? [{ ...E, net: null, gross: null, withheld: null, estimated: true }] : [];
  const past = Array.from({ length: 12 }, (_, i) => { const ym = ymAt(i - 12), items = i === 8 ? got.map((x) => ({ ...x, date: `${ym}-15` })) : []; return { ym, net: add2(items), items }; });
  const next = Array.from({ length: 12 }, (_, i) => { const items = i === 2 ? est : i === 5 ? unk : []; return { ym: ymAt(i), received: 0, expected: add2(items), items }; });
  const all = next.flatMap((m) => m.items.map((x) => ({ ym: m.ym, ...x })));
  return { configured: true, missing: [], errors: [...(t212Error ? [t212Error] : []), ...dvErrors], fetchedAt: Date.now(), ibkr, past, next, received12: add2(got), expected12: add2(all), unknownCount: unk.length, upcoming: all.slice(0, 3) };
}
const RECOVERY = { at: new Date().toISOString(), restoredFrom: `${YEAR}-01-05`, damagedFile: `patrimonio-danificado-${YEAR}-01-06T10-00-00.json`,
  dataDir: 'C:\\Users\\pessoa-ficticia\\AppData\\Roaming\\UmaPastaComUmNomeMesmoMuitoCompridoParaTestarAQuebraDeLinha\\<b id="xss">Moneta</b>' };

function dataFile() {
  const dir = process.env.MONETA_DATA ? path.resolve(process.env.MONETA_DATA)
    : process.platform === 'win32' ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Moneta')
    : path.join(os.homedir(), '.moneta');
  return path.join(dir, 'patrimonio.json');
}

// Cópia dos dados sem nenhuma chave: o servidor de teste nunca fala com a Trading 212, IBKR, Anthropic ou Google
function sanitizedDataDir() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moneta-validar-'));
  let data = {};
  try { data = JSON.parse(fs.readFileSync(dataFile(), 'utf8')); } catch {}
  data.keys = []; data.activeKeys = {};
  // Histórico fictício nos objetivos (só nesta cópia) para testar a linha do caminho real
  const ago = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  // Sem objetivos (instalação nova, MONETA_DATA vazia): um fictício, para correrem sempre as mesmas verificações
  if (!data.goals?.length) data.goals = [{ id: 'objetivo-ficticio', kind: 'casa', name: 'Casa (teste)', target: 20000, saved: null, monthly: 200, deadline: `${new Date().getFullYear() + 5}-06`, note: '', primary: true, alloc: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }];
  for (const g of data.goals) g.hist = [{ d: ago(20), v: 0 }, { d: ago(10), v: 50 }, { d: ago(3), v: 120 }];
  if (data.settings?.t212) data.settings.t212 = { env: 'live' };
  fs.writeFileSync(path.join(tmp, 'patrimonio.json'), JSON.stringify(data));
  return tmp;
}

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().once('error', rej).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});

async function startServer() {
  const port = await freePort(), dir = sanitizedDataDir();
  const proc = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), MONETA_DATA: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(url + '/api/state')).ok) return { url, proc, dir }; } catch {}
    if (proc.exitCode != null) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  fs.rmSync(dir, { recursive: true, force: true });
  throw new Error('O servidor de teste não arrancou.\n' + log.slice(-800));
}

// Cenários de dados: cada um abre a página de novo com as corretoras e as respostas que se quer testar
async function validarDados({ browser, srv, size, ok, screenshots }) {
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: !!size.isMobile, hasTouch: !!size.isMobile, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { try { localStorage.clear(); } catch {} }); // cada cenário começa em "Todas"
  const errors = [], taxCalls = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let sc = {};
  const pub = (j) => {
    j.settings = { ...j.settings, t212: { ...(j.settings?.t212 || {}), configured: sc.t212, env: 'live' }, tax: sc.manual ? { [YEAR]: sc.manual } : {} };
    j.exchanges = ['binance', 'kraken']; j.platforms = { ...j.platforms, ...EX_NAME };
    j.keys = [...(sc.ibkr ? [FAKE_IBKR_KEY] : []), ...(sc.exKeys || (sc.ex || []).map((x) => x.id)).map(exKey)];
    j.recovery = sc.recovery || null;
    if (sc.ai) j.aiProvider = 'gemini'; // as sugestões só aparecem com um assistente ligado
    if (sc.goals) j.goals = sc.goals;
    if (sc.assets) j.assets = sc.assets;
    if ('birthDate' in sc) j.settings.birthDate = sc.birthDate;
    return j;
  };
  const getJson = async (p) => (await fetch(srv.url + p)).json();
  await page.route('**/api/state', async (r) => r.fulfill({ json: pub(await getJson('/api/state')) }));
  await page.route('**/api/recovery/dismiss', async (r) => {
    if (r.request().method() !== 'POST') return r.fulfill({ status: 405, json: { error: 'método errado' } });
    if (sc.dismissFails) { sc.dismissFails = false; return r.fulfill({ status: 500, json: { error: 'disco cheio' } }); }
    sc.recovery = null; return r.fulfill({ json: pub(await getJson('/api/state')) });
  });
  // O resumo, com as mesmas regras de summary() em server.js: o dinheiro livre vai para "emergencia" e uma conta sem dados não conta
  const summary = async (r) => {
    const s = await getJson('/api/summary'), ex = sc.ex || [], byCat = {};
    const broker = !sc.t212 ? null : sc.t212Loading ? undefined : sc.t212Error ? { error: sc.t212Error } : sc.brokerData || FAKE_BROKER, ibkr = sc.ibkr ? sc.ibkrData || FAKE_IBKR : null;
    const put = (k, v) => { if (v) byCat[k] = (byCat[k] || 0) + v; };
    let assetsTotal = 0, liabilities = 0;
    for (const a of sc.assets || (await getJson('/api/state')).assets) {
      if (a.type === 'divida') liabilities += a.value || 0; else { assetsTotal += a.value || 0; put(a.type, a.value || 0); }
    }
    for (const b of [broker, ibkr]) if (b && (!b.error || b.stale)) {
      const pos = b.positions.reduce((t, p) => t + p.value, 0);
      put('emergencia', b.freeEUR); assetsTotal += b.totalEUR;
      for (const p of b.positions) put(p.type === 'ETF' ? 'etf' : 'acoes', p.value / pos * (b.totalEUR - b.freeEUR));
    }
    for (const x of ex) if (x.items) { put('cripto', x.totalEUR - x.freeEUR); put('emergencia', x.freeEUR); assetsTotal += x.totalEUR; }
    return r.fulfill({ json: { ...s, assetsTotal, liabilities, net: assetsTotal - liabilities, byCat, broker, ibkr, exchanges: ex } });
  };
  await page.route('**/api/returns*', (r) => r.fulfill({ json: sc.t212 ? FAKE_RETURNS : { configured: false } }));
  await page.route('**/api/summary', summary);
  await page.route('**/api/broker/refresh', summary);
  await page.route('**/api/tax/estimate*', async (r) => { taxCalls.push(r.request().url()); if (sc.taxFails) return r.fulfill({ status: 502, json: { error: 'sem rede' } }); await sc.taxWait; return r.fulfill({ json: fakeTax(sc) }); });
  await page.route('**/api/dividends*', (r) => r.fulfill({ json: fakeDividends(sc) }));
  const open = async (view, scenario) => {
    sc = { t212: true, ibkr: IB_OK, ...scenario };
    await page.goto('about:blank');
    await page.goto(`${srv.url}/#${view}`, { waitUntil: scenario.taxWait ? 'load' : 'networkidle' });
    if (scenario.taxWait) await page.locator('#net', { hasText: '€' }).waitFor({ state: 'attached' });
  };
  const text = async (sel) => (await page.locator(sel).innerText()).replace(/\s+/g, ' ');
  const end = async (name) => {
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(over <= 1, `${name} (${size.name}): sem scroll para o lado (${over}px a mais)`);
    if (screenshots) await page.screenshot({ path: path.join(OUT, `${size.name}-${name.replace(/[^a-z0-9]+/gi, '-')}.png`), fullPage: true });
  };
  const at = (name) => `${name} (${size.name})`;

  // Ficheiro de dados danificado: com cópia reposta e sem cópia
  let w = at('recuperação');
  await open('visao', { recovery: RECOVERY, dismissFails: true });
  let t = await text('#recovery');
  ok(new RegExp(`cópia de 5 jan ${YEAR}`).test(t) && /pode faltar/.test(t), `${w}: diz que cópia foi reposta e que pode faltar o mais recente`);
  ok(t.includes(RECOVERY.damagedFile) && t.includes(RECOVERY.dataDir) && await page.locator('#xss').count() === 0, `${w}: mostra o ficheiro e a pasta, sem interpretar HTML`);
  ok(await page.locator('#recovery').getAttribute('role') === 'alert', `${w}: o aviso é anunciado (role="alert")`);
  for (const v of VIEWS) {
    await page.evaluate((h) => { location.hash = h; }, v);
    await page.waitForTimeout(60);
    ok(await page.locator('#recovery .banner').isVisible(), `${w}: o aviso aparece em ${v}`);
  }
  await page.evaluate(() => { location.hash = 'visao'; });
  await end('recuperacao-reposta');
  const gotIt = page.getByRole('button', { name: 'Percebi' });
  await gotIt.click();
  await page.waitForTimeout(150);
  ok(/disco cheio/.test(await text('#recovery')) && await gotIt.isEnabled(), `${w}: se fechar falhar, o aviso fica e diz porquê`);
  await gotIt.focus(); await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  ok(await page.locator('#recovery .banner').count() === 0, `${w}: "Percebi" fecha o aviso (com o teclado)`);
  ok(await page.evaluate(() => document.activeElement?.tagName) === 'H1', `${w}: depois de fechar, o foco vai para o título da página`);
  await open('recursos', { recovery: { ...RECOVERY, restoredFrom: null } });
  t = await text('#recovery');
  ok(/não havia uma cópia/.test(t) && /começou vazia/.test(t) && /não o apagues/.test(t), `${w}: sem cópia, diz que começou vazia e para não apagar o ficheiro`);
  await end('recuperacao-sem-copia');

  // Impostos com as duas corretoras: 200 - 50 - 100 = 50 de saldo, 14 € de imposto
  w = at('impostos, duas corretoras');
  await open('impostos', { manual: { gains: 999 } });
  const box = (n) => `#taxBody .tax-box:nth-child(${n})`;
  t = await text(box(1));
  ok(/saldo 50,00/.test(t) && /Vendas 14,00/.test(t), `${w}: as perdas da IBKR abatem aos ganhos da T212, e os campos à mão escondidos não contam`);
  ok(/AAA T212/.test(t) && /EEE IBKR/.test(t), `${w}: cada venda diz a corretora`);
  ok(await page.locator('#taxBody input[name="gains"]').count() === 0, `${w}: sem campos à mão quando está tudo lido`);
  ok(/retiveram 1,00.*não desconta/.test(await text(box(3))), `${w}: diz o imposto retido nos juros e que não é descontado`);
  ok(!/conta incompleta/.test(await text('#taxBody')), `${w}: com tudo lido não fala em conta incompleta`);
  await end('impostos-duas');
  const before = taxCalls.length;
  await page.locator('#btnRefresh').dispatchEvent('click'); // escondido no telemóvel
  await page.waitForTimeout(400);
  ok(taxCalls.length > before, `${w}: o botão de atualizar volta a pedir os impostos`);

  w = at('impostos, só IBKR');
  await open('impostos', { t212: false });
  t = await text('#taxBody');
  ok(/menos-valias -100,00/.test(t) && /Bruto 20,00/.test(t) && /Recebidos 5,00/.test(t), `${w}: lê vendas, dividendos e juros`);
  ok(!/EEE IBKR/.test(t) && !/Trading 212/.test(t), `${w}: com uma só corretora não repete o nome nem fala da Trading 212`);
  ok(await page.locator('#banners .banner').count() === 0, `${w}: não pede para ligar a Trading 212`);
  await end('impostos-so-ibkr');

  w = at('impostos, secção em falta');
  await open('impostos', { t212: false, ibkr: { ...IB_OK, missing: ['trades', 'cash'], from: null, to: null } });
  t = await text('#taxBody');
  ok(/Transações \(Trades\) e Transações em dinheiro \(Cash Transactions\)/.test(t) && /O ID do relatório não muda/.test(t), `${w}: diz que secções juntar, no mesmo relatório`);
  ok(/Vendas por saber/.test(t) && /Dividendos por saber/.test(t) && /Juros por saber/.test(t) && /conta incompleta/.test(t), `${w}: os valores em falta dizem "por saber", nunca zero`);
  await end('impostos-ibkr-sem-seccoes');
  await page.locator('#taxBody').getByRole('button', { name: 'Ligações' }).click();
  ok(await page.locator('#dlgSettings').evaluate((d) => d.open) && await page.locator('#setLigacoes').isVisible(), `${w}: o botão abre as Ligações`);

  // T212 lida (saldo 150) + 50 à mão da IBKR = 200, 56 € de imposto; dividendos 40 + 10 à mão
  w = at('impostos, automático mais à mão');
  await open('impostos', { ibkr: { ...IB_OK, missing: ['trades', 'cash'], from: null, to: null }, manual: { gains: 50, dividendsGross: 10 } });
  ok(/saldo 200,00/.test(await text(box(1))) && /Vendas 56,00/.test(await text(box(1))) && /Bruto 50,00/.test(await text(box(2))), `${w}: os valores à mão somam-se aos lidos`);
  ok(/IBKR: escreve aqui só estes valores/.test(await text(box(1))), `${w}: diz de que corretora são os campos`);
  const hintGap = await page.evaluate(() => { const l = document.querySelector('.tax-sells'); return l.nextElementSibling.getBoundingClientRect().top - l.getBoundingClientRect().bottom; });
  ok(hintGap >= 12, `${w}: a nota dos campos não fica colada à última venda (${hintGap}px)`);
  await end('impostos-a-mao');

  w = at('impostos, período parcial');
  await open('impostos', { ibkr: { ...IB_OK, partial: true, from: `${YEAR}-02-07` } });
  t = await text('#taxBody');
  ok(new RegExp(`IBKR: dados desde 7 fev ${YEAR}\\. O que aconteceu antes só entra na conta se`).test(t) && /conta incompleta/.test(t), `${w}: diz desde quando há dados`);
  for (const n of [1, 2, 3]) ok(new RegExp(`IBKR antes de 7 fev ${YEAR}: escreve aqui só`).test(await text(box(n))), `${w}: os campos da caixa ${n} são só para o que veio antes`);
  ok(/câmbio do dia da venda/.test(await text('.tax-foot')), `${w}: a nota diz que os ganhos em moeda estrangeira são aproximados`);
  await end('impostos-parcial');
  // Saldo lido 50 + 30 à mão = 80, 22,40 € de imposto; nos outros, um 0 escrito também conta como resposta
  await open('impostos', { ibkr: { ...IB_OK, partial: true, from: `${YEAR}-02-07` }, manual: { gains: 30, dividendsGross: 0, interestReceived: 0 } });
  t = await text('#taxBody');
  ok(/saldo 80,00/.test(t) && /Vendas 22,40/.test(t) && /Bruto 60,00/.test(t) && /Recebidos 15,00/.test(t), `${w}: os valores à mão somam-se aos lidos`);
  ok(!/conta incompleta/.test(t) && /IBKR: dados desde/.test(t), `${w}: preenchidos os campos, deixa de estar incompleta mas o aviso fica`);
  await open('impostos', { ibkr: { ...IB_OK, missing: [], partial: true, from: `${YEAR + 1}-01-10` } });
  t = await text('#taxBody');
  ok(t.includes(`IBKR: sem dados de ${YEAR}`) && !/dados desde/.test(t) && !/antes de 10 jan/.test(t) && /Faltam as vendas da IBKR\./.test(t), `${w}: se o histórico começa depois do ano, diz que não há dados desse ano`);
  await end('impostos-ano-sem-dados');
  await open('impostos', { ibkr: null });
  ok(!/câmbio do dia da venda/.test(await text('.tax-foot')), `${w}: sem IBKR, a nota não fala de câmbio`);

  w = at('impostos, IBKR com erro');
  await open('impostos', { ibkr: { ...IB_OK, from: null, to: null, error: 'O token Flex expirou.' } });
  ok(/Não foi possível ler a IBKR\. O token Flex expirou/.test(await text('#taxBody')) && await page.locator('#taxBody input[name="gains"]').count() === 1, `${w}: mostra o erro e os campos à mão`);
  await page.locator('#taxBody').getByRole('button', { name: 'Ligações' }).click();
  ok(await page.locator('#setLigacoes').isVisible(), `${w}: o aviso de erro também leva às Ligações`);
  await page.keyboard.press('Escape');
  await end('impostos-erro');
  sc.ibkr = IB_OK;
  await page.locator('#taxBody').getByRole('button', { name: 'Ler outra vez' }).click();
  await page.waitForTimeout(300);
  ok(/refresh=1/.test(taxCalls.at(-1)) && /saldo 50,00/.test(await text(box(1))), `${w}: "Ler outra vez" volta a pedir e mostra os valores`);

  // Dividendos por separador
  w = at('dividendos, duas corretoras');
  await open('investimentos', {});
  t = await text('#dvBody');
  ok(/Trading 212 e IBKR/.test(t) && /12 meses 30,75/.test(t) && /≈ 32,00/.test(t) && /mais 1 pagamento por saber/.test(t), `${w}: "Todas" soma as duas`);
  await page.locator('.ib-tab[data-broker="ibkr"]').click();
  t = await text('#dvBody');
  ok(/IBKR ·/.test(t) && !/Trading 212/.test(t) && /12 meses 20,25/.test(t) && /≈ 21,00/.test(t) && /mais 1 pagamento por saber/.test(t) && !/Alpha/.test(t), `${w}: separador IBKR só com os totais e pagamentos da IBKR`);
  const monthSum = await page.$$eval('#dvBody .dv-mh > span', (s) => s.map((x) => x.textContent.replace(/[^\d,]/g, '')).filter(Boolean).join());
  ok(monthSum === '21,00', `${w}: o total do mês é só o da IBKR (${monthSum})`);
  await end('dividendos-ibkr');
  await page.locator('.ib-tab[data-broker="t212"]').click();
  t = await text('#dvBody');
  ok(/Trading 212 ·/.test(t) && !/IBKR/.test(t) && /12 meses 10,50/.test(t) && /≈ 11,00/.test(t) && !/por saber/.test(t) && !/Epsilon/.test(t), `${w}: separador Trading 212 só com os dela`);

  w = at('dividendos, só IBKR');
  await open('investimentos', { t212: false });
  ok(/IBKR ·/.test(await text('#dvBody')) && /12 meses 20,25/.test(await text('#dvBody')), `${w}: o calendário aparece em Investimentos`);
  await page.evaluate(() => { location.hash = 'visao'; });
  ok(/20,25/.test(await text('#nextDiv')) && /Epsilon/.test(await text('#nextDiv')), `${w}: o cartão da Visão geral também`);

  w = at('dividendos, só Trading 212');
  await open('investimentos', { ibkr: null });
  ok(/Trading 212 ·/.test(await text('#dvBody')) && /12 meses 10,50/.test(await text('#dvBody')), `${w}: o calendário aparece como antes`);

  w = at('dividendos, secção em falta');
  await open('investimentos', { t212: false, ibkr: { ...IB_OK, missing: ['cash'], from: null } });
  t = await text('#dvBody');
  ok(/Transações em dinheiro \(Cash Transactions\)/.test(t) && /12 meses por saber/.test(t) && !/12 meses 0,00/.test(t), `${w}: diz o que falta e não mostra zero`);
  await end('dividendos-sem-seccao');
  await page.evaluate(() => { location.hash = 'visao'; });
  ok(/falta no relatório a secção Transações em dinheiro [(]Cash Transactions[)]/.test(await text('#nextDiv')), `${w}: o cartão da Visão geral também avisa`);
  await end('visao-sem-seccao');

  w = at('dividendos, período parcial');
  await open('investimentos', { ibkr: { ...IB_OK, partial: true, from: `${YEAR}-02-07` } });
  ok(/IBKR: dados desde 7 fev/.test(await text('#dvBody')), `${w}: diz desde quando há dados da IBKR`);
  await page.locator('.ib-tab[data-broker="t212"]').click();
  ok(!/IBKR/.test(await text('#dvBody')), `${w}: no separador Trading 212 a nota da IBKR não aparece`);

  w = at('dividendos, uma corretora falhou');
  await open('investimentos', { t212Error: 'A chave foi recusada.' });
  t = await text('#dvBody');
  ok(/Não foi possível ler a Trading 212\. A chave foi recusada/.test(t) && /12 meses 20,25/.test(t) && /sem os da Trading 212/.test(t), `${w}: mostra a IBKR e diz que falta a Trading 212`);
  for (const v of VIEWS.filter((x) => x !== 'recursos')) {
    await page.evaluate((h) => { location.hash = h; }, v);
    await page.waitForTimeout(60);
    ok(/Não foi possível ler a Trading 212. A chave foi recusada/.test(await text('#banners')), `${w}: o aviso do topo diz a corretora em ${v}`);
  }
  await page.evaluate(() => { location.hash = 'investimentos'; });
  await end('dividendos-t212-falhou');
  await page.locator('.ib-tab[data-broker="t212"]').click();
  ok(/por saber|falta o histórico da Trading 212/.test(await text('#dvBody')) && !/Ainda não recebeste/.test(await text('#dvBody')), `${w}: o separador da Trading 212 não parece "sem dividendos"`);
  await page.locator('.ib-tab[data-broker="ibkr"]').click();
  ok(!/Trading 212/.test(await text('#dvBody')), `${w}: no separador IBKR o erro da Trading 212 não aparece`);
  await open('investimentos', { ibkr: { ...IB_OK, from: null, to: null, error: 'O token Flex expirou.' }, dvErrors: ['O token Flex expirou.'] });
  ok((await text('#dvBody')).split('O token Flex expirou').length === 2, `${w}: o erro da IBKR aparece uma só vez`);
  ok(await page.locator('#dvBody .banner.err').getByRole('button', { name: 'Ligações' }).count() === 1, `${w}: o erro da IBKR no calendário também leva às Ligações`);
  await open('investimentos', { t212Error: 'Trading 212 equity/portfolio: HTTP 401' });
  ok((await text('#banners')).split('Trading 212').length === 2, `${w}: não repete o nome se a mensagem já o traz`);

  // Dicas do assistente: regras locais, iguais às contas das páginas
  const tips = async () => (await page.locator('#inboxList').innerText()).replace(/\s+/g, ' ');
  const goTo = async (v) => { await page.evaluate((h) => { location.hash = h; }, v); await page.waitForTimeout(150); };
  const euros = (s) => (s.match(/[\d.\s]*\d,\d{2}(?=\s?€)/) || [''])[0].replace(/\s/g, '');
  const OWN = { ai: true, goals: [], assets: [], birthDate: '1990-05-05' };
  for (const [name, scenario] of [
    ['só Trading 212', { ibkr: null }], ['só IBKR', { t212: false }], ['duas corretoras', {}], ['IBKR parcial', { ibkr: { ...IB_OK, partial: true, from: `${YEAR}-02-07` } }],
    ['valores à mão', { ibkr: { ...IB_OK, missing: ['trades', 'cash'], from: null, to: null }, manual: { gains: 50 } }],
    ['a favor', { assets: [{ id: 'ppr1', type: 'ppr', name: 'PPR (teste)', value: 2000, contribYear: 2000 }] }],
    ['tudo por saber', { t212: false, ibkr: { ...IB_OK, missing: ['trades', 'cash'], from: null, to: null } }],
  ]) {
    w = at(`dica do IRS, ${name}`);
    await open('assistente', { ...OWN, ...scenario });
    const tip = await page.locator('#inboxList .ibx', { hasText: /IRS de \d{4}|IRS dos investimentos/ }).filter({ has: page.locator('a[href="#impostos"]') }).innerText();
    await goTo('impostos');
    const head = await text('.tax-total'), sumTxt = await text('.tax-sum');
    ok(/por saber/.test(head) ? /por saber/.test(tip) : euros(head) !== '' && euros(tip) === euros(head), `${w}: o valor é o de Impostos (${head} / ${tip.split('\n')[0]})`);
    ok(/a teu favor/.test(sumTxt) === /a teu favor/.test(tip) && /a pagar/.test(sumTxt) === /Põe de parte/.test(tip), `${w}: diz o mesmo sentido, a pagar ou a favor`);
    ok(/conta incompleta/.test(sumTxt) === /conta incompleta/.test(tip), `${w}: só diz "conta incompleta" quando Impostos o diz`);
  }
  w = at('dica do IRS, espera e erro');
  await open('assistente', { ...OWN, taxWait: new Promise((res) => setTimeout(res, 2500)) });
  ok(!/Impostos/.test(await tips()), `${w}: enquanto o histórico carrega não mostra valor`);
  await page.locator('#inboxList a[href="#impostos"]').waitFor({ timeout: 5000 });
  ok(/Põe de parte/.test(await tips()), `${w}: aparece quando a conta chega`);
  const calls = taxCalls.length;
  await open('assistente', { ...OWN, taxFails: true });
  for (const v of ['visao', 'impostos', 'assistente']) await goTo(v);
  ok(taxCalls.length - calls === 1 && /conta incompleta/.test(await tips()), `${w}: depois de um erro não volta a pedir sozinho (${taxCalls.length - calls} pedidos)`);

  w = at('dicas, só IBKR');
  await open('assistente', { ...OWN, t212: false });
  t = await tips();
  ok(/EEE pesa 57,1%/.test(t) && /Energia é 57%/.test(t), `${w}: fala da carteira da IBKR`);
  ok(!/dinheiro livre/i.test(t), `${w}: sem a dica dos juros, que é da Trading 212`);
  await end('assistente-so-ibkr');

  w = at('dicas, duas corretoras');
  const everyMonth = { status: 'paga', freq: 'mensal', months: 'jan · fev · mar · abr · mai · jun · jul · ago · set · out · nov · dez' };
  const ccc = (list, over) => list.map((p) => p.short === 'CCC' ? { ...p, ...over, sector: 'Financeiro', dividend: everyMonth } : p);
  await open('assistente', { ...OWN, brokerData: { ...FAKE_BROKER, positions: ccc(FAKE_POSITIONS, {}) }, ibkrData: { ...FAKE_IBKR, positions: ccc(FAKE_IBKR_POSITIONS, { value: 800 }) } });
  t = await tips();
  ok(/CCC pesa 34,2%/.test(t), `${w}: a concentração junta o mesmo ISIN das duas (1325 de 3875)`);
  ok(t.split('CCC costuma pagar').length === 2, `${w}: o mesmo dividendo só aparece uma vez`);
  ok(/O dinheiro livre na Trading 212 rende ~13/.test(t), `${w}: os juros dizem que são da Trading 212`);
  await end('assistente-duas');
  await open('assistente', { ...OWN, t212Error: 'A chave foi recusada.' });
  ok(/EEE pesa 57,1%/.test(await tips()), `${w}: uma corretora com erro não esconde a outra`);

  w = at('dicas, sem dados');
  await open('assistente', { ...OWN, t212: false, ibkr: null });
  ok((await text('#inboxCount')) === '0 alertas' && /Sem alertas/.test(await tips()), `${w}: "0 alertas" e o estado vazio`);
  ok(await page.locator('.ai-sug').count() >= 3, `${w}: há sempre sugestões de perguntas`);
  await end('assistente-vazio');
  await goTo('visao');
  ok(await page.locator('#miniAlert').isVisible().catch(() => false) || (await page.locator('#miniAlert').textContent()) === '', `${w}: a Visão geral não parte sem dicas`);
  await open('assistente', { ...OWN, birthDate: null, t212: false, ibkr: null });
  ok((await text('#inboxCount')) === '1 alerta', `${w}: "1 alerta" no singular`);
  await open('assistente', { ...OWN, ibkr: null, brokerData: { ...FAKE_BROKER, positions: [], total: 0, totalEUR: 0, free: 0, freeEUR: 0, invested: 0 } });
  t = await tips();
  ok(!/NaN|Infinity|undefined|pesa|rende/.test(t), `${w}: carteira a zero sem dicas estragadas`);

  w = at('concentração');
  const cccP = FAKE_POSITIONS.find((p) => p.short === 'CCC'), only = (...ps) => ({ ...OWN, ibkr: null, brokerData: { ...FAKE_BROKER, positions: ps } });
  const noteWarn = () => page.locator('.lg-note-t.warn').count();
  await open('assistente', only(cccP));
  t = await tips();
  ok(!/Mais de metade num só setor|CCC pesa/.test(t), `${w}: 100% num ETF diversificado não é um risco`);
  await goTo('investimentos');
  ok(await noteWarn() === 0 && /100% da carteira em ETFs diversificados/.test(await text('.lg-note')) && !/Concentração/.test(await text('.lg-note')), `${w}: em Investimentos, a nota é neutra e sem âmbar`);
  await end('concentracao-etf');
  // 525 no ETF, 1160 em Tecnologia: 68,8% da carteira toda
  await open('assistente', only(FAKE_POSITIONS[0], cccP));
  ok(/Tecnologia é 69% da tua carteira/.test(await tips()), `${w}: um setor a sério acima de metade continua a avisar`);
  await goTo('investimentos');
  ok(await noteWarn() === 1 && /Tecnologia pesa 68,8%/.test(await text('.lg-note')), `${w}: e Investimentos também, a âmbar`);
  await open('assistente', only({ ...cccP, value: 3000 }, FAKE_POSITIONS[0], { ...FAKE_POSITIONS[1], value: 5000, sector: null }));
  t = await tips();
  ok(/BBB pesa 54,6%/.test(t) && !/Sem setor|Mais de metade/.test(t), `${w}: sem setor conhecido não é um setor`);
  await goTo('investimentos');
  ok(await noteWarn() === 0 && /sem setor conhecido\. O maior setor é Tecnologia/.test(await text('.lg-note')), `${w}: a nota diz que o setor não é conhecido`);
  await open('assistente', only({ ...cccP, value: 3000 }, FAKE_POSITIONS[0]));
  ok(/AAA pesa 27,9%/.test(await tips()), `${w}: salta o ETF diversificado e fala da maior posição a seguir`);

  w = at('dicas, nada pessoal');
  await open('assistente', { ...OWN, goals: [{ id: 'g1', kind: 'outro', name: 'Viagem <img id="xg" src="x">', target: 1000, primary: true, alloc: {} }], assets: [{ id: 'ppr1', type: 'ppr', name: 'PPR (teste)', value: 500, contribYear: 500 }] });
  const all = await page.locator('#v-assistente').innerHTML();
  ok(!/2027.{0,20}\?|entrada da casa|comprar casa/.test(all), `${w}: sem frases sobre a vida de alguém`);
  ok(/objetivo “Viagem/.test(await text('.ai-sugs')) && await page.locator('#xg').count() === 0, `${w}: usa o objetivo da pessoa, sem interpretar HTML`);
  ok(/objetivo “Viagem/.test(await page.locator('#inboxList [data-ask*="PPR"]').getAttribute('data-ask')), `${w}: a pergunta do PPR fala do objetivo principal`);
  await end('assistente-objetivo');
  await goTo('visao');
  await end('visao-dica');

  // ---------- Binance e Kraken: em Investimentos são corretoras como as outras ----------
  const ONLY = { t212: false, ibkr: null, goals: [] };
  const XSS = '<img id="xc" src="x">';
  const LEDGER = [{ id: 'c1', type: 'cripto', name: 'Ledger (teste)', value: 900, updatedAt: new Date().toISOString() }];
  const row = (key) => page.locator(`button.lg-row[data-open="${key}"]`);
  const rowText = async (key) => (await row(key).innerText()).replace(/\s+/g, ' ');
  const tab = (id) => page.locator(`.ib-tab[data-broker="${id}"]`);
  const rows = () => page.locator('button.lg-row').count();
  const noNothing = (s) => !/Ainda não ligaste|Sem corretora|Liga uma corretora ou|Liga a tua conta|Sem ligação/.test(s);
  const noCard = async (where) => ok(await page.locator('#cryptoBody, [class^="cr-"], .cr').count() === 0 && !(await page.locator('#v-investimentos h2').allInnerTexts()).some((x) => /^Cripto/.test(x))
    && !/não mostra lucro nem prejuízo/.test(await text('#v-investimentos')), `${where}: não há secção, título nem cartão à parte para a cripto`);

  // T212 3181,70 + IBKR 1238 + Binance 1169,43 + Kraken 550 = 6139; linhas: 5 das corretoras e 4 moedas
  w = at('quatro corretoras');
  await open('investimentos', { ex: [BINANCE, KRAKEN] });
  const tabsTxt = (await page.locator('.ib-tab').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  ok(tabsTxt.map((x) => x.match(/^(Todas|Trading 212|IBKR|Binance|Kraken)/)?.[1]).join() === 'Todas,Trading 212,IBKR,Binance,Kraken', `${w}: cinco separadores, por ordem`);
  ok(/3 ?182 €/.test(tabsTxt[1]) && /1 ?238 €/.test(tabsTxt[2]) && /1 ?169 €.*há \d+ min/.test(tabsTxt[3]) && /550 €.*há \d+ min/.test(tabsTxt[4]), `${w}: cada separador com o valor e a frescura`);
  ok(await text('#brokerMeta') === `4 corretoras · ${ALL_ROWS + 4} posições` && await rows() === ALL_ROWS + 4, `${w}: "Todas" tem as posições de todas`);
  t = await text('#invTotals');
  ok(/Valor total 6 ?139 €/.test(t) && /(Dinheiro livre|Livre) 1 ?175 €/.test(t), `${w}: o total e o dinheiro livre são a soma das quatro`);
  ok(/Lucro em aberto · sem cripto/.test(t) && /Investido · sem cripto/.test(t), `${w}: o cabeçalho diz que lucro e investido são sem a cripto`);
  ok(/4 ?964 €/.test(await text('.lg-cap')) && (size.isMobile || /das quatro corretoras/.test(await text('.lg-cap'))) && !/investidos/.test(await text('.lg-cap')), `${w}: a faixa soma todas e diz quantas são`);
  t = await text('.lg-rail');
  ok(/Binance Atualizado há \d+ min 1 ?169 € 40 € livres/.test(t) && /Kraken Atualizado há \d+ min 550 € 90 € livres/.test(t) && /Dinheiro livre nas quatro 1 ?175 €/.test(t), `${w}: o bloco "Corretoras" tem as quatro`);
  ok(/Dinheiro na Kraken: 100,00.*≈ 90 €/.test(t), `${w}: os dólares da Kraken aparecem com o valor em euros`);
  ok(/Cripto 1 ?589 € 32%/.test(t), `${w}: os setores incluem a cripto`);
  await page.getByRole('tab', { name: 'Tipo', exact: true }).click();
  ok(/Cripto 1 ?589 € 32%/.test(await text('.lg-rail .lg-groups')) && await page.locator('.lg-grp', { hasText: 'Cripto' }).locator('.lg-sq').evaluate((e) => getComputedStyle(e).backgroundColor) === 'rgb(251, 146, 60)', `${w}: os tipos também, com a cor fixa`);
  await page.getByRole('tab', { name: 'Setor', exact: true }).click();
  await noCard(w);
  t = await rowText('c:ADA');
  ok(await page.locator('button.lg-row[data-open^="c:ADA"]').count() === 1 && /Cardano Cripto · 1 ?500,00 un\. · 2 corretoras/.test(t) && /760 €/.test(t), `${w}: a mesma moeda em duas contas é uma linha`);
  ok((await row('c:ADA').locator('.c-pl').innerText()).trim() === '–' && !/[+−]|\b0 €|NaN|null/.test(t), `${w}: "–" no lucro, sem zeros inventados`);
  if (!size.isMobile) ok(/≈ 0,5067 €/.test(t) && /15,3%/.test(t) && / Cripto$/.test(t.trim()), `${w}: preço médio, peso e setor`);
  if (!size.isMobile) ok(/0,0123 un\. · BIN/.test(await rowText('c:BTC')) && /0,0000081 €/.test(await rowText('c:SHIB')), `${w}: quantidades e preços pequenos não aparecem como zero`);
  await row('c:ADA').click();
  t = await text('.lg-detail');
  ok(await page.locator('.lg-sp').count() === 2 && /Onde está BIN 1 ?000 un\..*500 €.*KRK 500 un\..*260 €/.test(t) && /250 em Earn/.test(t) && /tudo em Earn/.test(t), `${w}: "Onde está" com cada conta e o que está em Earn`);
  ok(/Custo médio por saber/.test(t) && /Dividendos Não paga/.test(t) && /não entram na estimativa de impostos/.test(t) && !/28%|anexo J|lote/.test(t), `${w}: custo por saber, não paga dividendos e sem a frase dos 28%`);
  await end('corretoras-quatro');
  ok(await page.evaluate(() => [...document.querySelectorAll('.ib-tab')].every((b) => b.getBoundingClientRect().height >= 44 && b.scrollWidth <= b.clientWidth + 1)), `${w}: nenhum separador cortado, todos com 44 px`);
  // A barra de contas: sempre uma linha, e cada conta à vista ou na lista "Mais N"
  const bar = () => page.evaluate(() => {
    const R = (e) => e.getBoundingClientRect(), box = document.querySelector('.ib-box'), strip = box.querySelector('.ib-tabs'), more = box.querySelector('.ib-more'), b = R(box);
    const tabs = [...strip.children], seen = tabs.filter((t) => !t.hidden), on = strip.querySelector('.on'), pills = [...seen, ...(more.hidden ? [] : [more])];
    const listed = [...box.querySelectorAll('.ib-mi')].map((x) => x.dataset.pick), slide = box.classList.contains('slide');
    return { slide, more: !more.hidden, n: seen.length, rows: new Set(pills.map((t) => Math.round(R(t).top))).size, box: b.right - R(document.getElementById('ibWidth')).right, all: !seen.length || seen[0].dataset.broker === 'all',
      lost: tabs.filter((t) => t.hidden !== listed.includes(t.dataset.broker) && !more.hidden).length + (more.hidden ? tabs.length - seen.length : 0),
      cut: pills.filter((t) => t.scrollWidth > t.clientWidth + 1 || (!slide && (R(t).left < b.left || R(t).right > b.right + .5))).length,
      on: R(on).left >= R(strip).left - 1 && R(on).right <= R(strip).right + 1 && !on.hidden,
      fade: [strip.classList.contains('more-l'), strip.classList.contains('more-r')], x: strip.scrollLeft, max: strip.scrollWidth - strip.clientWidth, low: pills.filter((t) => R(t).height < 44).length };
  });
  const RICH = { ...FAKE_BROKER, total: 1234567, totalEUR: 1234567 };
  for (const [n, data] of [[3, {}], [4, { ex: [KRAKEN] }], [5, { ex: [BINANCE, KRAKEN] }], [5, { ex: [BINANCE, KRAKEN], brokerData: RICH }]]) {
    await open('investimentos', data);
    const bad = [], mores = [];
    for (const sel of await page.$$eval('.ib-tab', (ts) => ts.map((x) => x.dataset.broker))) {
      for (const px of size.isMobile ? [360, 375] : [720, 768, 820, 900, 1000, 1100, 1101, 1240, 1440, 560]) {
        await page.setViewportSize({ width: px, height: size.height });
        await page.evaluate((s) => setInvSel(s), sel);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const b = await bar();
        if (b.more) mores.push(px);
        if (b.rows !== 1 || b.box > 1 || !b.all || b.lost || b.cut || !b.on || b.low || (!size.isMobile && b.slide) || (size.isMobile && !b.slide)) bad.push(`${sel} a ${px}: ${JSON.stringify(b)}`);
      }
    }
    ok(!bad.length, `${w}: barra com ${n} separadores${data.brokerData ? ' e valores grandes' : ''}, uma linha, nada cortado, tudo alcançável (${bad.slice(0, 2).join(' | ') || `"Mais" a ${[...new Set(mores)].join(', ') || 'nenhuma largura'}`})`);
    if (n === 5 && !size.isMobile) ok(mores.length > 0, `${w}: com pouco espaço aparece o botão "Mais"`);
  }
  await page.setViewportSize({ width: size.width, height: size.height });
  if (size.isMobile) {
    // Há mais à direita: a conta seguinte vê-se cortada a meio do texto, com pelo menos 28 px do nome
    const peeks = [];
    for (const data of [{}, { ex: [KRAKEN] }, { ex: [BINANCE, KRAKEN] }, { ex: [BINANCE, KRAKEN], brokerData: RICH }]) {
      await open('investimentos', data);
      for (const px of [320, 360, 375, 390, 412, 600, 700]) {
        await page.setViewportSize({ width: px, height: size.height });
        for (const sel of await page.$$eval('.ib-tab', (ts) => ts.map((x) => x.dataset.broker))) {
          await page.evaluate((s) => setInvSel(s), sel);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const b = await bar(), p = await page.evaluate(() => {
            const strip = document.querySelector('.ib-tabs'), x = strip.scrollLeft, end = strip.getBoundingClientRect().right;
            const box = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
            strip.scrollLeft = 0;
            const t = [...strip.children].find((e) => e.getBoundingClientRect().right > end + 1);
            const n = t && box(t.querySelector('.ib-n')), s = t && box(t.querySelector('.ib-s'));
            strip.scrollLeft = x;
            return t ? { seen: Math.min(end, n.right) - n.left, hidden: Math.max(n.right, s.right) - end } : null;
          });
          if (b.rows !== 1 || !b.on || b.low || b.box > 1 || (b.max > 1) !== Boolean(p) || (p && (p.seen < 28 || p.hidden < 8))) peeks.push(`${b.n} a ${px}, ${sel}: ${JSON.stringify({ ...p, ...b })}`);
          if (screenshots && px === 600 && b.n === 5 && sel === 'all' && !data.brokerData) await page.screenshot({ path: path.join(OUT, 'telemovel-barra-600.png') });
        }
      }
    }
    ok(!peeks.length, `${w}: ao deslizar, a conta seguinte vê-se a meio, de 320 a 700 px (${peeks.slice(0, 3).join(' | ') || 'sempre'})`);
    await page.setViewportSize({ width: size.width, height: size.height });
    await open('investimentos', { ex: [BINANCE, KRAKEN] });
    let b = await bar();
    ok(b.max > 50 && !b.fade[0] && b.fade[1] && await page.locator('.ib-tabs').evaluate((e) => getComputedStyle(e).maskImage.includes('24px')), `${w}: no telemóvel a barra desliza e esbate do lado onde há mais`);
    if (screenshots) await page.screenshot({ path: path.join(OUT, 'telemovel-barra-inicio.png') });
    await page.locator('.ib-tabs').evaluate((e) => { e.scrollLeft = 90; }); await page.waitForTimeout(80);
    await page.evaluate(() => renderBroker()); b = await bar();
    ok(Math.abs(b.x - 90) < 2 && b.fade[0] && b.fade[1], `${w}: uma leitura nova não mexe na posição (${b.x})`);
    await page.locator('.ib-tabs').evaluate((e) => { e.scrollLeft = 9999; }); await page.waitForTimeout(80);
    b = await bar(); ok(b.fade[0] && !b.fade[1], `${w}: no fim não há esbatido`);
    await tab('binance').tap(); b = await bar();
    ok(b.on && await tab('binance').getAttribute('aria-selected') === 'true', `${w}: o escolhido fica inteiro`);
    if (screenshots) await page.screenshot({ path: path.join(OUT, 'telemovel-barra-escolhida.png') });
  } else {
    const NARROW = { width: 560, height: size.height }, more = page.locator('.ib-more'), menu = page.locator('.ib-menu');
    await page.setViewportSize(NARROW);
    await open('investimentos', { ex: [BINANCE, KRAKEN] });
    ok(/^Mais 2 1 ?719 €/.test(await text('.ib-more')) && await page.locator('[role="tablist"] .ib-more').count() === 0 && await more.getAttribute('aria-expanded') === 'false', `${w}: "Mais 2" com a soma, fora da lista de separadores`);
    await more.click();
    ok(await more.getAttribute('aria-expanded') === 'true' && /^Binance Atualizado há \d+ min 1 ?169 € Kraken Atualizado há \d+ min 550 €$/.test(await text('.ib-menu')), `${w}: a lista tem nome, frescura e valor`);
    ok(await page.evaluate(() => { const m = document.querySelector('.ib-menu').getBoundingClientRect(), b = document.querySelector('.ib-box').getBoundingClientRect();
      return Math.abs(m.right - b.right) < 2 && m.top > b.bottom && [...document.querySelectorAll('.ib-mi')].every((i) => { const r = i.getBoundingClientRect(); return r.height >= 44 && i.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 4)); }); }), `${w}: a lista fica por baixo do botão, alinhada à direita e por cima do resto`);
    if (screenshots) await page.screenshot({ path: path.join(OUT, 'desktop-barra-lista.png') });
    await page.evaluate(() => renderBroker());
    ok(await menu.isVisible() && await page.evaluate(() => document.activeElement.dataset.pick) === 'binance', `${w}: uma leitura nova não fecha a lista`);
    await page.keyboard.press('Escape');
    ok(!await menu.isVisible() && await page.evaluate(() => document.activeElement.className) === 'ib-more', `${w}: Esc fecha e o foco volta ao botão`);
    await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown');
    ok(await page.evaluate(() => document.activeElement.dataset.pick) === 'kraken', `${w}: as setas andam na lista`);
    await page.keyboard.press('Enter');
    const b = await bar();
    ok(b.on && b.more && await tab('kraken').isVisible() && !await tab('ibkr').isVisible() && await page.evaluate(() => document.activeElement.dataset.broker) === 'kraken' && /^Kraken/.test(await text('#brokerMeta')), `${w}: a conta escolhida entra na barra, no lugar da última, com o foco`);
    if (screenshots) await page.screenshot({ path: path.join(OUT, 'desktop-barra-escolhida.png') });
    await page.keyboard.press('ArrowLeft');
    ok(await page.evaluate(() => document.activeElement.dataset.broker) === 't212', `${w}: as setas andam nos separadores`);
    await more.click(); await page.locator('#brokerMeta').click();
    ok(!await menu.isVisible(), `${w}: clicar fora fecha a lista`);
    await page.evaluate(() => document.getElementById('btnPrivacy').click()); await more.click();
    ok(await page.locator('.ib-more .m, .ib-mi .m').evaluateAll((es) => es.length === 3 && es.every((e) => getComputedStyle(e).filter !== 'none')), `${w}: o modo privado esconde os valores do botão e da lista`);
    await page.evaluate(() => document.getElementById('btnPrivacy').click());
    await page.setViewportSize({ width: 1440, height: size.height }); await page.waitForTimeout(80);
    ok(!(await bar()).more, `${w}: ao alargar a janela, voltam todas à barra`);
    await page.setViewportSize({ width: 500, height: size.height });
    await open('investimentos', { ex: [{ ...BINANCE, stale: true, error: 'x' }, { id: 'kraken', name: 'Kraken', error: 'sem rede' }] });
    ok(/^Mais 2 1 ?169 €/.test(await text('.ib-more')) && await more.locator('.ib-n.err').count() === 1 && /sem dados: Kraken; valores antigos: Binance/.test(await more.textContent()), `${w}: uma conta escondida que falhou vê-se no botão e não soma`);
    await more.click();
    ok(/Kraken Sem dados –$/.test(await text('.ib-menu')), `${w}: na lista, a que falhou diz "Sem dados", sem 0 €`);
    if (screenshots) await page.screenshot({ path: path.join(OUT, 'desktop-barra-falhou.png') });
    await page.setViewportSize({ width: size.width, height: size.height });
  }
  await open('investimentos', { ex: [BINANCE, KRAKEN] });
  // O último separador, com o teclado: fica à vista e com o foco
  await tab('kraken').focus(); await page.keyboard.press('Enter');
  ok(await page.evaluate(() => { const b = document.querySelector('.ib-tabs').getBoundingClientRect(), o = document.querySelector('.ib-tab.on').getBoundingClientRect(); return document.activeElement.dataset.broker === 'kraken' && o.left >= b.left - 1 && o.right <= b.right + 1; }), `${w}: o separador escolhido fica à vista e com o foco`);
  await tab('binance').click();
  t = await text('#invTotals');
  ok(/Valor da conta 1 ?169 €/.test(t) && /Lucro em aberto por saber/.test(t) && /Investido por saber/.test(t) && !/sem cripto|%/.test(t), `${w}: no separador Binance, lucro e investido por saber`);
  ok(await text('#brokerMeta') === 'Binance · 3 posições' && await rows() === 3 && /mais 500,00 na KRK/.test(await rowText('c:ADA')), `${w}: só as moedas da Binance, e diz o que está na Kraken`);
  ok(/Maior moeda. Bitcoin vale 54,7% desta conta/.test(await text('.lg-note')) && await noteWarn() === 0, `${w}: numa exchange não avisa que é tudo cripto`);
  ok(await page.locator('#dvBody').innerHTML() === '' && await page.locator('#rtBody').innerHTML() === '', `${w}: numa exchange não há dividendos nem rentabilidade`);
  await end('corretoras-binance');
  await goTo('visao');
  ok(await page.locator('#accounts .bk.sm').count() === 4, `${w}: o cartão da Visão geral tem as quatro contas`);
  await page.locator('.dvs-link').click(); await page.waitForTimeout(200);
  ok(await page.locator('#dividendos').isVisible() && await tab('all').getAttribute('aria-selected') === 'true', `${w}: "Ver calendário" volta a "Todas" se o separador era o de uma exchange`);

  w = at('três corretoras');
  await open('investimentos', { ex: [KRAKEN] });
  ok(/^3 corretoras/.test(await text('#brokerMeta')) && /Dinheiro livre nas três/.test(await text('.lg-rail')), `${w}: os textos dizem três`);

  w = at('mesmo símbolo');
  const SOLAR = { ticker: 'SOL_EQ', short: 'SOL', name: 'Solaria Energia', type: 'STOCK', sector: 'Energia', quantity: 3, averagePrice: 10, currentPrice: 12, priceCcy: 'EUR', value: 36, ppl: 6, pplPct: 20, dividend: { status: 'nao' } };
  await open('investimentos', { ex: [KRAKEN], brokerData: { ...FAKE_BROKER, positions: [...FAKE_POSITIONS, SOLAR] } });
  ok(await row('p:SOL').count() === 1 && await row('c:SOL').count() === 1 && /Solaria.*36 €/.test(await rowText('p:SOL')) && /Solana.*200 €/.test(await rowText('c:SOL')), `${w}: a moeda SOL e a ação SOL são duas linhas`);

  w = at('com e sem exchanges');
  const strip = async (sel) => (await text(sel)).replace(/\d\d:\d\d/g, '').replace(/há \d+ min|agora/g, '').replace(/As vendas de cripto na .*? não entram nesta estimativa\. /, '');
  const figures = async (extra) => {
    const out = {};
    await open('investimentos', { ...extra }); await page.locator('.rt-main').waitFor();
    out.lucro = (await strip('#invTotals')).replaceAll(' · sem cripto', '').match(/Lucro em aberto.*Investido [\d\s.]+€/)?.[0] || '';
    out.dividendos = await strip('#dvBody'); out.rentabilidade = await strip('#rtBody');
    for (const id of ['t212', 'ibkr']) { await tab(id).click(); out[`separador ${id}`] = await strip('#invTotals') + await strip('.lg-body') + await strip('#dvBody') + await strip('#rtBody'); }
    await goTo('impostos'); out.impostos = await strip('#taxBody');
    await goTo('visao'); out['próximos dividendos'] = await strip('#nextDiv');
    return out;
  };
  const bare = await figures({}), withEx = await figures({ ex: [BINANCE, KRAKEN] });
  for (const k of Object.keys(bare)) ok(bare[k].length > 20 && bare[k] === withEx[k], `${w}: ${k} iguais`);

  w = at('só Binance');
  await open('investimentos', { ...ONLY, ex: [BINANCE] });
  t = await text('#v-investimentos');
  ok(noNothing(t) && noNothing(await text('#banners')) && await page.locator('.ib-tab').count() === 0 && await rows() === 3, `${w}: a página completa, sem separadores e sem pedir uma ligação`);
  ok(/Binance · 3 posições/.test(t) && /Valor da conta 1 ?169 €/.test(t) && /Lucro em aberto por saber/.test(t) && /Dinheiro na Binance.*40,00 €/.test(t) && /Cripto pesa 100% da carteira/.test(t), `${w}: totais, dinheiro e setores`);
  ok(await page.locator('.lg-bar span').count() === 3 && await page.locator('#dvBody').innerHTML() === '' && await page.locator('#rtBody').innerHTML() === '', `${w}: faixa de pesos, sem dividendos nem rentabilidade`);
  await noCard(w);
  await row('c:BTC').click();
  ok(/BIN 0,01234567 un\./.test(await text('.lg-detail')), `${w}: o detalhe tem a quantidade completa`);
  await end('cripto-binance');
  await goTo('visao');
  t = await text('#v-visao');
  ok(noNothing(t) && /^Binance Atualizado há \d+ min Valor da conta 1 ?169 € Em cripto 1 ?129 € Dinheiro livre 40 €$/.test(await text('#accounts')), `${w}: na Visão geral, o cartão tem o nome e os valores da Binance, sem lucro`);
  ok(/Dinheiro livre/.test(await text('#distBars')) && /Cripto/.test(await text('#distBars')), `${w}: a Distribuição tem a cripto e o dinheiro`);
  ok(/Os dividendos vêm de ações e ETFs/.test(await text('#nextDiv')), `${w}: o cartão de dividendos explica porque está vazio`);
  if (size.name === 'desktop') ok(/^Binance: atualizado há \d+ min$/.test(await text('#headSync')), `${w}: diz quando a Binance foi lida`);
  await end('cripto-visao');
  await goTo('impostos');
  ok(/As vendas de cripto na Binance não entram nesta estimativa/.test(await text('.tax-cr')), `${w}: Impostos diz que a cripto fica de fora`);
  await end('cripto-impostos');
  await open('assistente', { ...ONLY, ex: [BINANCE], ai: true });
  t = await text('.ai-sugs');
  ok(/Que peso tem a cripto/.test(t) && /Como está o meu património/.test(t) && !/carteira/.test(t), `${w}: as sugestões falam do que a pessoa tem`);

  w = at('só Kraken');
  await open('investimentos', { ...ONLY, ex: [KRAKEN] });
  ok(/Dinheiro na Kraken Dólares 100,00.*≈ 90 €/.test(await text('.lg-rail')), `${w}: dinheiro em dólares com o valor em euros`);
  await end('cripto-kraken');

  w = at('só Binance e Kraken');
  await open('investimentos', { ...ONLY, ex: [BINANCE, KRAKEN] });
  ok(await text('#brokerMeta') === '2 corretoras · 4 posições' && await page.locator('.ib-tab').count() === 3 && /Lucro em aberto por saber/.test(await text('#invTotals')), `${w}: os mesmos separadores, com o lucro por saber`);
  await end('cripto-duas');

  // Dicas: a concentração é a da página Investimentos; dividendos e impostos continuam só com as corretoras
  w = at('dicas com cripto');
  const BIG = fakeEx('binance', [coin('BTC', 0.2, 50000)]);
  await open('assistente', { ...OWN, ex: [BIG] });
  t = await tips();
  ok(/Cripto é 75% da tua carteira/.test(t) && /BTC pesa 74,8%/.test(t), `${w}: a concentração conta com a cripto`);
  await goTo('investimentos');
  ok(/Cripto pesa 74,8%/.test(await text('.lg-note')) && /BTC 74,8%/.test(await text('.lg-cap')), `${w}: é o mesmo peso que a página mostra`);

  w = at('exchange com erro');
  await open('investimentos', { ...ONLY, ex: [{ id: 'binance', name: 'Binance', error: `Pedido recusado ${XSS}` }] });
  t = await text('#banners');
  ok(/Não foi possível ler a Binance/.test(t) && /Pedido recusado/.test(t) && /não inclui a cripto da Binance/.test(t) && await page.locator('#xc').count() === 0, `${w}: o aviso diz a causa e o efeito, sem interpretar HTML`);
  ok(/Sem dados da Binance/.test(await text('#brokerBody')) && !/\d ?€/.test(await text('#v-investimentos')), `${w}: a página não mostra um zero`);
  await end('cripto-erro');
  await goTo('visao');
  ok(/Não foi possível ler a Binance/.test(await text('#accounts')) && await page.getByRole('button', { name: 'Rever ligação' }).count() === 2 && !/€/.test(await text('#accounts')), `${w}: a Visão geral também diz`);
  await open('investimentos', { ex: [{ id: 'binance', name: 'Binance', error: 'sem rede' }, KRAKEN] });
  ok(await tab('binance').locator('.ib-n.err').count() === 1 && /sem dados/.test(await text('.ib-tab[data-broker="binance"]')) && !/€/.test(await text('.ib-tab[data-broker="binance"]')), `${w}: bolinha vermelha e "sem dados", sem valor`);
  ok(/^3 corretoras/.test(await text('#brokerMeta')) && /Sem dados/.test(await text('[data-account="binance"]')) && await row('c:SOL').count() === 1, `${w}: uma falha não esconde as outras contas`);
  ok((await text('#v-investimentos')).split('sem rede').length === 1, `${w}: o erro só aparece no aviso do topo`);
  await end('cripto-erro-uma');
  await tab('binance').click();
  ok(/Sem dados da Binance/.test(await text('#brokerBody')) && !/A ler/.test(await text('#brokerBody')), `${w}: o separador dela diz que não há dados`);

  w = at('exchange com valores guardados');
  await open('investimentos', { ex: [{ ...BINANCE, stale: true, error: 'A Binance não respondeu.', at: new Date(Date.now() - 5 * 36e5).toISOString() }] });
  t = await text('#crNote');
  ok(/Valores da Binance guardados há 5 h/.test(t) && /não respondeu/.test(t) && await tab('binance').locator('.ib-n.warn').count() === 1 && /há 5 h/.test(await text('.ib-tab[data-broker="binance"]')) && await row('c:BTC').count() === 1, `${w}: mostra os valores, a idade, o motivo e a bolinha âmbar`);
  ok(!/Binance/.test(await text('#banners')), `${w}: sem aviso vermelho no topo`);
  await page.getByRole('button', { name: 'Ler outra vez' }).focus(); await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  ok(await page.getByRole('button', { name: 'Ler outra vez' }).isEnabled(), `${w}: "Ler outra vez" volta a ficar ativo (teclado)`);
  await end('cripto-guardados');
  await tab('t212').click();
  ok(await page.locator('#crNote').count() === 0, `${w}: no separador da Trading 212 o aviso não aparece`);

  w = at('exchange por ler');
  await open('investimentos', { ...ONLY, exKeys: ['kraken'], ex: [] });
  ok(/A ler a Kraken…/.test(await text('#brokerBody')), `${w}: antes da primeira leitura diz que está a ler`);
  await open('investimentos', { exKeys: ['kraken'], ex: [] });
  ok(/a ler…/.test(await text('.ib-tab[data-broker="kraken"]')) && await rows() === ALL_ROWS, `${w}: com outras corretoras, só o separador dela espera`);

  w = at('exchange, sem preço e em falta');
  await open('investimentos', { ex: [{ ...BINANCE, unpriced: [{ asset: 'ZZZ', qty: 12.5 }, { asset: XSS, qty: 1 }], missing: ['funding', 'earn'] }] });
  t = await text('#crNote');
  ok(/Sem preço, fora do total: 12,5 ZZZ e 1/.test(t) && await page.locator('#xc').count() === 0, `${w}: lista as moedas sem preço, sem interpretar HTML`);
  ok(/Por ler na Binance: a carteira Funding e o Earn\..*pode faltar no total/.test(t) && await page.locator('#brokerBody .banner').count() === 1, `${w}: explica as partes por ler, num só aviso`);
  await end('cripto-sem-preco');

  w = at('exchange vazia');
  await open('investimentos', { ...ONLY, ex: [fakeEx('kraken', [])] });
  ok(/Sem moedas na Kraken/.test(await text('#brokerBody')), `${w}: diz que a conta está vazia`);
  await end('cripto-vazia');

  w = at('exchange, muitas moedas');
  await open('investimentos', { ex: [fakeEx('binance', [...Array.from({ length: 80 }, (_, i) => coin(`MOEDACOMPRIDA${i}`, 123456789.12345678 + i, 0.00001234)), coin('PO', 0.00001234, 100)], { unpriced: Array.from({ length: 20 }, (_, i) => ({ asset: `ZZ${i}`, qty: i + 1 })) })] });
  ok(await rows() === ALL_ROWS + 81 && /20 moedas sem preço/.test(await text('#crNote')), `${w}: todas na tabela, e as sem preço resumidas`);
  ok(/< 0,01 €/.test(await rowText('c:PO')), `${w}: um saldo minúsculo não aparece como 0 €`);
  await row('c:MOEDACOMPRIDA0').click();
  await end('cripto-muitas');

  w = at('cripto, modo privado');
  await open('investimentos', { ...ONLY, ex: [{ ...BINANCE, unpriced: [{ asset: 'ZZZ', qty: 12.5 }] }, KRAKEN], assets: LEDGER });
  await row('c:ADA').click();
  await page.evaluate(() => document.getElementById('btnPrivacy').click());
  const bareNumbers = await page.evaluate(() => {
    const c = document.getElementById('v-investimentos').cloneNode(true);
    c.querySelectorAll('.m, #brokerMeta').forEach((m) => m.remove());
    return c.textContent.replace(/há \d+ min|\d+ posições|· \d+ corretoras|[\d,]+%|5 maiores|1 € =/g, '').match(/\d[\d.,]*/g) || [];
  });
  ok(bareNumbers.length === 0 && await page.locator('#brokerBody .m').first().evaluate((e) => getComputedStyle(e).filter !== 'none'), `${w}: esconde valores e quantidades (à vista: ${bareNumbers.join(' ') || 'nada'})`);
  await end('cripto-privado');
  await page.evaluate(() => document.getElementById('btnPrivacy').click());

  w = at('cripto, registo à mão');
  t = await text('#crDup');
  ok(/mesma cripto duas vezes/.test(t) && /Ledger \(teste\)/.test(t), `${w}: avisa que pode contar duas vezes`);
  await end('cripto-duplicada');
  await page.getByRole('button', { name: 'Ver o registo' }).click();
  ok(await page.locator('#dlgAsset').evaluate((d) => d.open) && await page.locator('#fAsset [name="name"]').inputValue() === 'Ledger (teste)', `${w}: "Ver o registo" abre o registo certo`);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'É outra cripto' }).focus(); await page.keyboard.press('Enter');
  ok(await page.locator('#crDup').count() === 0 && await page.evaluate(() => document.activeElement?.tagName) === 'H1', `${w}: "É outra cripto" fecha o aviso e o foco segue para o título`);
  await open('investimentos', { assets: LEDGER });
  ok(await page.locator('#crDup').count() === 0, `${w}: sem conta de cripto ligada não há aviso`);

  w = at('nada ligado');
  await open('investimentos', ONLY);
  ok(/corretora nem conta de cripto/.test(await text('#brokerBody')) && /Liga uma corretora ou uma conta de cripto/.test(await text('#banners')), `${w}: os textos falam das duas hipóteses`);

  // ---------- Visão geral: todas as contas e todos os sítios onde há dinheiro ----------
  const HOME = [{ id: 'a1', type: 'ppr', name: 'PPR (teste)', value: 500, contribYear: 500 }, { id: 'a2', type: 'conta', name: 'Conta A', value: 800 }, { id: 'a3', type: 'conta', name: 'Conta B', value: 200.4 },
    { id: 'a4', type: 'emergencia', name: 'Fundo', value: 3000 }, { id: 'a5', type: 'outro', name: 'Vazio', value: 0 }, { id: 'a6', type: 'divida', name: 'Crédito', value: 150 }].map((a) => ({ ...a, updatedAt: new Date().toISOString() }));
  const acct = (id) => page.locator(`#accounts [data-acc="${id}"]`);
  const places = async () => (await page.locator('#places li').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  // As linhas somam os Ativos (nos valores mostrados, com a margem dos arredondamentos, e ao cêntimo nos dados)
  const addsUp = async (where) => {
    const r = await page.evaluate(() => {
      const n = (e) => Number(e.textContent.replace(/[^\d,-]/g, '').replace(',', '.'));
      const shown = [...document.querySelectorAll('#places .pl-v:not(.none)')].map(n), data = moneyPlaces().reduce((s, p) => s + (p.v ?? 0), 0);
      return { rows: shown.length, shown: shown.reduce((s, x) => s + x, 0), assets: n(document.getElementById('kAssets')), diff: Math.abs(data - sum.assetsTotal) };
    });
    ok(r.diff < 0.01 && Math.abs(r.shown - r.assets) <= r.rows / 2 + 0.5, `${where}: as linhas somam os Ativos (${r.shown} de ${r.assets})`);
  };
  // Sem scroll para o lado, nada cortado, colunas alinhadas em baixo e alvos de 44 px no telemóvel
  const fits = async (where) => {
    const widths = size.isMobile ? [360, 375] : [768, 1000, 1101, 1170, 1440];
    for (const px of widths) {
      await page.setViewportSize({ width: px, height: size.height });
      // O gráfico da Evolução acerta o tamanho uns instantes depois da janela
      await page.waitForFunction(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1, null, { timeout: 2000 }).catch(() => {});
      const r = await page.evaluate(() => {
        const cut = [...document.querySelectorAll('#accounts .bk-n, #accounts .bk-v, #accounts .bk-p, #accounts .bk-d b, #places .pl-n, #places .pl-v')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent);
        const card = document.querySelector('.b-acc').getBoundingClientRect(), out = [...document.querySelectorAll('#accounts *')].filter((e) => e.getBoundingClientRect().right > card.right - 10).length;
        const ends = [...document.querySelectorAll('.bento > .col')].map((c) => c.lastElementChild.getBoundingClientRect().bottom);
        return { over: document.documentElement.scrollWidth - document.documentElement.clientWidth, cut, out, spread: Math.max(...ends) - Math.min(...ends),
          small: [...document.querySelectorAll('#accounts a, #accounts button')].filter((e) => e.getBoundingClientRect().height < 44).length };
      });
      ok(r.over <= 1 && !r.cut.length && !r.out, `${where}: a ${px} px nada sai nem fica cortado (${r.over}px a mais; ${r.cut.join(', ') || 'nada cortado'}; ${r.out} fora do cartão)`);
      if (px > 1100) ok(r.spread < 1.5, `${where}: a ${px} px as três colunas acabam alinhadas (${r.spread.toFixed(1)}px)`);
      if (size.isMobile) ok(!r.small, `${where}: a ${px} px, ligações e botões com 44 px`);
    }
    await page.setViewportSize({ width: size.width, height: size.height });
  };
  const sync = () => page.locator('#headSync').evaluate((e) => e.textContent);
  const foot = () => page.locator('#footSync').evaluate((e) => e.textContent);

  w = at('visão, nenhuma conta');
  await open('visao', { ...ONLY, assets: [] });
  ok(/Liga uma conta/.test(await text('#accounts')) && await page.locator('#accounts button').count() === 1 && await page.locator('#places').innerHTML() === '' && await sync() === '' && await foot() === '', `${w}: convida a ligar, sem lista vazia`);
  await fits(w); await end('visao-0-contas');
  await open('visao', { ...ONLY, assets: HOME });
  ok((await places()).join('|').replace(/(\d) (\d)/g, '$1$2') === 'Fundo de emergência|Contas e depósitos|PPR'.split('|').map((n, i) => `${n} ${['3000', '1000', '500'][i]} €`).join('|'), `${w}: um tipo por linha, por valor, sem zeros nem dívidas (${(await places()).join('|')})`);
  await addsUp(w);

  w = at('visão, uma conta');
  await open('visao', { ibkr: null, assets: [HOME[0]] });
  ok(/^Trading 212 Atualizado (agora|há \d+ min) Valor da conta 3 ?182 € Lucro em aberto \+133 € · 5,2% Dinheiro livre 507 €$/.test(await text('#accounts')), `${w}: nome, frescura e três linhas`);
  ok(/^Trading 212: atualizado/.test(await sync()) && /^Trading 212: atualizado.*\.$/.test(await foot()), `${w}: o topo e o rodapé dizem quando foi lida`);
  ok((await places()).length === 2 && /^Trading 212 3 ?182 €$/.test((await places())[0]), `${w}: a lista tem a conta e o PPR`);
  await addsUp(w); await fits(w); await end('visao-1-conta');
  await page.locator('#accounts a').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(150);
  ok(await page.locator('#v-investimentos').isVisible() && /^Trading 212 · /.test(await text('#brokerMeta')), `${w}: abre Investimentos`);

  w = at('visão, duas contas');
  await open('visao', { assets: HOME });
  t = await text('#accounts');
  ok(/^Corretoras 4 ?420 € \+143 € · 4,4% 545|^Corretoras 4 ?420 € \+143 € · 4,4% 1 ?045 € livres/.test(t) && !/cripto/.test(t), `${w}: total, lucro e dinheiro livre das duas (${t.slice(0, 60)})`);
  ok(/Trading 212 3 ?182 €.*Lucro em aberto Dinheiro livre \+133 € · 5,2% 507 €/.test(await text('#accounts [data-acc="t212"]')) && /Interactive Brokers 1 ?238 € Extrato de ontem.*\+10 € · 1,4% 538 €/.test(await text('#accounts [data-acc="ibkr"]')), `${w}: blocos com detalhe`);
  await addsUp(w); await fits(w); await end('visao-2-contas');
  await acct('ibkr').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(150);
  ok(await tab('ibkr').getAttribute('aria-selected') === 'true' && await page.evaluate(() => location.hash === '#investimentos' && document.activeElement?.dataset.broker === 'ibkr'), `${w}: o bloco abre o separador dela, com o foco`);
  await page.goBack(); await page.waitForTimeout(150);
  ok(await page.locator('#v-visao').isVisible(), `${w}: "Voltar" regressa à Visão geral`);

  w = at('visão, Trading 212 e Binance');
  await open('visao', { ibkr: null, ex: [BINANCE], assets: [HOME[0]] });
  t = await text('#accounts [data-acc="binance"]');
  ok(/Em cripto Dinheiro livre 1 ?129 € 40 €/.test(t) && !/Lucro|por saber/.test(t) && /\+133 € · 5,2% sem cripto · 547 € livres/.test(await text('.bk-sub')), `${w}: a Binance sem lucro, e o total diz "sem cripto"`);
  ok((await places()).some((x) => /^Binance 1 ?169 €$/.test(x)), `${w}: a Binance está na lista do património`);
  await addsUp(w); await fits(w); await end('visao-2-contas-binance');

  w = at('visão, quatro contas');
  await open('visao', { ex: [BINANCE, KRAKEN], assets: HOME });
  ok(await page.locator('#accounts a.bk.sm').count() === 4 && !/[+−-]\d|Lucro/.test(await text('#accounts [data-acc="binance"]') + await text('#accounts [data-acc="kraken"]')), `${w}: quatro blocos compactos, sem lucro nas exchanges`);
  ok(/^Trading 212 3 ?182 €\|Fundo de emergência 3 ?000 €\|Interactive Brokers 1 ?238 €\|Binance 1 ?169 €\|Contas e depósitos 1 ?000 €\|Kraken 550 €\|PPR 500 €$/.test((await places()).join('|')), `${w}: sete linhas, por valor, e o fundo de emergência sem o dinheiro das corretoras`);
  ok(await sync() === '4 contas atualizadas' && await foot() === '4 contas atualizadas.', `${w}: topo e rodapé curtos`);
  const card = await text('.bk-tot'), plHome = (await text('.bk-sub')).match(/^\S+ € · [\d,]+%/)?.[0];
  await addsUp(w); await fits(w); await end('visao-4-contas');
  await acct('kraken').click(); await page.waitForTimeout(150);
  ok(await tab('kraken').getAttribute('aria-selected') === 'true' && /^Kraken/.test(await text('#brokerMeta')), `${w}: a Kraken abre no separador dela`);
  await tab('all').click();
  t = await text('#invTotals');
  ok(plHome && t.includes(plHome) && t.includes('Valor total ' + card), `${w}: o total e o lucro são os de Investimentos (${card}, ${plHome})`);
  await page.goto('about:blank'); await page.goto(`${srv.url}/#investimentos/binance`, { waitUntil: 'networkidle' });
  ok(await tab('binance').getAttribute('aria-selected') === 'true', `${w}: a ligação também serve num separador novo do browser`);

  w = at('visão, uma conta falhou');
  await open('visao', { ex: [{ id: 'binance', name: 'Binance', error: `sem rede ${XSS}` }, KRAKEN], assets: HOME });
  t = await text('#accounts [data-acc="binance"]');
  ok(/– Sem dados Não foi possível ler a Binance\. O total não a inclui\. Rever ligação/.test(t) && !/€/.test(t) && await acct('binance').locator('.ib-ok.err').count() === 1 && await page.locator('#xc').count() === 0, `${w}: diz o que se passa, sem 0 €`);
  ok(/^Sem a Binance · /.test(await text('.bk-sub')) && (await places()).at(-1) === 'Binance sem dados' && await sync() === '3 de 4 contas atualizadas', `${w}: o total, a lista e o topo dizem que falta`);
  await addsUp(w); await fits(w); await end('visao-conta-falhou');
  await acct('binance').getByRole('button').click();
  ok(await page.locator('#setLigacoes').isVisible(), `${w}: "Rever ligação" abre as Ligações`);
  await open('visao', { t212Error: 'A chave foi recusada.', assets: [] });
  ok(/^Só a IBKR · 538 € livres$/.test(await text('.bk-sub')), `${w}: com duas, diz qual é a única no total`);
  await fits(w);

  w = at('visão, uma conta a ler');
  await open('visao', { ibkr: null, exKeys: ['kraken'], ex: [], assets: HOME });
  ok(/– A ler os saldos…$/.test(await text('#accounts [data-acc="kraken"]')) && /^Falta a Kraken · /.test(await text('.bk-sub')) && (await places()).at(-1) === 'Kraken a ler…', `${w}: diz que está a ler, sem 0 €`);
  await addsUp(w); await fits(w); await end('visao-conta-a-ler');
  await open('visao', { ...ONLY, exKeys: ['kraken'], ex: [], assets: [] });
  ok(/^Kraken A ler os saldos…$/.test(await text('#accounts')) && await sync() === 'Kraken: a ler…' && await foot() === 'Kraken: a ler.', `${w}: e quando é a única`);

  w = at('visão, perdas e valores antigos');
  const OLD = { ...FAKE_IBKR, statementDate: localYmd(new Date(Date.now() - 10 * 864e5)) }, LOSS = { ...FAKE_BROKER, ppl: -210, currency: 'USD', total: 3181.7 * 2, invested: 5000 };
  await open('visao', { brokerData: LOSS, ibkrData: OLD, ex: [{ ...BINANCE, stale: true, error: 'x' }, { ...KRAKEN, missing: ['earn'], unpriced: [{ asset: 'ZZZ', qty: 1 }] }], assets: HOME });
  ok(await acct('t212').locator('.bk-p.neg').count() === 1 && /-105 €/.test(await text('#accounts [data-acc="t212"]')) && await page.locator('.bk-p.neg').evaluate((e) => getComputedStyle(e).color) === 'rgb(255, 107, 107)', `${w}: o prejuízo a vermelho, e em euros numa conta em dólares`);
  ok(/Ainda não chegou um extrato/.test(await text('#accounts [data-acc="ibkr"]')) && /valores guardados/.test(await text('#accounts [data-acc="binance"]')) && /Por ler: o Earn.*Uma moeda sem preço/.test(await text('#accounts [data-acc="kraken"]')) && await page.locator('#accounts .ib-ok.warn').count() === 2, `${w}: extrato antigo e valores guardados a âmbar, e o que ficou por ler`);
  await fits(w); await end('visao-estados');

  w = at('visão, modo privado');
  await page.evaluate(() => document.getElementById('btnPrivacy').click());
  const seen = await page.evaluate(() => ['accounts', 'places', 'kAssets', 'kLiab', 'net'].flatMap((id) => {
    const c = document.getElementById(id).cloneNode(true);
    c.querySelectorAll('.m, .ib-tag').forEach((m) => m.remove());
    return c.textContent.replace(/Trading 212|há \d+ (min|h)|Extrato de \d\d\/\d\d|[\d,]+%/g, '').match(/\d[\d.,]*|€/g) || [];
  }));
  ok(!seen.length && await page.locator('#accounts .m, #places .m').evaluateAll((es) => es.length > 8 && es.every((e) => getComputedStyle(e).filter !== 'none')), `${w}: todos os valores dos dois cartões escondidos (à vista: ${seen.join(' ') || 'nada'})`);
  await end('visao-privado');
  await page.evaluate(() => document.getElementById('btnPrivacy').click());

  // Assistente de ligação das duas contas, a começar numa lista onde já está a Binance
  w = at('ligar cripto');
  let sent = null, reply = null;
  await page.unroute('**/api/connections/test');
  await page.route('**/api/connections/test', (r) => { sent = r.request().postDataJSON(); return r.fulfill({ json: reply }); });
  const wizard = async (pid) => {
    await page.getByRole('button', { name: '+ Nova ligação' }).click();
    await page.locator(`.conn-opt[data-p="${pid}"]`).focus(); await page.keyboard.press('Enter');
    await page.locator('#connNext').click();
  };
  const shot = async (n) => { if (screenshots) await page.screenshot({ path: path.join(OUT, `${size.name}-${n}.png`) }); };
  await open('visao', { ...ONLY, ex: [BINANCE] });
  await page.locator('#btnSettings').click();
  await page.locator('#setTabs button[data-t="ligacoes"]').click();
  t = await text('#setLigacoes');
  ok(/Binance \(teste\)/.test(t) && /3 moedas/.test(t) && await page.getByRole('button', { name: 'Remover Binance (teste)' }).count() === 1, `${w}: a Binance aparece na lista de ligações`);
  ok(await page.locator('#localGroup').count() === 1 && await page.locator('.set-group', { hasText: 'Kraken' }).count() === 0, `${w}: as contas de cripto não aparecem como chaves do assistente`);
  await shot('ligacoes-cripto');
  // Editar: o erro do servidor fica no formulário; ao guardar, o foco volta ao botão
  let saved = null, refuse = true;
  await page.route('**/api/keys/fake-binance', async (r) => { saved = r.request().postDataJSON(); return refuse ? r.fulfill({ status: 400, json: { error: `Esta chave faz mais do que ler ${XSS}` } }) : r.fulfill({ json: pub(await getJson('/api/state')) }); });
  await page.getByRole('button', { name: 'Editar Binance (teste)' }).click();
  await page.locator('#kx-key').fill('nova');
  await page.locator('#fKey [type="submit"]').click();
  ok(/duas partes/.test(await text('#kx-err')) && !saved, `${w}: editar com meia chave não envia nada e explica`);
  await page.locator('#kx-secret').fill('novo');
  await page.locator('#fKey [type="submit"]').click();
  await page.locator('#kx-err', { hasText: 'mais do que ler' }).waitFor();
  ok(await page.locator('#xc').count() === 0 && await page.locator('#kx-key').inputValue() === 'nova' && saved.secret === 'novo', `${w}: se a chave nova for recusada, o erro fica no formulário com o que foi escrito`);
  await shot('editar-binance');
  refuse = false;
  await page.locator('#fKey [type="submit"]').click();
  await page.locator('#fKey').waitFor({ state: 'detached' });
  ok(await page.evaluate(() => document.activeElement?.dataset.edit) === 'fake-binance', `${w}: depois de guardar, o foco volta a "Editar"`);
  await wizard('binance');
  t = await text('#setLigacoes');
  ok(/Enable Reading/.test(t) && /recusa chaves da Binance/.test(t) && /MiCA/.test(t) && !/Portugal/.test(t), `${w}: Binance com os passos, a recusa de chaves com mais permissões e o aviso`);
  ok(await page.locator('.conn-link').getAttribute('href') === 'https://www.binance.com/en/my/settings/api-management' && await page.locator('#fConn [name="env"]').count() === 0, `${w}: Binance com a ligação certa e sem conta Demo`);
  await shot('ligar-binance');
  reply = { ok: false, error: `A chave pode negociar ${XSS}` };
  await page.getByLabel('Chave API (API Key)').fill('ficticia'); await page.getByLabel('Segredo (Secret Key)').fill('ficticio');
  await page.locator('#fConn button[type="submit"]').click();
  await page.locator('.conn-err').waitFor();
  ok(/A chave pode negociar/.test(await text('.conn-err')) && await page.locator('#xc').count() === 0 && sent.platform === 'binance', `${w}: mostra o erro do servidor, sem interpretar HTML`);
  reply = { ok: true, testId: 'x', result: { positions: 3, value: 1129, cash: 40, currency: 'EUR', account: null, unpriced: 2, missing: ['funding'] } };
  await page.locator('#fConn button[type="submit"]').click();
  await page.locator('#connSave').waitFor();
  t = await text('#setLigacoes');
  ok(/aceite pela Binance/.test(t) && /2 moedas não têm preço/.test(t) && /Funding/.test(t) && /Negociar ou levantar Nunca/.test(t) && !/Impostos e dividendos/.test(t), `${w}: o resultado diz o que falta, em palavras simples`);
  await shot('ligar-binance-resultado');
  const inDlg = await page.locator('#dlgSettings').evaluate((d) => d.scrollWidth - d.clientWidth);
  ok(inDlg <= 1, `${w}: a janela não tem scroll para o lado (${inDlg}px a mais)`);
  await page.locator('#setTabs button[data-t="ligacoes"]').click();
  await page.getByRole('button', { name: '+ Nova ligação' }).click();
  await shot('ligar-escolha');
  ok(/Corretoras.*Interactive Brokers.*Cripto.*Binance.*Kraken/.test(await text('.conn-pick')), `${w}: as opções estão separadas em Corretoras e Cripto`);
  await page.locator('#setTabs button[data-t="ligacoes"]').click();
  await wizard('kraken');
  t = await text('#setLigacoes');
  ok(/Consultar fundos \(Query Funds\)/.test(t) && /não consegue ver o que a chave permite/.test(t) && /support\.kraken\.com/.test(await page.locator('.conn-link').getAttribute('href')), `${w}: Kraken com a permissão certa e a responsabilidade de quem cria a chave`);
  ok(await page.locator('#fConn [name="key"]').inputValue() === '', `${w}: a chave da outra conta não passa para esta`);
  await shot('ligar-kraken');
  await page.unroute('**/api/connections/test');
  await open('visao', {});

  // Ligar a IBKR com um relatório incompleto: avisa, mas deixa guardar
  w = at('ligar IBKR');
  await page.route('**/api/connections/test', (r) => r.fulfill({ json: { ok: true, testId: 'x', result: { account: 'U0000000', positions: 2, value: 700, cash: 538, missing: ['cash'] } } }));
  await page.locator('#btnSettings').click();
  await page.locator('#setTabs button[data-t="ligacoes"]').click();
  await page.getByRole('button', { name: '+ Nova ligação' }).click();
  await page.locator('.conn-opt[data-p="ibkr"]').click();
  await page.locator('#connNext').click();
  t = await text('.conn-steps');
  ok(['Posições abertas (Open Positions)', 'Relatório de caixa (Cash Report)', 'Transações (Trades), opção Execuções', 'Transações em dinheiro (Cash Transactions), opção Detalhe', 'XML', 'Últimos 365 dias', 'sem dividir por dia'].every((s) => t.includes(s)), `${w}: os passos dizem as quatro secções, o formato e o período`);
  if (screenshots) await page.screenshot({ path: path.join(OUT, `${size.name}-ligar-ibkr.png`) });
  await page.locator('#fConn [name="key"]').fill('ficticio'); await page.locator('#fConn [name="secret"]').fill('1');
  await page.locator('#fConn button[type="submit"]').click();
  await page.locator('#connSave').waitFor();
  ok(/vão ficar incompletos/.test(await text('#setLigacoes')) && await page.locator('#connSave').isEnabled(), `${w}: avisa do que falta e deixa guardar`);
  if (screenshots) await page.screenshot({ path: path.join(OUT, `${size.name}-ligar-ibkr-aviso.png`) });
  ok(errors.length === 0, `${at('cenários de dados')}: sem erros de JavaScript${errors.length ? ': ' + [...new Set(errors)].slice(0, 3).join(' | ') : ''}`);
  await ctx.close();
}

export async function validar({ screenshots = true } = {}) {
  const fails = [], checks = [];
  const ok = (cond, msg) => { checks.push(msg); if (!cond) fails.push(msg); };
  fs.rmSync(OUT, { recursive: true, force: true });
  if (screenshots) fs.mkdirSync(OUT, { recursive: true });
  const srv = await startServer();
  const browser = await chromium.launch();
  try {
    for (const size of SIZES) {
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: !!size.isMobile, hasTouch: !!size.isMobile, reducedMotion: 'reduce' });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/i.test(m.text())) errors.push(m.text()); });
      // Dá à página a carteira fictícia (o servidor de teste não tem chaves)
      await page.route('**/api/state', async (route) => {
        const r = await route.fetch(); const j = await r.json();
        j.settings = { ...j.settings, t212: { ...(j.settings?.t212 || {}), configured: true, env: 'live' } };
        j.keys = [...(j.keys || []), FAKE_IBKR_KEY];
        await route.fulfill({ response: r, json: j });
      });
      await page.route('**/api/summary', async (route) => {
        const r = await route.fetch(); const j = await r.json();
        j.broker = FAKE_BROKER;
        j.ibkr = FAKE_IBKR;
        await route.fulfill({ response: r, json: j });
      });
      await page.route('**/api/tax/estimate*', (route) => route.fulfill({ json: fakeTax() }));
      await page.route('**/api/dividends*', (route) => route.fulfill({ json: fakeDividends() }));
      await page.goto(srv.url + '/#visao', { waitUntil: 'networkidle' });
      for (const v of VIEWS) {
        const where = `${v} (${size.name})`;
        await page.evaluate((h) => { location.hash = h; }, v);
        await page.waitForTimeout(350);
        const info = await page.evaluate((id) => {
          const el = document.getElementById('v-' + id);
          return { visible: !!el && !el.hidden && el.offsetParent !== null, text: el ? el.innerText.trim().length : 0,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
        }, v);
        ok(info.visible, `${where}: a página aparece`);
        ok(info.text > 20, `${where}: a página tem conteúdo`);
        ok(info.overflow <= 1, `${where}: sem scroll para o lado (${info.overflow}px a mais)`);
        if (v === 'investimentos') {
          const tabs = page.locator('.ib-tab');
          ok(await tabs.count() === 3, `${where}: três separadores (Todas, Trading 212, IBKR) (encontrou ${await tabs.count()})`);
          const rows = await page.locator('button.lg-row').count();
          ok(rows === ALL_ROWS, `${where}: "Todas" junta as duas corretoras em ${ALL_ROWS} linhas (encontrou ${rows})`);
          if (rows) {
            await page.locator('button.lg-row').first().click();
            ok(await page.locator('.lg-detail').count() === 1, `${where}: clicar numa linha abre o detalhe`);
          }
          // Cores fixas: cada posição guarda a cor de "Todas" nos separadores de cada corretora
          const colors = () => page.$$eval('button.lg-row', (bs) => Object.fromEntries(bs.map((b) => [b.dataset.open, b.dataset.color])));
          const allColors = await colors();
          // A linha partilhada (CCC) abre com a divisão por corretora
          const sharedRow = page.locator('button.lg-row[data-open="p:XX0000000CCC"]');
          ok(await sharedRow.count() === 1 && /2 corretoras/.test(await sharedRow.innerText()), `${where}: CCC aparece numa só linha, "2 corretoras"`);
          if (await sharedRow.count()) {
            await sharedRow.click();
            const det = await page.locator('.lg-detail').textContent();
            ok(await page.locator('.lg-detail .lg-split .lg-sp').count() === 2 && /Onde está/.test(det), `${where}: a linha partilhada abre com "Onde está" e uma linha por corretora`);
            ok(/Cada corretora declara o seu lote/.test(det) && /fecho de/.test(det), `${where}: o detalhe diz o fecho da IBKR e a nota de impostos por corretora`);
          }
          ok(/Dinheiro livre nas duas/.test(await page.locator('.lg-rail').textContent()), `${where}: coluna "Corretoras" com "Dinheiro livre nas duas"`);
          // Separador IBKR: só as linhas da IBKR, com as mesmas cores
          await page.locator('.ib-tab[data-broker="ibkr"]').click();
          const ibRows = await page.locator('button.lg-row').count();
          ok(ibRows === FAKE_IBKR_POSITIONS.length, `${where}: o separador IBKR mostra só as ${FAKE_IBKR_POSITIONS.length} posições da IBKR (encontrou ${ibRows})`);
          const ibColors = await colors();
          ok(Object.keys(ibColors).length > 0 && Object.entries(ibColors).every(([k, c]) => allColors[k] === c), `${where}: cada ticker tem a mesma cor em "Todas" e no separador IBKR`);
          ok(/mais 5,25 na T212/.test(await page.locator('button.lg-row[data-open="p:XX0000000CCC"]').innerText()), `${where}: na IBKR, CCC diz "mais 5,25 na T212"`);
          const ibText = await page.locator('#brokerBody').textContent();
          ok(/Preço \(fecho\)/.test(ibText) && /Dinheiro na IBKR/.test(ibText) && /Dólares/.test(ibText), `${where}: IBKR com "Preço (fecho)" e o dinheiro moeda a moeda`);
          ok(await page.locator('.ib-tab[data-broker="ibkr"] .ib-n.warn, .ib-tab[data-broker="ibkr"] .ib-n.err').count() === 0, `${where}: extrato de ontem com a bolinha verde`);
          const tones = await page.evaluate(() => {
            const d = new Date(Date.now() - 10 * 864e5), iso = ymdLocal(d);
            return [brokerFresh({ id: 'ibkr', ok: true, d: { statementDate: iso } }).tone, brokerFresh({ id: 'ibkr', ok: false, d: { error: 'x' } }).tone,
              brokerFresh({ id: 'ibkr', ok: true, d: { statementDate: ymdLocal(new Date()), stale: true } }).tone];
          });
          ok(tones.join() === 'warn,err,warn', `${where}: IBKR fica âmbar sem extrato novo há 2+ dias úteis ou em cache, e vermelha sem dados (${tones.join()})`);
          const ibOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          ok(ibOverflow <= 1, `${where}: separador IBKR sem scroll para o lado (${ibOverflow}px a mais)`);
          if (screenshots) await page.screenshot({ path: path.join(OUT, `${size.name}-investimentos-ibkr.png`), fullPage: true });
          await page.locator('.ib-tab[data-broker="t212"]').click();
          ok(await page.locator('button.lg-row').count() === FAKE_POSITIONS.length, `${where}: o separador Trading 212 mostra só as posições da Trading 212`);
          // Volta a "Todas" com a linha partilhada aberta (para a captura)
          await page.locator('.ib-tab[data-broker="all"]').click();
          if (await sharedRow.count()) await sharedRow.click();
          const allOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          ok(allOverflow <= 1, `${where}: "Todas" com a divisão aberta sem scroll para o lado (${allOverflow}px a mais)`);
        }
        if (v === 'objetivos') {
          ok(await page.locator('.g-money .gm-bar').count() > 0, `${where}: faixa "Dinheiro para objetivos" aparece`);
          const rep = page.getByRole('button', { name: 'Repartir' });
          if (await rep.count()) {
            await rep.click();
            const inp = page.locator('#fAlloc input').first();
            ok(await inp.isVisible(), `${where}: janela "Repartir" abre com campos`);
            await inp.fill('999999');
            ok(/a mais do que tens/.test(await page.locator('#fAlloc .al-left').first().innerText()), `${where}: "Repartir" avisa quando se atribui demais`);
            const saveBtn = page.locator('#fAlloc button[type="submit"]');
            ok(await saveBtn.isDisabled(), `${where}: "Repartir" não deixa guardar mais dinheiro do que existe`);
            await page.locator('#fAlloc').evaluate((f) => f.requestSubmit()); // mesmo forçando o envio, nada é guardado
            await page.waitForTimeout(300);
            ok(await page.locator('#dlgAlloc').evaluate((d) => d.open), `${where}: forçar o envio com dinheiro a mais não fecha nem guarda`);
            if (size.name === 'desktop') { // guardar só no servidor de teste (cópia temporária dos dados)
              for (const i of await page.locator('#fAlloc input').all()) await i.fill(''); // a cópia pode trazer repartições reais
              await inp.fill('506.70');
              await inp.dispatchEvent('input');
              ok(await saveBtn.isEnabled(), `${where}: dá para repartir o dinheiro todo, ao cêntimo (506,70 €)`);
              await inp.fill('506.71');
              ok(await saveBtn.isDisabled(), `${where}: um cêntimo a mais (506,71 €) já não deixa guardar`);
              await inp.fill('');
              await page.locator('#fAlloc [data-rest]').first().click();
              ok(Math.abs(Number(await inp.inputValue()) - 506.7) < 0.001, `${where}: "+ Resto" põe exatamente o que falta (encontrou ${await inp.inputValue()})`);
              await inp.fill('300');
              ok(await saveBtn.isEnabled(), `${where}: com um valor dentro do que existe, "Guardar" volta a ficar ativo`);
              await page.locator('#fAlloc button[type="submit"]').click();
              await page.waitForTimeout(400);
              ok(await page.locator('.g-money .gm-bar span:not(.gm-free)').count() > 0, `${where}: depois de repartir, a faixa mostra a parte do objetivo`);
              ok(/300/.test(await page.locator('.gm-legend').innerText()), `${where}: a legenda mostra os 300 € atribuídos`);
              if (await page.locator('.g-main .g-chart').count()) {
                const real = page.locator('.g-main .g-chart path[stroke-width="2.5"]');
                ok(await real.count() === 1, `${where}: o gráfico do objetivo mostra o caminho real (histórico)`);
                const wReal = await real.evaluate((p) => p.getBBox().width).catch(() => 0);
                ok(wReal > 150, `${where}: o histórico ocupa a sua fatia do gráfico (${Math.round(wReal)} de 760)`);
                ok(/desde /.test(await page.locator('.g-main .g-axis').innerText()), `${where}: o gráfico diz desde quando há histórico`);
              }
              ok(!/Atribuíste 0\s?€/.test(await page.locator('.g-money').innerText()), `${where}: nunca avisa "0 € a mais"`);
              await page.getByRole('button', { name: 'Histórico' }).click();
              ok(await page.locator('#dlgGoalHist').evaluate((d) => d.open), `${where}: a janela "Histórico" abre`);
              ok(await page.locator('#dlgGoalHist .gh-now').count() === 1, `${where}: o "Histórico" resume a evolução do valor`);
              await page.keyboard.press('Escape');
            } else await page.keyboard.press('Escape');
          }
        }
        if (v === 'recursos') ok(await page.locator('.res-card').count() > 0, `${where}: há cartões de recursos`);
        if (screenshots) await page.screenshot({ path: path.join(OUT, `${size.name}-${v}.png`), fullPage: true });
      }
      // Definições → Ligações → Nova ligação (sem guardar nada)
      await page.evaluate(() => { location.hash = 'visao'; });
      await page.locator('#btnSettings').click();
      await page.locator('#setTabs button[data-t="ligacoes"]').click();
      const novo = page.getByRole('button', { name: '+ Nova ligação' });
      ok(await novo.isVisible(), `ligações (${size.name}): botão "+ Nova ligação" visível`);
      if (await novo.isVisible()) {
        await novo.click();
        ok(await page.locator('.conn-opt').count() >= 2, `ligações (${size.name}): escolher corretora mostra as opções`);
      }
      if (screenshots) await page.screenshot({ path: path.join(OUT, `${size.name}-ligacoes.png`) });
      await page.keyboard.press('Escape');
      ok(errors.length === 0, `${size.name}: sem erros de JavaScript${errors.length ? ': ' + [...new Set(errors)].slice(0, 3).join(' | ') : ''}`);
      await ctx.close();
      await validarDados({ browser, srv, size, ok, screenshots });
    }
  } finally {
    await browser.close();
    srv.proc.kill();
    fs.rmSync(srv.dir, { recursive: true, force: true });
  }
  return { fails, total: checks.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  validar().then(({ fails, total }) => {
    if (fails.length) { console.log(`✗ ${fails.length} de ${total} verificações falharam:\n- ${fails.join('\n- ')}\nCapturas em .validacao/`); process.exit(1); }
    console.log(`✓ ${total} verificações passaram. Capturas em .validacao/`);
  }).catch((e) => { console.error('Erro na validação: ' + e.message); process.exit(1); });
}
