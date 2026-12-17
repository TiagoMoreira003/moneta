// Moneta: servidor local (Node 18+)
// Corre só em 127.0.0.1 (salvo MONETA_HOST): os teus dados e a tua chave da Trading 212 nunca saem do teu PC,
// exceto para os pedidos de leitura à própria Trading 212.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const calc = require('./lib/calc');
const cripto = require('./lib/cripto');
const ibkrReport = require('./lib/ibkr');
const localllm = require('./lib/localllm');
const secrets = require('./lib/secrets');
const store = require('./lib/store');
const tax = require('./lib/tax');
const { convert } = tax;
const { xmlAttrs } = ibkrReport;

process.umask(0o077);

const PORT = Number(process.env.PORT) || 3210;
const HOST = process.env.MONETA_HOST || '127.0.0.1';
let localPreset = null;
try { localPreset = localllm.presetFromEnv(process.env); } catch (e) { console.warn('[modelo local] MONETA_LOCAL_URL ignorado:', e.message); }
const localUrl = (raw) => localllm.normalizeBaseUrl(raw, localPreset?.origin);
// Os dados ficam na pasta de dados da app do sistema, fora da pasta do código
// (que pode estar no OneDrive ou num repositório git). MONETA_DATA escolhe outra pasta.
function defaultDataDir() {
  const home = require('os').homedir();
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Moneta');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Moneta');
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'moneta');
}
const DATA_DIR = process.env.MONETA_DATA ? path.resolve(process.env.MONETA_DATA) : defaultDataDir();
const DATA_FILE = path.join(DATA_DIR, 'patrimonio.json');
const INSTR_FILE = path.join(DATA_DIR, 'instrumentos-cache.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const BASE_CCY = 'EUR';

fs.mkdirSync(DATA_DIR, { recursive: true });
if (fs.existsSync(DATA_FILE)) try { fs.chmodSync(DATA_FILE, 0o600); } catch (e) { console.warn('[dados] não foi possível restringir as permissões:', e.message); }

// Migração: versões antigas guardavam em ./data. Copia uma vez; a pasta antiga não é apagada.
const LEGACY_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_FILE) && fs.existsSync(path.join(LEGACY_DIR, 'patrimonio.json'))) {
  fs.cpSync(LEGACY_DIR, DATA_DIR, { recursive: true });
  console.log(`Dados copiados de ${LEGACY_DIR} para ${DATA_DIR}. Podes apagar a pasta antiga.`);
}
console.log(`Dados em ${DATA_DIR}`);

// ---------- Persistência ----------
const DEFAULT_DATA = {
  settings: { t212: { key: '', secret: '', env: 'live' }, birthYear: null },
  assets: [],
  history: [],
};

// Nunca começa vazio por cima de dados que existem mas não se conseguem ler: avisa e sai
const dataStore = store.open({ file: DATA_FILE });
function load() {
  let d;
  try { d = dataStore.load(); } catch (e) {
    console.error(`\n  ${e.message}\n`);
    process.exit(1);
  }
  const base = structuredClone(DEFAULT_DATA);
  if (!d) return base;
  return { ...base, ...d, assets: d.assets ?? [], history: d.history ?? [],
    settings: { ...base.settings, ...d.settings, t212: { ...base.settings.t212, ...(d.settings || {}).t212 } } };
}
let data = load();

// ---------- Chaves API (várias por plataforma) ----------
// data.keys = [{ id, platform, label, env, key, secret, createdAt, updatedAt }]
// data.activeKeys = { trading212: id }  → a chave que a app usa
const PLATFORMS = { trading212: 'Trading 212', ibkr: 'Interactive Brokers', ...cripto.NAMES, anthropic: 'Anthropic (Claude)', gemini: 'Google Gemini', local: 'Modelo local' };
const AI_PROVIDERS = ['anthropic', 'gemini', 'local'];
// Qual dos modelos responde no assistente: o último escolhido, desde que tenha chave
function aiProvider() {
  const pref = data.settings.aiProvider;
  if (AI_PROVIDERS.includes(pref) && activeKey(pref)) return pref;
  return AI_PROVIDERS.find((p) => activeKey(p)) || null;
}
const BROKERS = ['trading212', 'ibkr'];
// À parte das corretoras: dividendos, IRS e rentabilidade só olham para BROKERS
const { EXCHANGES } = cripto;
data.keys ||= [];
data.goals ||= []; // [{ id, name, kind, target, saved, monthly, deadline 'AAAA-MM', note, primary, alloc }]
// alloc: euros de cada fonte de dinheiro postos neste objetivo. Fontes: "t212" (dinheiro livre na Trading 212)
// e "a:<id>" (uma conta ou depósito registado em Poupança). Os investimentos não entram.
// Quanto há em cada fonte agora: dinheiro livre da Trading 212 (última leitura) e contas/depósitos de Poupança
function cashAvailable() {
  const out = {};
  const br = brokerCache?.value;
  if (br) out.t212 = Math.max(0, br.freeEUR ?? br.free ?? 0);
  const ib = ibkrCache?.value;
  if (ib && ib.freeEUR != null) out.ibkr = Math.max(0, ib.freeEUR);
  for (const a of enriched()) if (a.type === 'conta') out['a:' + a.id] = Math.max(0, a.value || 0);
  return out;
}
// Recusa repartições que põem numa fonte mais dinheiro do que ela tem. Só bloqueia quando o total dessa fonte
// SOBE acima do saldo: se o saldo desceu depois (compraste ações), podes sempre baixar ou mexer noutros campos.
// changes: { goalId: alloc novo } ("__novo" para um objetivo ainda por criar)
function allocError(changes) {
  const avail = cashAvailable(), before = {}, after = {};
  const names = { t212: 'Trading 212', ibkr: 'IBKR' };
  for (const a of enriched()) names['a:' + a.id] = a.name;
  for (const g of data.goals) for (const [k, v] of Object.entries(g.alloc || {})) before[k] = (before[k] || 0) + v;
  const goals = [...data.goals.map((g) => ({ id: g.id, alloc: changes[g.id] ?? g.alloc ?? {} })), ...(changes.__novo ? [{ alloc: changes.__novo }] : [])];
  for (const g of goals) for (const [k, v] of Object.entries(g.alloc)) after[k] = (after[k] || 0) + v;
  for (const [k, total] of Object.entries(after)) {
    if (!(k in avail)) continue; // saldo ainda desconhecido (a Trading 212 não foi lida): a página já bloqueia
    if (total > avail[k] + 0.005 && total > (before[k] || 0) + 0.005) {
      const f = (n) => Math.round(n).toLocaleString('pt-PT') + ' €';
      return `Não tens dinheiro suficiente em ${names[k] || k}: estás a atribuir ${f(total)}, mas só tens ${f(avail[k])}. Nada foi alterado.`;
    }
  }
  return null;
}
// ---------- Histórico dos objetivos ----------
// g.hist = [{ d: 'AAAA-MM-DD', v: euros }] uma entrada por dia; g.log = [{ at, t }] as alterações, mais recentes primeiro.
const fmtC = (n) => (Math.round(n * 100) / 100).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
function srcName(k) {
  if (k === 't212') return 'Trading 212';
  if (k === 'ibkr') return 'IBKR';
  const a = data.assets.find((x) => 'a:' + x.id === k);
  return a ? a.name : 'conta apagada';
}
// "Já tens" de cada objetivo, como a página o calcula (dinheiro atribuído com corte proporcional + outro dinheiro; PPR à parte).
// Devolve null para um objetivo cujo saldo ainda não se conhece (ex.: a Trading 212 ainda não foi lida).
function goalValues() {
  const avail = cashAvailable(), assigned = {}, out = {};
  for (const g of data.goals) for (const [k, v] of Object.entries(g.alloc || {})) assigned[k] = (assigned[k] || 0) + v;
  const year = new Date().getFullYear();
  for (const g of data.goals) {
    if (g.kind === 'ppr') {
      out[g.id] = enriched().filter((a) => a.type === 'ppr').reduce((s, a) => s + (a.computed ? (a.contribByYear?.[year] || 0) : (a.contribYear || 0)), 0);
      continue;
    }
    let v = g.saved || 0, known = true;
    for (const [k, amt] of Object.entries(g.alloc || {})) {
      if (!(k in avail)) { known = false; break; }
      v += amt * (assigned[k] - avail[k] > 0.005 ? avail[k] / assigned[k] : 1);
    }
    out[g.id] = known ? Math.round(v * 100) / 100 : null;
  }
  return out;
}
function recordGoalHistory() {
  const today = new Date().toISOString().slice(0, 10), vals = goalValues();
  for (const g of data.goals) {
    if (vals[g.id] == null) continue;
    g.hist ||= [];
    const last = g.hist[g.hist.length - 1];
    if (last && last.d === today) last.v = vals[g.id]; else g.hist.push({ d: today, v: vals[g.id] });
    if (g.hist.length > 1500) g.hist.splice(0, g.hist.length - 1500);
  }
}
function logGoal(g, t) {
  g.log ||= [];
  g.log.unshift({ at: new Date().toISOString(), t });
  if (g.log.length > 60) g.log.length = 60;
}
// Frases curtas para o que mudou num objetivo
function describeGoalChange(before, after) {
  const out = [];
  const ym = (s) => s ? `${['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'][Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}` : 'sem prazo';
  if (before.name !== after.name) out.push(`Nome: "${before.name}" → "${after.name}"`);
  if ((before.target || 0) !== (after.target || 0)) out.push(`Valor a juntar: ${fmtC(before.target || 0)} → ${fmtC(after.target || 0)}`);
  if ((before.deadline || '') !== (after.deadline || '')) out.push(`Prazo: ${ym(before.deadline)} → ${ym(after.deadline)}`);
  if ((before.monthly || 0) !== (after.monthly || 0)) out.push(`Poupança por mês: ${fmtC(before.monthly || 0)} → ${fmtC(after.monthly || 0)}`);
  if ((before.saved || 0) !== (after.saved || 0)) out.push(`Valor noutro sítio: ${fmtC(before.saved || 0)} → ${fmtC(after.saved || 0)}`);
  out.push(...describeAlloc(before.alloc, after.alloc));
  return out;
}
function describeAlloc(a = {}, b = {}) {
  const out = [];
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const x = a?.[k] || 0, y = b?.[k] || 0;
    if (Math.abs(x - y) < 0.005) continue;
    const name = srcName(k);
    out.push(x < 0.005 ? `Atribuído ${fmtC(y)} ${k === 't212' || k === 'ibkr' ? 'da' : 'de'} ${name}` : `${name}: ${fmtC(x)} → ${fmtC(y)}`);
  }
  return out;
}
function cleanAlloc(a) {
  const out = {};
  if (a && typeof a === 'object') for (const [k, v] of Object.entries(a)) {
    const n = Number(v);
    if (/^(t212|ibkr|a:[\w-]{1,64})$/.test(k) && Number.isFinite(n) && n > 0) out[k] = Math.round(n * 100) / 100;
  }
  return out;
}
data.activeKeys ||= {};
if (!data.keys.length && data.settings.t212.key) {
  // Migra a chave antiga (uma só) para a lista
  const now = new Date().toISOString();
  const k = { id: crypto.randomUUID(), platform: 'trading212', label: 'Principal', env: data.settings.t212.env || 'live',
    key: data.settings.t212.key, secret: data.settings.t212.secret || '', createdAt: now, updatedAt: now };
  data.keys.push(k);
  data.activeKeys.trading212 = k.id;
  data.settings.t212.key = ''; data.settings.t212.secret = ''; // a chave passa a viver só na lista
}
// ---------- Cofre do sistema: a chave e o segredo saem do ficheiro de dados ----------
const vault = secrets.open(DATA_DIR);
console.log(`Chaves API guardadas em: ${vault.label}`);
const inVault = (k) => k.stored && k.stored !== 'file';
function loadSecrets() {
  // Uma chave sem valor, reposta de uma cópia, pode ter passado para o cofre depois dessa cópia
  const ids = data.keys.filter((k) => inVault(k) || !k.key).map((k) => k.id);
  let found = new Map(), failed = false;
  try { found = vault.loadAll(ids); } catch (e) {
    failed = true;
    console.warn('[cofre] não foi possível ler as chaves. Continuam guardadas: fecha e volta a abrir a Moneta.', e.message);
  }
  for (const k of data.keys) if (!inVault(k) && !k.key && found.get(k.id)?.key) k.stored = vault.kind;
  for (const k of data.keys.filter(inVault)) {
    const v = found.get(k.id);
    if (v) { k.key = v.key; k.secret = v.secret; }
    else { k.key = ''; k.secret = ''; if (!failed) console.warn(`[cofre] a chave "${k.label}" não está no cofre; volta a adicioná-la.`); }
  }
}
// Guarda a chave e o segredo no cofre; se falhar, ficam no ficheiro e avisa
function storeSecret(k) {
  if (vault.kind === 'file') { k.stored = 'file'; return; }
  try {
    vault.setMany([[k.id, { key: k.key, secret: k.secret }]]);
    k.stored = vault.kind;
  } catch (e) {
    k.stored = 'file';
    console.warn(`[cofre] a chave "${k.label}" ficou no ficheiro de dados:`, e.message);
  }
}
function dropSecret(k) {
  if (!inVault(k)) return;
  try { vault.del(k.id); } catch (e) { console.warn('[cofre] não foi possível apagar a chave do cofre:', e.message); }
}
// Migração: chaves em texto simples passam para o cofre, só depois de confirmar que o cofre as devolve
function migrateSecrets() {
  if (vault.kind === 'file') return;
  const plain = data.keys.filter((k) => !inVault(k) && k.key);
  if (plain.length) {
    try {
      vault.setMany(plain.map((k) => [k.id, { key: k.key, secret: k.secret || '' }]));
      const back = vault.loadAll(plain.map((k) => k.id));
      let moved = 0;
      for (const k of plain) {
        const v = back.get(k.id);
        if (v && v.key === k.key && v.secret === (k.secret || '')) { k.stored = vault.kind; moved++; }
        else console.warn(`[cofre] a chave "${k.label}" não foi confirmada no cofre; fica no ficheiro.`);
      }
      if (moved) { save(); console.log(`[cofre] ${moved} chave(s) passaram para: ${vault.label}`); }
    } catch (e) {
      console.warn('[cofre] migração falhou; as chaves ficam no ficheiro:', e.message);
    }
  }
  const bak = DATA_FILE + '.bak';
  if (!fs.existsSync(bak)) return;
  try {
    const d = JSON.parse(fs.readFileSync(bak, 'utf8'));
    const { changed, left } = secrets.stripPlain(d, data.keys.filter(inVault));
    if (changed) {
      fs.writeFileSync(bak + '.tmp', JSON.stringify(d, null, 2)); fs.renameSync(bak + '.tmp', bak);
      console.log('[cofre] cópia de segurança limpa: as chaves que estão no cofre saíram do ficheiro.');
    }
    if (left) console.warn(`[cofre] ${bak} ainda tem ${left} chave(s) antiga(s) em texto simples que não estão na app.`);
  } catch (e) {
    console.warn('[cofre] não foi possível limpar', bak, e.message);
  }
}
function activeKey(platform) {
  const list = data.keys.filter((k) => k.platform === platform && k.key);
  return list.find((k) => k.id === data.activeKeys[platform]) || list[0] || null;
}

// ---------- Recursos (links, livros, dicas) ----------
const DEFAULT_RESOURCES = [
  { title: 'Portal das Finanças', url: 'https://www.portaldasfinancas.gov.pt', category: 'Oficial', note: 'IRS, simulador, deduções (PPR) e anexo J.' },
  { title: 'Todos Contam', url: 'https://www.todoscontam.pt', category: 'Oficial', note: 'Plano Nacional de Formação Financeira: guias simples de finanças pessoais.' },
  { title: 'Portal do Cliente Bancário (Banco de Portugal)', url: 'https://clientebancario.bportugal.pt', category: 'Oficial', note: 'Depósitos, créditos, comissões e direitos do cliente bancário.' },
  { title: 'CMVM: Investidor', url: 'https://www.cmvm.pt', category: 'Oficial', note: 'Regulador dos mercados: alertas, fundos (incl. PPR) e educação do investidor.' },
  { title: 'Save & Grow PPR: o fundo', url: 'https://www.saveandgrow.casadeinvestimentos.pt/fundo', category: 'Os meus investimentos', note: 'Cotação (valor da UP), carteira e documentos do teu PPR.' },
  { title: 'Doutor Finanças', url: 'https://www.doutorfinancas.pt', category: 'Blog', note: 'Artigos práticos sobre IRS, PPR, crédito e poupança em Portugal.' },
  { title: 'DECO Proteste Investe', url: 'https://www.deco.proteste.pt/investe', category: 'Blog', note: 'Análises de fundos, PPR e impostos sobre investimentos.' },
  { title: 'justETF', url: 'https://www.justetf.com', category: 'Ferramenta', note: 'Pesquisar e comparar ETFs europeus (custos, acumulação vs. distribuição).' },
  { title: 'Morningstar', url: 'https://www.morningstar.com', category: 'Ferramenta', note: 'Dados e análises de ações, fundos e ETFs.' },
  { title: 'Bogleheads Wiki', url: 'https://www.bogleheads.org/wiki/Main_Page', category: 'Guia', note: 'Investimento passivo a longo prazo, diversificação, custos baixos (em inglês).' },
  { title: 'Investopedia', url: 'https://www.investopedia.com', category: 'Guia', note: 'Dicionário e explicações de conceitos financeiros (em inglês).' },
  { title: 'The Psychology of Money: Morgan Housel', url: '', category: 'Livro', note: 'Comportamento e dinheiro: porque é que paciência ganha a inteligência.' },
  { title: 'O Investidor Inteligente: Benjamin Graham', url: '', category: 'Livro', note: 'O clássico do value investing (a filosofia do Save & Grow).' },
  { title: 'A Random Walk Down Wall Street: Burton Malkiel', url: '', category: 'Livro', note: 'Porque é que fundos de índice baratos são difíceis de bater.' },
];
if (!Array.isArray(data.resources)) {
  const now = new Date().toISOString();
  data.resources = DEFAULT_RESOURCES.map((r) => ({ id: crypto.randomUUID(), ...r, createdAt: now }));
  data.resourcesSeed = 1;
}
// v2: foco em Portugal e na Europa (acrescenta sem duplicar e sem mexer no que adicionaste)
const RESOURCES_V2 = [
  { title: 'IGCP: Certificados de Aforro e do Tesouro', url: 'https://www.igcp.pt', category: 'Poupança', note: 'Poupança garantida pelo Estado português; taxas atuais dos Certificados (alternativa ao dinheiro parado).' },
  { title: 'Fundo de Garantia de Depósitos', url: 'https://www.fgd.pt', category: 'Poupança', note: 'Os depósitos bancários estão garantidos até 100 000 € por pessoa e por banco.' },
  { title: 'INE: Inflação em Portugal', url: 'https://www.ine.pt', category: 'Portugal', note: 'Índice de preços: se a poupança rende menos que a inflação, estás a perder poder de compra.' },
  { title: 'BCE: Taxas de juro', url: 'https://www.ecb.europa.eu/home/html/index.pt.html', category: 'Europa', note: 'As decisões do BCE mexem nos juros da Trading 212, dos depósitos e dos créditos.' },
  { title: 'Eurostat: Inflação na zona euro', url: 'https://ec.europa.eu/eurostat', category: 'Europa', note: 'Inflação (HICP) e estatísticas europeias para comparar com os teus rendimentos.' },
  { title: 'ESMA: Regulador europeu dos mercados', url: 'https://www.esma.europa.eu', category: 'Europa', note: 'Regras dos fundos UCITS/ETFs europeus e avisos aos investidores.' },
  { title: 'A sua Europa: Dinheiro e impostos', url: 'https://europa.eu/youreurope/citizens/index_pt.htm', category: 'Europa', note: 'Direitos e impostos quando investes, trabalhas ou tens contas noutro país da UE.' },
  { title: 'Curvo', url: 'https://curvo.eu', category: 'Ferramenta', note: 'Simulações e comparação de ETFs pensadas para investidores europeus.' },
  { title: 'Trading 212: Centro de ajuda', url: 'https://helpcentre.trading212.com', category: 'Os meus investimentos', note: 'Juros do dinheiro parado, dividendos, extratos anuais para o IRS.' },
  { title: 'r/literaciafinanceira', url: 'https://www.reddit.com/r/literaciafinanceira/', category: 'Comunidade', note: 'Comunidade portuguesa: PPR, ETFs, IRS, corretoras: dúvidas de quem está em Portugal.' },
  { title: 'r/eupersonalfinance', url: 'https://www.reddit.com/r/eupersonalfinance/', category: 'Comunidade', note: 'Finanças pessoais e investimento do ponto de vista europeu (em inglês).' },
];
if ((data.resourcesSeed || 1) < 2) {
  const have = new Set(data.resources.map((r) => r.url).filter(Boolean));
  for (const r of data.resources) if (r.category === 'Oficial') r.category = 'Portugal';
  const now = new Date().toISOString();
  for (const r of RESOURCES_V2) if (!have.has(r.url)) data.resources.push({ id: crypto.randomUUID(), ...r, createdAt: now });
  data.resourcesSeed = 2;
}
// v3: os títulos sugeridos pela app deixam de usar travessão (regra antislop R-02).
// Só mexe nos títulos que a própria app criou; os que escreveste ficam como estão.
if ((data.resourcesSeed || 1) < 3) {
  const fixed = new Map([...DEFAULT_RESOURCES, ...RESOURCES_V2].map((r) => [r.title.replace(': ', ' — '), r.title]));
  for (const r of data.resources) if (fixed.has(r.title)) r.title = fixed.get(r.title);
  data.resourcesSeed = 3;
}
// v4: primeiro artigo escrito pela app (lê-se dentro da Moneta; "body" são blocos {h}, {p} ou {li: []}).
const ARTICLE_TAX_LOSS = {
  title: 'Vender com prejuízo e voltar a comprar: o que muda no IRS',
  url: '',
  category: 'Guia',
  note: 'Como funciona realizar uma perda para compensar mais-valias, o que acontece ao custo de compra e o que confirmar antes.',
  body: [
    { p: 'Uma perda só conta para o IRS quando vendes. Enquanto tens a posição, o prejuízo é apenas latente e não entra em lado nenhum. Há quem venda uma posição em perda e volte a comprá-la logo a seguir, para que essa perda passe a contar sem ficar de fora do investimento.' },
    { h: 'Como funciona' },
    { p: 'No anexo J, as mais-valias e as menos-valias do mesmo ano somam-se e o saldo paga 28%. Se tens 500 € de ganhos realizados e realizas uma perda de 305 €, pagas imposto sobre 195 € em vez de 500 €: cerca de 85 € a menos.' },
    { h: 'O que acontece à posição' },
    { li: [
      'Continuas com o mesmo ativo; o património só desce pelas comissões e pelo câmbio.',
      'O custo de compra passa a ser o preço da recompra. A posição mostra lucro zero a partir daí.',
      'O prejuízo não desapareceu: passou de "em aberto" para "realizado" este ano.',
      'Se o preço recuperar, o ganho futuro é maior, porque o custo agora é mais baixo. O imposto é adiado, não eliminado.',
    ] },
    { h: 'Exemplo' },
    { p: 'Compraste por 1 086 € e hoje vale 781 €. Vendes (perda realizada de 305 €) e recompras por 781 €. Se um dia voltar a valer 1 086 € e venderes, tens uma mais-valia de 305 € a declarar nesse ano. Ganhaste tempo e o uso do dinheiro poupado entretanto.' },
    { h: 'Antes de fazer, confirma' },
    { li: [
      'Só compensa se tiveres mais-valias realizadas no mesmo ano. Sem ganhos para abater, a perda não poupa nada.',
      'Levar a perda para os 5 anos seguintes exige optar pelo englobamento, que junta os rendimentos de capitais ao salário e os tributa à taxa marginal. Com rendimentos médios, isso costuma sair mais caro que os 28%.',
      'Regra FIFO: se compraste em várias vezes, considera-se que vendeste primeiro as unidades mais antigas. É esse lote que decide se a venda dá perda ou ganho.',
      'Custos: comissão de câmbio da Trading 212 (0,15% em ativos fora do euro) e o spread, pagos na venda e na recompra.',
      'Não encontrámos no Código do IRS uma regra específica contra vender e recomprar logo a seguir (Espanha tem uma janela de 2 meses). Existe, no entanto, a cláusula geral antiabuso da Lei Geral Tributária. Para valores relevantes, pede uma informação vinculativa à AT ou fala com um contabilista.',
    ] },
    { h: 'O que vais ver na corretora' },
    { p: 'Depois da recompra, a Trading 212 mostra a posição com o novo custo e lucro perto de zero. A perda fica no extrato anual de operações, que é o que usas para preencher o anexo J.' },
    { p: 'Isto é uma explicação de como as regras funcionam, não uma recomendação de compra ou venda.' },
  ],
};
if ((data.resourcesSeed || 1) < 4) {
  data.resources.unshift({ id: crypto.randomUUID(), ...ARTICLE_TAX_LOSS, createdAt: new Date().toISOString() });
  data.resourcesSeed = 4;
}
const isHttpUrl = (u) => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } };

function save() {
  dataStore.save({ ...data, keys: data.keys.map(secrets.persistKey) });
}
loadSecrets();
migrateSecrets();
if (localPreset) {
  const k = localllm.seedPreset(data, localPreset, aiProvider());
  if (k) { storeSecret(k); save(); }
}

// ---------- Câmbios (BCE via frankfurter.app, sem chave) ----------
let fx = { rates: { EUR: 1 }, at: 0, ok: false };
async function getRates() {
  if (fx.ok && Date.now() - fx.at < 3600_000) return fx.rates;
  try {
    const r = await fetch('https://api.frankfurter.app/latest?base=EUR', { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    fx = { rates: { ...j.rates, EUR: 1 }, at: Date.now(), ok: true, date: j.date || null };
  } catch (e) {
    console.warn('[câmbios] falhou:', e.message);
  }
  return fx.rates;
}

// ---------- Trading 212 (só leitura) ----------
function t212Configured() { return Boolean(activeKey('trading212')); }

async function t212(endpoint) {
  const k = activeKey('trading212');
  if (!k) throw new Error('Sem chave da Trading 212');
  return t212With(k, endpoint);
}
async function t212With({ key, secret, env }, endpoint) {
  const base = env === 'demo' ? 'https://demo.trading212.com/api/v0' : 'https://live.trading212.com/api/v0';
  // Chaves novas usam chave + segredo (Basic auth); chaves antigas só a chave.
  const auth = secret ? 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64') : key;
  const r = await fetch(base + endpoint, { headers: { Authorization: auth } });
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    const hint = r.status === 401 ? ' (chave/segredo inválidos)'
      : r.status === 403 ? ' (a chave não tem a permissão de leitura necessária)'
      : r.status === 429 ? ' (limite de pedidos, tenta daqui a pouco)' : '';
    throw new Error(`Trading 212 ${endpoint}: HTTP ${r.status}${hint} ${txt.slice(0, 160)}`.trim());
  }
  return r.json();
}

// ---------- Ligações: testar uma corretora antes de guardar ----------
// O teste corre no servidor com a chave colada; só uma ligação testada com sucesso pode ser guardada.
const connTests = new Map(); // testId -> { cred, result, at }

async function testTrading212(cred) {
  const [cash, portfolio] = [await t212With(cred, '/equity/account/cash'), await t212With(cred, '/equity/portfolio')];
  return { positions: portfolio.length, value: cash.total ?? null, cash: cash.free ?? null, currency: null, account: null };
}

async function testIbkr(cred) {
  const xml = await ibkrFlex(cred);
  const pos = [...xml.matchAll(/<OpenPosition\s[^>]*>/g)].map((m) => xmlAttrs(m[0]));
  const value = pos.reduce((s, p) => s + (Number(p.positionValue) || 0) * (Number(p.fxRateToBase) || 1), 0);
  const cashTag = [...xml.matchAll(/<CashReportCurrency\s[^>]*>/g)].map((m) => xmlAttrs(m[0])).find((c) => c.currency === 'BASE_SUMMARY');
  const stmt = (xml.match(/<FlexStatement\s[^>]*>/) || [])[0];
  const acc = stmt ? xmlAttrs(stmt).accountId : null;
  return { positions: pos.length, value: Math.round(value * 100) / 100, cash: cashTag ? Number(cashTag.endingCash) : null,
    currency: null, account: acc ? acc.slice(0, 1) + '****' + acc.slice(-4) : null,
    missing: ibkrReport.missingSections(xml) }; // 'trades' e 'cash': secções que faltam no relatório
}

// Flex Web Service: o token só corre relatórios já criados no Client Portal; não consegue fazer ordens.
async function ibkrFlex(cred) {
  const base = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService';
  const q = (u) => fetch(u, { headers: { 'User-Agent': 'Moneta/1.0' } }).then((r) => r.text());
  const sent = await q(`${base}/SendRequest?t=${encodeURIComponent(cred.key)}&q=${encodeURIComponent(cred.secret)}&v=3`);
  if (!/<Status>Success<\/Status>/.test(sent)) {
    const msg = (sent.match(/<ErrorMessage>([^<]*)<\/ErrorMessage>/) || [])[1];
    throw new Error(msg ? `IBKR: ${msg}` : 'A IBKR não aceitou o token ou o ID do relatório.');
  }
  const ref = (sent.match(/<ReferenceCode>([^<]*)<\/ReferenceCode>/) || [])[1];
  let xml = '';
  for (let i = 0; i < 6; i++) { // o relatório demora uns segundos a ficar pronto
    xml = await q(`${base}/GetStatement?t=${encodeURIComponent(cred.key)}&q=${encodeURIComponent(ref)}&v=3`);
    if (/<FlexQueryResponse/.test(xml)) break;
    await new Promise((r) => setTimeout(r, 2500));
  }
  if (!/<FlexQueryResponse/.test(xml)) throw new Error('A IBKR ainda está a preparar o relatório. Tenta outra vez dentro de um minuto.');
  return xml;
}

// ---------- Binance e Kraken (só leitura) ----------
const NO_SECRET = 'Falta o segredo da chave.';
const exchangeStore = cripto.open({ file: path.join(DATA_DIR, 'cripto-cache.json'), getRates });
// Uma entrada por exchange ligada
function getExchanges(force = false) {
  return Promise.all(EXCHANGES.filter((id) => activeKey(id)).map((id) => exchangeStore.get(id, activeKey(id), force)));
}
const exchangeOk = (x) => Boolean(x.items); // leitura de agora ou a última guardada

const CONN_TESTS = { trading212: testTrading212, ibkr: testIbkr, ...Object.fromEntries(EXCHANGES.map((id) => [id, (cred) => exchangeStore.test(id, cred)])) };

let accountInfo = null;
let instruments = null; // ticker -> { name, currencyCode, type }
async function getInstruments() {
  if (instruments) return instruments;
  try {
    const c = JSON.parse(fs.readFileSync(INSTR_FILE, 'utf8'));
    if (Date.now() - c.at < 24 * 3600_000) return (instruments = c.map);
  } catch {}
  try {
    const list = await t212('/equity/metadata/instruments');
    const map = {};
    for (const i of list) map[i.ticker] = { name: i.name || i.shortName, short: i.shortName, currencyCode: i.currencyCode, type: i.type, isin: i.isin || null };
    fs.writeFileSync(INSTR_FILE, JSON.stringify({ at: Date.now(), map }));
    return (instruments = map);
  } catch (e) {
    console.warn('[instrumentos]', e.message);
    return {};
  }
}

// ---------- Dados de cada ticker (setor, dividendos, logótipo, nome curto) ----------
// A API da Trading 212 não dá setor nem dividendos. tickers.json (no repositório) traz valores para
// tickers comuns; um tickers.json na pasta de dados acrescenta ou substitui os teus. Cada entrada:
// { "sector": "...", "dividend": { status, freq, months, note }, "domain": "...", "logo": ["commons:File:..."], "alias": "..." }
function readTickers(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
const TICKERS = { ...readTickers(path.join(__dirname, 'tickers.json')), ...readTickers(path.join(DATA_DIR, 'tickers.json')) };
delete TICKERS.$comment;
const tickerInfo = (short) => TICKERS[short] || {};

// O setor escolhido na app (data.sectors) ganha sempre
const sectorOf = (ticker, short) => (data.sectors || {})[ticker] || tickerInfo(short).sector || null;

// ---------- Logótipos das empresas ----------
// Domínio de cada empresa/ETF → ícone do site. O servidor vai buscá-lo uma vez e guarda-o na pasta
// de dados, por isso o browser nunca contacta serviços externos para isto.
const LOGO_DIR = path.join(DATA_DIR, 'logos');
const LOGO_VERSION = 'v2'; // muda quando as fontes mudam, para não servir logótipos antigos da cache
// "logo" em tickers.json: fontes melhores para quem não tem um ícone nítido no site (logótipos
// oficiais no Wikimedia Commons com "commons:File:...", ou outro domínio com "site:...").
const MIN_LOGO_PX = 32; // abaixo disto fica desfocado: a app mostra as iniciais

// Largura em píxeis de um PNG ou ICO (0 se não souber)
function imageSize(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return buf.readUInt32BE(16);
  if (buf[0] === 0 && buf[2] === 1) { let m = 0; for (let i = 0; i < buf.readUInt16LE(4); i++) m = Math.max(m, buf[6 + 16 * i] || 256); return m; }
  return 0;
}
async function fetchImage(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'moneta-local/0.1' } });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !type.startsWith('image/')) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return { buf, type, px: imageSize(buf) };
  } catch { return null; }
}
async function logoCandidates(short) {
  const out = [];
  for (const src of tickerInfo(short).logo || []) {
    if (src.startsWith('commons:')) {
      try {
        const q = `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(src.slice(8))}&prop=imageinfo&iiprop=url&iiurlwidth=256&format=json`;
        const j = await (await fetch(q, { headers: { 'User-Agent': 'moneta-local/0.1' } })).json();
        const ii = Object.values(j.query.pages)[0].imageinfo?.[0];
        if (ii?.thumburl) out.push(ii.thumburl);
      } catch {}
    } else if (src.startsWith('site:')) out.push(`https://www.google.com/s2/favicons?domain=${src.slice(5)}&sz=256`);
  }
  const d = tickerInfo(short).domain;
  if (d) out.push(`https://www.google.com/s2/favicons?domain=www.${d}&sz=256`, `https://www.google.com/s2/favicons?domain=${d}&sz=256`, `https://icons.duckduckgo.com/ip3/${d}.ico`);
  return out;
}
async function getLogo(short) {
  if (!tickerInfo(short).domain && !tickerInfo(short).logo) return null;
  fs.mkdirSync(LOGO_DIR, { recursive: true });
  const file = path.join(LOGO_DIR, `${short.replace(/[^\w]/g, '')}.${LOGO_VERSION}.img`);
  const meta = file + '.type';
  if (fs.existsSync(meta)) {
    const type = fs.readFileSync(meta, 'utf8');
    return type === 'none' ? null : { buf: fs.readFileSync(file), type };
  }
  // Escolhe a imagem mais nítida entre as fontes (as oficiais primeiro)
  let best = null;
  for (const url of await logoCandidates(short)) {
    const img = await fetchImage(url);
    if (!img) continue;
    if (url.includes('wikimedia.org')) { best = { ...img, px: 256 }; break; }
    if (!best || img.px > best.px) best = img;
  }
  if (!best || best.px < MIN_LOGO_PX) { fs.writeFileSync(meta, 'none'); return null; }
  fs.writeFileSync(file, best.buf); fs.writeFileSync(meta, best.type);
  return best;
}

// ---------- Dividendos ----------
// A API da Trading 212 não dá informação de dividendos. Vem de tickers.json (paga / não paga /
// acumula e meses habituais); sem entrada, os ETFs reconhecem-se pelo nome: "(Acc)" acumula, "(Dist)" distribui.
function dividendOf(ticker, short, name) {
  if (tickerInfo(short).dividend) return tickerInfo(short).dividend;
  if (/\(Acc\)/i.test(name || '')) return { status: 'acumula' };
  if (/\(Dist\)/i.test(name || '')) return { status: 'paga' };
  return { status: 'desconhecido' };
}

let brokerCache = null; // { at, value }
async function getBroker(force = false) {
  if (!t212Configured()) return null;
  if (!force && brokerCache && Date.now() - brokerCache.at < 30_000) return brokerCache.value;
  try {
    // A moeda da conta não muda: guarda-a para não gastar pedidos (o limite deste endpoint é apertado)
    if (!accountInfo && data.settings.t212.currency) accountInfo = { currencyCode: data.settings.t212.currency };
    if (!accountInfo) {
      accountInfo = await t212('/equity/account/info');
      data.settings.t212.currency = accountInfo.currencyCode;
      save();
    }
    const acct = accountInfo.currencyCode || 'EUR';
    const cash = await t212('/equity/account/cash');
    const portfolio = await t212('/equity/portfolio');
    const [instr, rates] = await Promise.all([getInstruments(), getRates()]);

    const positions = portfolio.map((p) => {
      const meta = instr[p.ticker] || {};
      const ccy = meta.currencyCode || acct;
      const value = convert(p.quantity * p.currentPrice, ccy, acct, rates);
      const ppl = (p.ppl || 0) + (p.fxPpl || 0);
      const short = meta.short || p.ticker.replace(/_.*$/, '');
      return {
        ticker: p.ticker,
        broker: 't212',
        isin: meta.isin || null,
        sector: sectorOf(p.ticker, short),
        dividend: dividendOf(p.ticker, short, meta.name),
        logo: tickerInfo(short).domain || tickerInfo(short).logo ? '/api/logo/' + encodeURIComponent(short) : null,
        alias: tickerInfo(short).alias || null,
        name: meta.name || p.ticker.replace(/_.*$/, ''),
        short: meta.short || p.ticker.replace(/_.*$/, ''),
        type: meta.type || '',
        quantity: p.quantity,
        averagePrice: p.averagePrice,
        currentPrice: p.currentPrice,
        priceCcy: ccy,
        value,                         // na moeda da conta
        ppl,                           // na moeda da conta
        pplPct: value != null && value - ppl > 0 ? (ppl / (value - ppl)) * 100 : null,
        since: p.initialFillDate,
      };
    }).sort((a, b) => (b.value || 0) - (a.value || 0));

    const value = {
      currency: acct,
      total: cash.total,
      free: cash.free,
      invested: cash.invested,
      ppl: cash.ppl,
      result: cash.result,
      pieCash: cash.pieCash,
      blocked: cash.blocked,
      totalEUR: convert(cash.total, acct, BASE_CCY, rates),
      freeEUR: convert(cash.free, acct, BASE_CCY, rates),
      positions,
      fetchedAt: new Date().toISOString(),
    };
    brokerCache = { at: Date.now(), value };
    return value;
  } catch (e) {
    if (brokerCache) return { ...brokerCache.value, stale: true, error: e.message };
    return { error: e.message };
  }
}

// ---------- Interactive Brokers (Flex, só leitura) ----------
// O relatório Flex é um extrato diário: preços do fecho anterior. Guardado em ibkr-cache.json durante 6 horas
// (a IBKR limita os pedidos e cada relatório demora uns segundos a ficar pronto).
const IBKR_FILE = path.join(DATA_DIR, 'ibkr-cache.json');
const IBKR_TTL = 6 * 3600_000;
// Sobe quando se passa a guardar mais do relatório, para o voltar a ler (a versão 1 não tinha histórico)
const IBKR_VERSION = 2;
let ibkrCache = null; // { v, at, keyId, value }
try { ibkrCache = JSON.parse(fs.readFileSync(IBKR_FILE, 'utf8')); } catch {}
let ibkrLoading = null; // { keyId, promise }
// Operações, dividendos e juros acumulados por conta. Não é cache: um relatório só cobre 365 dias,
// por isso este ficheiro fica mesmo quando a chave muda.
const ibkrHist = ibkrReport.openHistory(path.join(DATA_DIR, 'ibkr-historico.json'));
let ibkrHistErr = null; // { keyId, message }
const ymdIso = (s) => /^\d{8}/.test(s || '') ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : (s || '').slice(0, 10) || null;

function parseIbkr(xml, rates) {
  const attrs = (re) => [...xml.matchAll(re)].map((m) => xmlAttrs(m[0]));
  const stmt = attrs(/<FlexStatement\s[^>]*>/g)[0] || {};
  const info = attrs(/<AccountInformation\s[^>]*>/g)[0] || {};
  let pos = attrs(/<OpenPosition\s[^>]*>/g).filter((p) => p.assetCategory !== 'CASH');
  if (pos.some((p) => p.levelOfDetail)) pos = pos.filter((p) => !p.levelOfDetail || p.levelOfDetail === 'SUMMARY');
  // Moeda base da conta: a do AccountInformation, ou a de uma posição com câmbio 1
  const baseCcy = info.currency || (pos.find((p) => Number(p.fxRateToBase) === 1) || {}).currency || 'EUR';
  const toEUR = (n, ccy) => convert(n, ccy, BASE_CCY, rates);
  const positions = pos.map((p) => {
    const qty = Number(p.position) || 0, fx = Number(p.fxRateToBase) || 1, ccy = p.currency || baseCcy;
    const price = Number(p.markPrice) || 0, avg = Number(p.costBasisPrice) || null;
    const pnlLocal = p.fifoPnlUnrealized != null && p.fifoPnlUnrealized !== '' ? Number(p.fifoPnlUnrealized) : avg != null ? (price - avg) * qty : 0;
    const value = toEUR((Number(p.positionValue) || qty * price) * fx, baseCcy);
    const ppl = toEUR(pnlLocal * fx, baseCcy) || 0;
    const short = p.symbol || p.isin || '?';
    const type = p.assetCategory === 'STK' ? (/ETF/i.test(p.subCategory || '') ? 'ETF' : 'STOCK') : p.assetCategory === 'FUND' ? 'ETF' : p.assetCategory || '';
    return {
      ticker: 'ibkr:' + (p.conid || short),
      broker: 'ibkr',
      isin: p.isin || null,
      sector: sectorOf('ibkr:' + (p.conid || short), short),
      dividend: dividendOf(short, short, p.description),
      logo: tickerInfo(short).domain || tickerInfo(short).logo ? '/api/logo/' + encodeURIComponent(short) : null,
      alias: tickerInfo(short).alias || null,
      name: p.description || short,
      short,
      type,
      quantity: qty,
      averagePrice: avg,
      currentPrice: price,
      priceCcy: ccy,
      value,
      ppl,
      pplPct: value != null && value - ppl > 0 ? (ppl / (value - ppl)) * 100 : null,
      since: p.openDateTime || null,
    };
  }).sort((a, b) => (b.value || 0) - (a.value || 0));
  // Dinheiro por moeda (a IBKR pode ter euros e dólares ao mesmo tempo)
  const cashRows = attrs(/<CashReportCurrency\s[^>]*>/g);
  const cash = cashRows.filter((c) => c.currency && c.currency !== 'BASE_SUMMARY' && Math.abs(Number(c.endingCash) || 0) >= 0.005)
    .map((c) => ({ ccy: c.currency, amount: round(Number(c.endingCash)), eur: round(toEUR(Number(c.endingCash), c.currency) || 0) }));
  const baseSum = cashRows.find((c) => c.currency === 'BASE_SUMMARY');
  const freeEUR = cash.length ? cash.reduce((s, c) => s + c.eur, 0) : baseSum ? toEUR(Number(baseSum.endingCash), baseCcy) || 0 : 0;
  const posEUR = positions.reduce((s, p) => s + (p.value || 0), 0), ppl = positions.reduce((s, p) => s + (p.ppl || 0), 0);
  return {
    broker: 'ibkr',
    currency: BASE_CCY,
    total: round(posEUR + freeEUR), totalEUR: round(posEUR + freeEUR),
    free: round(freeEUR), freeEUR: round(freeEUR),
    invested: round(posEUR - ppl), ppl: round(ppl),
    cash,
    positions,
    statementDate: ymdIso(stmt.toDate || (pos[0] || {}).reportDate || stmt.whenGenerated),
    fxDate: fx.date || null, // dia dos câmbios do BCE usados para converter o dinheiro em dólares
    fetchedAt: new Date().toISOString(),
  };
}

// Depois de uma falha, espera 15 min antes de pedir outra vez (a IBKR limita os pedidos por minuto)
const IBKR_RETRY = 15 * 60_000;
const IBKR_MIN_AGE = 10 * 60_000; // um extrato mais novo do que isto não se volta a pedir, nem com "atualizar"
let ibkrErr = null; // { at, keyId, message }
const ibkrMine = (k) => (ibkrCache && ibkrCache.keyId === k.id ? ibkrCache.value : null);
const ibkrFailed = (k) => (ibkrErr && ibkrErr.keyId === k.id ? ibkrErr : null);
const ibkrFresh = (k, ms) => Boolean(ibkrMine(k)) && ibkrCache.v === IBKR_VERSION && Date.now() - ibkrCache.at < ms;
const ibkrWaiting = (k) => Boolean(ibkrFailed(k)) && Date.now() - ibkrErr.at < IBKR_RETRY;
// Extrato guardado marcado como antigo, ou só o erro quando ainda não há nenhum
function ibkrFallback(k) {
  const c = ibkrMine(k), e = ibkrFailed(k);
  return c ? { ...c, stale: true, ...(e ? { error: e.message } : {}) } : e ? { broker: 'ibkr', error: e.message } : null;
}
// Um pedido de cada vez: o relatório demora e a página pede o resumo várias vezes
function loadIbkr(k) {
  if (ibkrLoading?.keyId === k.id) return ibkrLoading.promise;
  const job = { keyId: k.id }, cred = { key: k.key, secret: k.secret };
  ibkrLoading = job;
  const current = () => ibkrLoading === job; // falso se a chave mudou a meio do pedido
  job.promise = (async () => {
    try {
      const xml = await ibkrFlex(cred);
      const value = parseIbkr(xml, await getRates());
      if (!current()) return value;
      // Um problema no histórico não esconde as posições
      try { ibkrHist.add(xml, k.id); ibkrHistErr = null; } catch (e) {
        console.warn('[IBKR] histórico:', e.message);
        ibkrHistErr = { keyId: k.id, message: `Não foi possível guardar o histórico da IBKR: ${e.message}` };
      }
      ibkrCache = { v: IBKR_VERSION, at: Date.now(), keyId: k.id, value };
      ibkrErr = null;
      try { fs.writeFileSync(IBKR_FILE, JSON.stringify(ibkrCache)); } catch {}
      return value;
    } catch (e) {
      if (!current()) return { broker: 'ibkr', error: e.message };
      ibkrErr = { at: Date.now(), keyId: k.id, message: e.message };
      return ibkrFallback(k);
    } finally { if (current()) ibkrLoading = null; }
  })();
  return job.promise;
}
async function getIbkr() {
  const k = activeKey('ibkr');
  if (!k) return null;
  if (ibkrFresh(k, IBKR_TTL)) return ibkrMine(k);
  if (ibkrWaiting(k)) return ibkrFallback(k);
  // Com um extrato antigo guardado, responde já com ele e atualiza em segundo plano
  const cached = ibkrMine(k), loading = loadIbkr(k);
  return cached || loading;
}

// Histórico da conta da chave ativa. `info` diz o que falta no relatório e o período coberto desde `since`.
async function ibkrHistory(force = false) {
  const k = activeKey('ibkr');
  if (!k) return null;
  const read = () => {
    try { return { h: ibkrHist.get(), error: null }; } catch (e) { return { h: null, error: `Não foi possível ler o histórico da IBKR: ${e.message}` }; }
  };
  const known = () => Boolean(read().h?.keys[k.id]);
  const maxAge = force ? IBKR_MIN_AGE : known() ? IBKR_TTL : IBKR_RETRY;
  if (!ibkrFresh(k, maxAge) && !ibkrWaiting(k)) {
    const loading = loadIbkr(k);
    if (force || !known()) await loading;
  }
  const { h, error } = read();
  const problem = ibkrFailed(k)?.message || (ibkrHistErr?.keyId === k.id ? ibkrHistErr.message : null) || error
    || (h.keys[k.id] ? null : 'O histórico da IBKR ainda não foi lido. Tenta daqui a uns minutos.');
  const rates = await getRates();
  const { noRate, ...items } = ibkrReport.items(h, k.id, rates);
  const rateError = noRate.size ? `Sem câmbio para converter ${[...noRate].join(', ')}: faltam movimentos da IBKR.` : null;
  return {
    at: ibkrMine(k) ? ibkrCache.at : null, items,
    info: (since, sections) => ({ ...ibkrReport.coverage(h, k.id, since, sections), error: problem || rateError }),
  };
}

// ---------- PPR / fundos: entregas + cotação ----------
// Um ativo com `movements` (entregas) e `unitPrice` (valor da UP) tem o valor calculado:
// unidades × cotação. Sem entregas, usa os campos manuais (value, contribYear, contribTotal).
function enrich(a) {
  const mv = Array.isArray(a.movements) ? a.movements : [];
  if (!mv.length) return { ...a, computed: false };
  const year = String(new Date().getFullYear());
  let units = 0, invested = 0;
  const byYear = {};
  for (const m of mv) {
    units += Number(m.units) || 0;
    invested += Number(m.amount) || 0;
    const y = m.date.slice(0, 4);
    byYear[y] = (byYear[y] || 0) + (Number(m.amount) || 0);
  }
  const price = Number(a.unitPrice) || null;
  return {
    ...a,
    computed: true,
    units,
    value: price ? round(units * price) : round(invested), // sem cotação, assume o valor investido
    noPrice: !price,
    contribTotal: round(invested),
    contribYear: round(byYear[year] || 0),
    contribByYear: mapRound(byYear),
    avgPrice: units ? invested / units : null,
  };
}
const enriched = () => data.assets.map(enrich);

// ---------- Resumo do património ----------
const LIABILITY = new Set(['divida']);

async function summary() {
  const [broker, ibkr, exchanges] = await Promise.all([getBroker(), getIbkr(), getExchanges()]);
  const byCat = {};
  let assetsTotal = 0, liabilities = 0;
  for (const a of enriched()) {
    const v = Number(a.value) || 0;
    if (LIABILITY.has(a.type)) liabilities += v;
    else { assetsTotal += v; byCat[a.type] = (byCat[a.type] || 0) + v; }
  }
  for (const b of [broker, ibkr]) {
    const ok = b && (!b.error || b.stale);
    const bEUR = ok ? b.totalEUR || 0 : 0;
    if (!bEUR) continue;
    // O dinheiro livre de cada corretora conta como "Dinheiro livre"; o resto como investimentos.
    const freeEUR = Math.min(bEUR, b.freeEUR || 0);
    if (freeEUR > 0) byCat.emergencia = (byCat.emergencia || 0) + freeEUR;
    // O investido divide-se pelo tipo de cada posição (ações, ETFs, …), ajustado para somar o total real.
    const investedEUR = bEUR - freeEUR;
    if (investedEUR > 0) {
      const rates = await getRates();
      const byType = {};
      for (const p of b.positions || []) {
        const cat = p.type === 'STOCK' ? 'acoes' : p.type === 'ETF' ? 'etf' : 'investimento';
        byType[cat] = (byType[cat] || 0) + (convert(p.value, b.currency, BASE_CCY, rates) || 0);
      }
      const sum = Object.values(byType).reduce((s, v) => s + v, 0);
      if (!sum) byType.investimento = investedEUR;
      for (const [k, v] of Object.entries(byType)) byCat[k] = (byCat[k] || 0) + (sum ? (v / sum) * investedEUR : v);
    }
    assetsTotal += bEUR;
  }
  for (const x of exchanges.filter(exchangeOk)) {
    const coins = x.totalEUR - x.freeEUR;
    if (coins) byCat.cripto = (byCat.cripto || 0) + coins;
    if (x.freeEUR) byCat.emergencia = (byCat.emergencia || 0) + x.freeEUR;
    assetsTotal += x.totalEUR;
  }
  const net = assetsTotal - liabilities;

  // Guarda uma fotografia diária (substitui a de hoje)
  const today = new Date().toISOString().slice(0, 10);
  const snap = { date: today, net: round(net), assets: round(assetsTotal), liabilities: round(liabilities), byCat: mapRound(byCat) };
  const last = data.history[data.history.length - 1];
  // Uma exchange ligada que ainda não se conseguiu ler faria o gráfico descer sem razão: hoje fica sem fotografia
  if (exchanges.every(exchangeOk)) {
    if (last && last.date === today) data.history[data.history.length - 1] = snap;
    else data.history.push(snap);
  }
  recordGoalHistory(); // e o valor de cada objetivo nesse dia
  save();

  return { currency: BASE_CCY, net, assetsTotal, liabilities, byCat, broker, ibkr, exchanges, history: data.history };
}
const round = (n) => Math.round(n * 100) / 100;
const mapRound = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)]));

function publicState() {
  const t = activeKey('trading212');
  return {
    // Aviso de que o ficheiro de dados estava danificado, até ser dispensado
    recovery: data.recovery ? { ...data.recovery, dataDir: DATA_DIR } : null,
    assets: enriched(),
    resources: data.resources,
    goals: data.goals,
    platforms: PLATFORMS,
    // Nunca enviar a chave/segredo completos para o browser: só os últimos 4 caracteres
    keys: data.keys.map((k) => ({ id: k.id, platform: k.platform, label: k.label, env: k.env, hint: '••••' + (k.key ? k.key.slice(-4) : k.hint || ''),
      hasSecret: k.key ? Boolean(k.secret) : Boolean(k.hasSecret), missing: !k.key, createdAt: k.createdAt, updatedAt: k.updatedAt, active: activeKey(k.platform)?.id === k.id,
      summary: k.summary || null,
      // O modelo local não tem segredos: o endereço e o nome do modelo podem ir para a página
      ...(k.platform === 'local' ? { baseUrl: k.key, model: k.secret } : {}) })),
    brokers: BROKERS,
    exchanges: EXCHANGES,
    aiProviders: AI_PROVIDERS,
    aiProvider: aiProvider(),
    secretStore: { kind: vault.kind, label: vault.label },
    settings: {
      birthYear: data.settings.birthYear,
      birthDate: data.settings.birthDate || null,
      tax: data.tax || {},
      t212: { env: t?.env || 'live', configured: Boolean(t), keyHint: t ? '••••' + t.key.slice(-4) : '', hasSecret: Boolean(t?.secret) },
    },
  };
}
// Um token novo pode ser de outra conta: o próximo relatório diz qual é. As linhas guardadas ficam.
function forgetIbkrAccount(keyId) {
  try { ibkrHist.forget(keyId); } catch (e) { console.warn('[IBKR] histórico:', e.message); }
}
function resetBroker() {
  accountInfo = null; brokerCache = null; instruments = null; hist = null;
  ibkrCache = null; ibkrErr = null; ibkrHistErr = null; ibkrLoading = null; try { fs.unlinkSync(IBKR_FILE); } catch {}
}

// Mudar a chave de uma exchange não mexe nas corretoras, nem o contrário
function resetPlatform(platform) {
  if (EXCHANGES.includes(platform)) exchangeStore.reset(platform);
  else resetBroker();
}

// ---------- Histórico da Trading 212: vendas, dividendos e juros (para estimar o IRS) ----------
// Precisa das permissões history:orders, history:dividends e history:transactions na chave (só leitura).
// Guardado em data/historico-cache.json durante 6 horas: os pedidos de histórico têm limite de 20 por minuto.
const HIST_FILE = path.join(DATA_DIR, 'historico-cache.json');
const HIST_KINDS = {
  orders: { path: '/equity/history/orders', scope: 'history:orders' },
  dividends: { path: '/equity/history/dividends', scope: 'history:dividends' },
  transactions: { path: '/equity/history/transactions', scope: 'history:transactions' },
};
let hist = null;
try { hist = JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')); } catch {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function t212AllPages(k, first) {
  const host = k.env === 'demo' ? 'https://demo.trading212.com' : 'https://live.trading212.com';
  const auth = k.secret ? 'Basic ' + Buffer.from(`${k.key}:${k.secret}`).toString('base64') : k.key;
  let next = `/api/v0${first}?limit=50`;
  const items = [];
  for (let page = 0; next && page < 400; page++) {
    const r = await fetch(host + next, { headers: { Authorization: auth } });
    if (r.status === 429) { // espera até o limite reabrir e repete a mesma página
      const reset = Number(r.headers.get('x-ratelimit-reset')) * 1000;
      await sleep(Math.min(65_000, Math.max(1500, reset ? reset - Date.now() + 500 : 5000)));
      page--; continue;
    }
    if (!r.ok) { const e = new Error(`Trading 212 ${first}: HTTP ${r.status}`); e.status = r.status; throw e; }
    const j = await r.json();
    items.push(...(j.items || []));
    next = j.nextPagePath || null; // já traz /api/v0 e o cursor
    if (next && Number(r.headers.get('x-ratelimit-remaining')) <= 1) await sleep(3200);
  }
  return items;
}

// Só guardamos o que interessa ao IRS (vendas com resultado, dividendos e juros)
// e à rentabilidade (depósitos, levantamentos e transferências)
const { INTEREST } = tax;
const CASH_FLOW = new Set(['DEPOSIT', 'WITHDRAW', 'TRANSFER']);
// Sobe quando o que se guarda do histórico muda, para o voltar a ler da Trading 212
const HIST_VERSION = 3;
// Compras e vendas: as vendas servem o IRS, ambas a comparação do dinheiro investido com um índice
const slimOrder = (x, rates) => {
  const w = x.fill.walletImpact || {};
  const qty = Math.abs(x.fill.quantity || 0), ccy = x.order.instrument?.currency || x.order.currency;
  let value = w.netValue != null ? Math.abs(w.netValue) : null, valueCcy = w.currency;
  if (value == null) {
    // Sem netValue: quantidade × preço na moeda do título, em euros se houver câmbio
    const eur = rates ? convert(qty * x.fill.price, ccy, BASE_CCY, rates) : null;
    [value, valueCcy] = eur != null ? [eur, BASE_CCY] : [qty * x.fill.price, ccy];
  }
  return {
    side: x.order.side, date: x.fill.filledAt, ticker: x.order.ticker, name: x.order.instrument?.name || x.order.ticker,
    qty, price: x.fill.price, ccy, value, valueCcy,
    pnl: w.realisedProfitLoss, pnlCcy: w.currency,
    fees: (w.taxes || []).filter((t) => t.currency === w.currency).reduce((s, t) => s + Math.abs(t.quantity || 0), 0),
  };
};
const slim = {
  orders: (list, rates) => list
    .filter((x) => (x.order?.side === 'SELL' || x.order?.side === 'BUY') && (x.fill?.type || 'TRADE') === 'TRADE' && x.fill?.filledAt
      && (x.order.side === 'BUY' || x.fill.walletImpact))
    .map((x) => slimOrder(x, rates)),
  dividends: (list) => list.map((d) => ({
    date: d.paidOn, ticker: d.ticker, name: d.instrument?.name || d.ticker, type: d.type,
    amount: d.amount, ccy: d.currency, amountEUR: d.amountInEuro, qty: d.quantity, grossPerShare: d.grossAmountPerShare,
    tickerCcy: d.tickerCurrency || d.instrument?.currency, isin: d.instrument?.isin,
  })),
  transactions: (list) => list
    .filter((t) => INTEREST.has(t.type) || CASH_FLOW.has(t.type))
    .map((t) => ({ date: t.dateTime, amount: t.amount, ccy: t.currency, type: t.type })),
};

let histLoading = null;
async function getHistory(force = false) {
  const k = activeKey('trading212');
  if (!k) return null;
  if (!force && hist && hist.v === HIST_VERSION && hist.keyId === k.id && Date.now() - hist.at < 6 * 3600_000) return hist;
  if (histLoading) return histLoading;
  histLoading = (async () => {
    const out = { v: HIST_VERSION, at: Date.now(), keyId: k.id, missing: [], errors: [] };
    const rates = await getRates().catch(() => null);
    for (const [kind, def] of Object.entries(HIST_KINDS)) {
      try { out[kind] = slim[kind](await t212AllPages(k, def.path), rates); }
      catch (e) {
        out[kind] = (hist && hist.keyId === k.id && hist[kind]) || [];
        // Caches antigas (versão 2) só tinham vendas, sem o campo side
        if (kind === 'orders') out[kind] = out[kind].map((o) => (o.side ? o : { ...o, side: 'SELL' }));
        if (e.status === 403) out.missing.push(def.scope); else out.errors.push(e.message);
      }
    }
    hist = out;
    try { fs.writeFileSync(HIST_FILE, JSON.stringify(out)); } catch {}
    return out;
  })().finally(() => { histLoading = null; });
  return histLoading;
}

const MONTHS_PT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

// Calendário de dividendos das duas corretoras: recebidos nos últimos 12 meses e esperados nos próximos 12
async function dividendsCalendar(force) {
  const [h, ib] = await Promise.all([getHistory(force), ibkrHistory(force)]);
  if (!h && !ib) return { configured: false };
  const [broker, ibPos] = await Promise.all([h ? getBroker() : null, ib ? getIbkr() : null]);
  const ibkr = ib ? ib.info(new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10), ['cash']) : null;
  const errors = [];
  if (h && !brokerOk(broker)) errors.push(broker?.error || 'Sem dados da conta.');
  if (ib && !brokerOk(ibPos)) errors.push(ibPos?.error || ibkr.error || 'Sem dados da IBKR.');
  // Uma corretora com problemas não esconde a outra
  const ibPaid = ib ? ib.items.dividends.filter((d) => !d.correction) : [];
  if (!brokerOk(broker) && !brokerOk(ibPos) && !ibPaid.length) return { configured: true, error: errors[0], ibkr };

  const [instr, rates] = await Promise.all([h ? getInstruments() : {}, getRates()]);
  const missing = h ? h.missing.filter((m) => m === 'history:dividends') : [];
  const today = new Date().toISOString().slice(0, 10);
  const cur = today.slice(0, 7);
  const ibHeld = brokerOk(ibPos) ? ibPos.positions : [];
  const positions = [...(brokerOk(broker) ? broker.positions : []), ...ibHeld];
  const held = new Map(positions.map((p) => [p.ticker, p]));
  const label = (x) => {
    const p = held.get(x.ticker), meta = instr[x.ticker] || {};
    return { short: p?.short || meta.short || x.rawShort || x.ticker.replace(/_.*$/, ''), name: p?.name || meta.name || x.rawName || x.ticker.replace(/_.*$/, '') };
  };

  const paid = (!h || missing.length ? [] : h.dividends).filter((d) => d.date).map((d) => {
    const e = tax.t212Dividend(d, instr, rates);
    return { date: d.date.slice(0, 10), ticker: d.ticker, rawName: d.name, net: e.netEUR, gross: e.grossEUR, withheld: e.withheld, qty: d.qty };
  });
  for (const d of ibPaid) {
    // O relatório pode não trazer o conid nas duas secções: liga o pagamento à posição também pelo ISIN ou símbolo
    const p = ibHeld.find((x) => ibkrReport.sameSecurity(d, { conid: /^ibkr:(\d+)$/.exec(x.ticker)?.[1], isin: x.isin, symbol: x.short }));
    paid.push({ date: d.date, ticker: p?.ticker || d.ticker, rawShort: d.short, rawName: d.name, net: d.netEUR, gross: d.grossEUR, withheld: d.withheld, qty: d.qty });
  }
  const item = (x) => ({ broker: x.ticker.startsWith('ibkr:') ? 'ibkr' : 't212', ticker: x.ticker, ...label(x),
    net: x.net == null ? null : round(x.net), gross: x.gross == null ? null : round(x.gross), withheld: x.withheld == null ? null : round(x.withheld) });

  const holdings = positions.map((p) => ({ ticker: p.ticker, quantity: p.quantity,
    months: String(p.dividend?.months || '').split('·').map((m) => MONTHS_PT.indexOf(m.trim().slice(0, 3))).filter((i) => i >= 0) }));
  const estimates = calc.estimateDividends(paid, holdings, today);

  const sum = (arr) => round(arr.reduce((s, x) => s + (x.net || 0), 0));
  const past = Array.from({ length: 12 }, (_, i) => {
    const ym = calc.ymShift(cur, i - 12);
    const items = paid.filter((d) => d.date.startsWith(ym)).sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({ date: d.date, ...item(d) }));
    return { ym, net: sum(items), items };
  });
  const next = Array.from({ length: 12 }, (_, i) => {
    const ym = calc.ymShift(cur, i);
    const got = i ? [] : paid.filter((d) => d.date.startsWith(ym)).sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({ date: d.date, ...item(d), estimated: false }));
    const est = estimates.filter((e) => e.ym === ym).map((e) => ({ ...item(e), estimated: true }));
    return { ym, received: sum(got), expected: sum(est), items: [...got, ...est] };
  });
  const allEst = next.flatMap((m) => m.items.filter((x) => x.estimated).map((x) => ({ ym: m.ym, ...x })));

  return {
    configured: true, missing, errors, ibkr, fetchedAt: h ? h.at : ib.at,
    received12: round(past.reduce((s, m) => s + m.net, 0) + next[0].received),
    expected12: sum(allEst),
    unknownCount: allEst.filter((x) => x.net == null).length,
    past, next,
    upcoming: allEst.slice(0, 3),
  };
}

// Estimativa do IRS dos investimentos num ano (anexo J, taxa autónoma de 28%)
async function taxEstimate(year, force) {
  const [h, ib] = await Promise.all([getHistory(force), ibkrHistory(force)]);
  if (!h && !ib) return { configured: false };
  const sources = [];
  if (h) sources.push(tax.t212Items(h, await getInstruments(), await getRates()));
  if (ib) sources.push(ib.items);
  return {
    configured: true, year, t212: Boolean(h), ibkr: ib ? ib.info(`${year}-01-01`) : null,
    fetchedAt: h ? h.at : ib.at, missing: h ? h.missing : [], errors: h ? h.errors : [],
    ...tax.estimate(year, sources),
  };
}

// ---------- Rentabilidade real: quanto puseste vs. quanto vale, e o mesmo dinheiro num índice ----------
// Índices de comparação: ETFs de acumulação cotados em euros na Xetra (sem câmbio nem dividendos a reinvestir).
const BENCHMARKS = {
  world: { symbol: 'VWCE.DE', name: 'Mundo (VWCE)' },
  sp500: { symbol: 'SXR8.DE', name: 'S&P 500 (SXR8)' },
};
// Cotações diárias da Yahoo Finance: só o símbolo público do ETF sai do PC. Guardadas 12 horas.
const BENCH_FILE = path.join(DATA_DIR, 'indices-cache.json');
let benchCache = {};
try { benchCache = JSON.parse(fs.readFileSync(BENCH_FILE, 'utf8')); } catch {}
async function benchPrices(symbol) {
  const c = benchCache[symbol];
  if (c && Date.now() - c.at < 12 * 3600_000) return c.prices;
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=max&interval=1d`,
      { headers: { 'User-Agent': 'Mozilla/5.0 (Moneta)' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const res = (await r.json()).chart?.result?.[0];
    const ts = res?.timestamp || [], q = res?.indicators?.adjclose?.[0]?.adjclose || res?.indicators?.quote?.[0]?.close || [];
    const prices = ts.map((t, i) => ({ date: new Date(t * 1000).toISOString().slice(0, 10), close: q[i] })).filter((p) => p.close > 0);
    if (!prices.length) throw new Error('sem cotações');
    benchCache[symbol] = { at: Date.now(), prices };
    try { fs.writeFileSync(BENCH_FILE, JSON.stringify(benchCache)); } catch {}
    return prices;
  } catch (e) {
    console.warn('[índices] falhou:', symbol, e.message);
    return c ? c.prices : null; // cotações antigas são melhores do que nenhumas
  }
}

async function returnsEstimate(benchId, force) {
  const h = await getHistory(force);
  if (!h) return { configured: false };
  if (h.missing.includes('history:transactions')) return { configured: true, missing: ['history:transactions'] };
  const broker = await getBroker();
  if (!brokerOk(broker)) return { configured: true, error: broker?.error || 'Sem dados da conta.' };
  const rates = await getRates(), acct = broker.currency || 'EUR';
  const toEUR = (v, c) => convert(v, c || acct, BASE_CCY, rates) ?? v;
  // Depósitos positivos, levantamentos negativos; transferências entre contas trazem o sinal
  const moves = h.transactions.filter((t) => CASH_FLOW.has(t.type) && t.date && t.amount).map((t) => {
    const a = Math.abs(toEUR(t.amount, t.ccy));
    return { date: t.date.slice(0, 10), amount: t.type === 'DEPOSIT' ? a : t.type === 'WITHDRAW' ? -a : Math.sign(t.amount) * a };
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (!moves.length) return { configured: true, empty: true };
  const today = new Date().toISOString().slice(0, 10);
  const value = broker.totalEUR;
  const deposited = moves.filter((m) => m.amount > 0).reduce((s, m) => s + m.amount, 0);
  const withdrawn = -moves.filter((m) => m.amount < 0).reduce((s, m) => s + m.amount, 0);
  const netIn = deposited - withdrawn;
  const days = Math.round((Date.parse(today) - Date.parse(moves[0].date)) / 86_400_000);
  // TIR na ótica do investidor: o dinheiro que entra na conta sai do teu bolso (negativo)
  const irr = calc.xirr([...moves.map((m) => ({ date: m.date, amount: -m.amount })), { date: today, amount: value }]);

  const bench = BENCHMARKS[benchId] ? benchId : 'world';
  const prices = await benchPrices(BENCHMARKS[bench].symbol);
  const bv = prices ? calc.benchmarkValue(moves, prices) : null;
  const bIrr = bv ? calc.xirr([...moves.map((m) => ({ date: m.date, amount: -m.amount })), { date: today, amount: bv.value }]) : null;

  // Só o dinheiro investido: as compras feitas vs. os mesmos euros no índice nos mesmos dias (sem o dinheiro parado)
  let invested = null;
  if (h.missing.includes('history:orders')) invested = { missing: ['history:orders'] };
  else {
    const trades = (h.orders || []).filter((o) => o.date && o.value && (o.side === 'BUY' || o.side === 'SELL'))
      .map((o) => ({ date: o.date.slice(0, 10), side: o.side, eur: Math.abs(toEUR(o.value, o.valueCcy)) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const buys = trades.filter((t) => t.side === 'BUY');
    if (buys.length) {
      const since = buys[0].date;
      const bought = buys.reduce((s, t) => s + t.eur, 0);
      const sold = trades.filter((t) => t.side === 'SELL').reduce((s, t) => s + t.eur, 0);
      const divs = h.dividends.filter((d) => d.date && d.date.slice(0, 10) >= since)
        .map((d) => ({ date: d.date.slice(0, 10), amount: d.amountEUR ?? toEUR(d.amount, d.ccy) ?? 0 }));
      const dividends = divs.reduce((s, d) => s + d.amount, 0);
      const positionsValue = broker.positions.reduce((s, p) => s + (toEUR(p.value || 0, acct) || 0), 0);
      const tradeFlows = trades.map((t) => ({ date: t.date, amount: t.side === 'BUY' ? -t.eur : t.eur }));
      const iIrr = calc.xirr([...tradeFlows, ...divs, { date: today, amount: positionsValue }]);
      // Do lado do índice os dividendos não entram: os ETFs de acumulação já os reinvestem
      const ibv = prices ? calc.benchmarkValue(trades.map((t) => ({ date: t.date, amount: t.side === 'BUY' ? t.eur : -t.eur })), prices) : null;
      invested = {
        since, count: trades.length, bought: round(bought), sold: round(sold), dividends: round(dividends),
        positionsValue: round(positionsValue), gain: round(positionsValue + sold + dividends - bought), irr: iIrr,
        benchmark: ibv
          ? { value: ibv.value, gain: round(ibv.value + sold - bought), irr: calc.xirr([...tradeFlows, { date: today, amount: ibv.value }]) }
          : { error: 'Não foi possível ler as cotações do índice.' },
      };
    }
  }

  return {
    configured: true, fetchedAt: h.at, since: moves[0].date, days, count: moves.length,
    deposited: round(deposited), withdrawn: round(withdrawn), netIn: round(netIn), value: round(value),
    gain: round(value - netIn), irr,
    benchmark: {
      id: bench, name: BENCHMARKS[bench].name, options: Object.entries(BENCHMARKS).map(([id, b]) => ({ id, name: b.name })),
      ...(bv ? { value: bv.value, gain: round(bv.value - netIn), irr: bIrr, priceDate: bv.priceDate, startsLate: bv.startsLate } : { error: 'Não foi possível ler as cotações do índice.' }),
    },
    invested,
  };
}

// ---------- Assistente financeiro (Claude, via SDK oficial da Anthropic) ----------
// A chave fica na lista de chaves (plataforma "anthropic"). Os dados enviados ao modelo são um
// resumo do património e resultados de ferramentas construídos aqui: nunca as chaves API.
let AnthropicSDK = null;
async function assistantClient() {
  const k = activeKey('anthropic');
  if (!k) return null;
  AnthropicSDK ||= (await import('@anthropic-ai/sdk')).default;
  return new AnthropicSDK({ apiKey: k.key });
}

const ASSISTANT_SYSTEM = `És o assistente financeiro pessoal do utilizador, dentro da app "Moneta", que ele próprio usa para acompanhar o seu dinheiro.

Quem é o utilizador: vive em Portugal (residente fiscal português), escreve em português de Portugal. Responde sempre em português de Portugal (não do Brasil), de forma direta, calorosa e concisa.

Ferramentas:
- O bloco "Resumo atual" tem os totais (património líquido, ativos, passivos, distribuição). Se a pergunta se responde só com ele, responde logo, sem chamar ferramentas. Para detalhes (posições, histórico, dividendos, PPR, impostos de um ano) usa as ferramentas de leitura antes de responder; não inventes valores.
- Para contas de impostos sobre dividendos, dedução do PPR ou projeções de crescimento usa sempre as ferramentas de cálculo (calc_dividend_tax, calc_ppr_deduction_left, project_growth) em vez de fazer as contas de cabeça.
- Pede só os dados de que precisas; não chames a mesma ferramenta duas vezes com os mesmos argumentos.

Como responder:
- Responde com números concretos (formato português: 1.234,56 €).
- Se faltar um dado para responder bem, diz qual e onde se preenche na app (Definições, Poupança, Impostos…).
- Parágrafos curtos; listas quando ajudam. Evita tabelas grandes. Não repitas os dados todos: usa só os relevantes. Não uses travessões (o carácter —); usa vírgulas, dois pontos ou parênteses.
- Cripto: os saldos da Binance e da Kraken contam no património, mas as vendas de cripto não entram na estimativa de impostos da app, e a app não sabe o lucro nem a rentabilidade delas. Se a pergunta tocar nisso, avisa.
- A app é só de leitura: não executas ordens nem alteras dados. Se for útil, diz o que o utilizador pode fazer na app.

Contexto fiscal português que deves ter presente (confirma sempre no Portal das Finanças quando o assunto é decisivo):
- Juros, dividendos e mais-valias obtidos através de corretora estrangeira: declarados no anexo J; taxa autónoma de 28%, ou opção pelo englobamento.
- PPR: dedução à coleta de 20% das entregas do ano, até 400 € (menos de 35 anos a 1 de janeiro), 350 € (35 a 50) ou 300 € (mais de 50); conta para o limite global de deduções; resgates fora das condições legais obrigam a devolver o benefício.
- Crédito à habitação: garantia pública para jovens até aos 35 anos e isenções de IMT/Imposto do Selo na primeira habitação própria e permanente, dentro de limites que mudam todos os anos.

Limites: não és consultor financeiro certificado. Explica opções, riscos, cenários e contas, mas não dês ordens de compra ou venda de títulos concretos nem garantias de rentabilidade. Em decisões grandes (crédito, impostos complexos, vender posições), sugere confirmar com o banco ou um contabilista.`;

const fmt = (n) => n == null || isNaN(n) ? '–' : new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' }).format(n);
function ageOnJan1(year) {
  const bd = data.settings.birthDate, by = data.settings.birthYear;
  if (bd) return year - Number(bd.slice(0, 4)) - (bd.slice(5) === '01-01' ? 0 : 1);
  return by ? year - by - 1 : null;
}
function exchangeLine(x) {
  if (!exchangeOk(x)) return `${x.name}: ligada, mas fora dos totais porque não foi possível ler os saldos. ${x.error}`;
  const notes = [x.stale && `última leitura a ${x.at.slice(0, 16).replace('T', ' ')} UTC`, x.unpriced.length && `${x.unpriced.length} ativo(s) sem preço, fora do total`,
    x.missing.length && `por ler: ${x.missing.join(', ')}`].filter(Boolean);
  return [`${x.name} (já incluída nos totais): ${fmt(x.totalEUR)}, dos quais ${fmt(x.freeEUR)} em dinheiro`, ...notes].join('; ');
}
async function financialSummary() {
  const s = await summary();
  const year = new Date().getFullYear();
  const age = ageOnJan1(year);
  return [
    `Data de hoje: ${new Date().toISOString().slice(0, 10)}`,
    `Idade a 1 de janeiro de ${year}: ${age ?? 'desconhecida'}${data.settings.birthDate || age == null ? '' : ' (só se conhece o ano de nascimento)'}`,
    `Património líquido: ${fmt(s.net)} (ativos ${fmt(s.assetsTotal)}, passivos ${fmt(s.liabilities)})`,
    'Distribuição: ' + (Object.entries(s.byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${fmt(v)} (${(v / s.assetsTotal * 100).toFixed(1)}%)`).join('; ') || 'sem ativos'),
    ...s.exchanges.map(exchangeLine),
  ].join('\n');
}

// ---------- Ferramentas do assistente (só leitura e cálculo) ----------
const currentYear = () => new Date().getFullYear();
const brokerOk = (b) => b && b.positions && (!b.error || b.stale);
const BROKER_NAMES = ['Trading 212', 'Interactive Brokers'];
const r2 = (n) => (n == null || isNaN(n) ? null : round(n));
const yearArg = (y) => {
  const n = y == null ? currentYear() : Number(y);
  if (!Number.isInteger(n) || n < 2000 || n > 2100) throw new Error('ano inválido');
  return n;
};
function pprContribs(year) {
  return enriched().filter((a) => a.type === 'ppr')
    .reduce((s, a) => s + (a.computed ? a.contribByYear[year] || 0 : year === currentYear() ? Number(a.contribYear) || 0 : 0), 0);
}
// O que cada corretora não conseguiu dar para o IRS, em palavras que o modelo entende
function taxCoverage(e) {
  const names = { trades: 'vendas', cash: 'dividendos e juros' };
  return {
    trading212: e.t212 ? { missingPermissions: e.missing, errors: e.errors } : { connected: false },
    interactiveBrokers: e.ibkr ? { missing: e.ibkr.missing.map((m) => names[m]), from: e.ibkr.from, to: e.ibkr.to, partialYear: e.ibkr.partial, error: e.ibkr.error } : { connected: false },
  };
}
function brokerPositions(s) {
  return [s.broker, s.ibkr].flatMap((b, i) => brokerOk(b) ? b.positions.map((p) => ({ p, b, broker: BROKER_NAMES[i] })) : []);
}

const ASSISTANT_TOOLS = [
  {
    name: 'get_overview',
    description: 'Totais do património, distribuição por categoria, resumo de cada corretora e de cada exchange de cripto ligada (Binance, Kraken) e lista dos ativos e passivos manuais.',
    schema: { type: 'object', properties: {} },
    async run() {
      const s = await summary();
      return {
        net: r2(s.net), assets: r2(s.assetsTotal), liabilities: r2(s.liabilities), byCat: mapRound(s.byCat),
        brokers: [s.broker, s.ibkr].map((b, i) => brokerOk(b) ? {
          name: BROKER_NAMES[i], stale: Boolean(b.stale), totalEUR: r2(b.totalEUR), invested: r2(b.invested), openPnl: r2(b.ppl),
          realisedResult: r2(b.result), free: r2(b.free), positions: b.positions.length,
        } : { name: BROKER_NAMES[i], connected: false }),
        exchanges: s.exchanges.map((x) => exchangeOk(x) ? {
          name: x.name, stale: Boolean(x.stale), at: x.at, totalEUR: r2(x.totalEUR), crypto: r2(x.totalEUR - x.freeEUR), free: r2(x.freeEUR),
          assets: x.items.length, unpriced: x.unpriced, notRead: x.missing,
        } : { name: x.name, error: x.error, includedInTotals: false }),
        manual: enriched().filter((a) => a.type !== 'ppr').map((a) => ({ type: a.type, name: a.name, entity: a.entity || null, value: r2(Number(a.value)), rate: a.rate ?? null })),
      };
    },
  },
  {
    name: 'get_positions',
    description: 'Posições nas corretoras (Trading 212 e Interactive Brokers) e criptomoedas na Binance e na Kraken (tipo CRIPTO, sem lucro conhecido). Filtros opcionais por tipo (STOCK, ETF, CRIPTO), setor ou ticker. "unpriced" são ativos sem preço, fora dos totais; "failed" são exchanges que não se conseguiram ler.',
    schema: { type: 'object', properties: {
      type: { type: 'string', description: 'STOCK, ETF ou CRIPTO' },
      sector: { type: 'string', description: 'Setor, por exemplo Tecnologia' },
      ticker: { type: 'string', description: 'Ticker curto, por exemplo AAPL' },
    } },
    async run({ type, sector, ticker } = {}) {
      const eq = (a, b) => !b || String(a || '').toLowerCase() === String(b).toLowerCase();
      const s = await summary(), read = s.exchanges.filter(exchangeOk);
      const wanted = (asset) => eq('CRIPTO', type) && !sector && eq(asset, ticker);
      const coins = read.flatMap((x) => x.items.filter((i) => i.kind === 'cripto' && wanted(i.asset)).map((i) => ({ broker: x.name, ticker: i.asset, name: i.asset,
        type: 'CRIPTO', sector: null, value: r2(i.value), currency: BASE_CCY, pnl: null, pnlPct: null, quantity: i.qty, inEarn: i.earnQty })));
      const unpriced = read.flatMap((x) => x.unpriced.filter((u) => wanted(u.asset)).map((u) => ({ broker: x.name, ticker: u.asset, quantity: u.qty })));
      const failed = s.exchanges.filter((x) => !exchangeOk(x)).map((x) => ({ broker: x.name, error: x.error }));
      const list = brokerPositions(s)
        .filter(({ p }) => eq(p.type, type) && eq(p.sector, sector) && (eq(p.short, ticker) || eq(p.ticker, ticker)))
        .map(({ p, b, broker }) => ({ broker, ticker: p.short, name: p.name, type: p.type, sector: p.sector || null,
          value: r2(p.value), currency: b.currency, pnl: r2(p.ppl), pnlPct: p.pplPct != null ? round(p.pplPct) : null }))
        .concat(coins)
        .sort((a, b) => (b.value || 0) - (a.value || 0));
      return { count: list.length, positions: list, ...(unpriced.length ? { unpriced } : {}), ...(failed.length ? { failed } : {}) };
    },
  },
  {
    name: 'get_history',
    description: 'Evolução do património líquido num período (registos diários guardados pela app).',
    schema: { type: 'object', properties: { period: { type: 'string', description: 'Por exemplo 1m, 3m, 6m, 1y, 5y ou all' } }, required: ['period'] },
    async run({ period = 'all' } = {}) {
      const p = String(period).trim().toLowerCase();
      const m = /^(\d+)([dmy])$/.exec(p);
      if (!m && p !== 'all') throw new Error('período inválido (usa 3m, 1y ou all)');
      let from = '';
      if (m) {
        const d = new Date(), n = Number(m[1]);
        if (m[2] === 'd') d.setDate(d.getDate() - n); else if (m[2] === 'm') d.setMonth(d.getMonth() - n); else d.setFullYear(d.getFullYear() - n);
        from = d.toISOString().slice(0, 10);
      }
      const h = data.history.filter((x) => x.date >= from);
      const step = Math.max(1, Math.ceil(h.length / 60));
      const points = h.filter((_, i) => i % step === 0 || i === h.length - 1).map((x) => ({ date: x.date, net: x.net }));
      const first = h[0], last = h[h.length - 1];
      return { period: p, count: h.length, change: first ? round(last.net - first.net) : null,
        changePct: first && first.net ? round((last.net / first.net - 1) * 100) : null, points };
    },
  },
  {
    name: 'get_dividends',
    description: 'Dividendos: estado de cada posição (paga, acumula, não paga), frequência e meses habituais, e os dividendos recebidos e retidos no ano: lidos das corretoras (Trading 212 e Interactive Brokers) e introduzidos à mão. Vê "coverage" para saber se falta algum período ou dado.',
    schema: { type: 'object', properties: { year: { type: 'integer' } } },
    async run({ year } = {}) {
      const y = yearArg(year);
      const positions = brokerPositions(await summary()).map(({ p, broker }) => {
        const d = p.dividend || {};
        return { broker, ticker: p.short, name: p.name, value: r2(p.value), status: d.status || 'desconhecido', freq: d.freq || null, months: d.months || null };
      });
      const t = (data.tax || {})[y] || {};
      let brokers;
      try {
        const e = await taxEstimate(y, false);
        brokers = e.configured ? { count: e.dividends.count, gross: r2(e.dividends.gross), net: r2(e.dividends.net), withheld: r2(e.dividends.withheld), coverage: taxCoverage(e) } : { configured: false };
      } catch (err) { brokers = { error: err.message }; }
      return { year: y, positions, received: { brokers, manual: { gross: t.dividendsGross ?? 0, withheldAbroad: t.dividendsWithheld ?? 0 } } };
    },
  },
  {
    name: 'get_ppr',
    description: 'Cada PPR: valor, total entregue, entregas por ano, unidades de participação e cotação.',
    schema: { type: 'object', properties: {} },
    async run() {
      const y = currentYear();
      return { pprs: enriched().filter((a) => a.type === 'ppr').map((a) => ({
        name: a.name, entity: a.entity || null, fundClass: a.fundClass || null, value: r2(Number(a.value)), contribTotal: r2(Number(a.contribTotal)),
        contribByYear: a.computed ? a.contribByYear : { [y]: Number(a.contribYear) || 0 },
        units: a.computed ? Number(a.units.toFixed(4)) : null, unitPrice: a.unitPrice ?? null, unitPriceDate: a.unitPriceDate ?? null,
        manual: !a.computed,
      })) };
    },
  },
  {
    name: 'get_tax_year',
    description: 'Impostos dos investimentos num ano: vendas (mais e menos-valias), dividendos e juros somados da Trading 212 e da Interactive Brokers, mais os valores introduzidos à mão na página Impostos e as entregas para PPR. "coverage" diz o que cada corretora não deu: um dado em falta não é zero, e a IBKR pode cobrir só parte do ano (avisa o utilizador). O imposto retido nos juros não é descontado na estimativa. As vendas de cripto (Binance, Kraken) não estão incluídas.',
    schema: { type: 'object', properties: { year: { type: 'integer' } } },
    async run({ year } = {}) {
      const y = yearArg(year);
      const t = (data.tax || {})[y] || {};
      const manual = { interestRate: t.interestRate ?? 2.5, interestReceived: t.interestReceived ?? 0, dividendsGross: t.dividendsGross ?? 0, dividendsWithheld: t.dividendsWithheld ?? 0,
        gains: t.gains ?? 0, losses: t.losses ?? 0 };
      let brokers;
      try {
        const e = await taxEstimate(y, false);
        brokers = !e.configured ? { configured: false } : {
          coverage: taxCoverage(e),
          sales: { count: e.sales.count, gains: r2(e.sales.gains), losses: r2(e.sales.losses), net: r2(e.sales.net), fees: r2(e.sales.fees), tax: r2(e.sales.tax),
            recent: e.sales.list.slice(0, 10).map((x) => ({ ...x, pnl: r2(x.pnl) })) },
          dividends: { count: e.dividends.count, gross: r2(e.dividends.gross), net: r2(e.dividends.net), withheld: r2(e.dividends.withheld),
            credit: r2(e.dividends.credit), tax: r2(e.dividends.tax), ptGross: r2(e.dividends.ptGross) },
          interest: { received: r2(e.interest.received), tax: r2(e.interest.tax), withheld: r2(e.interest.withheld) },
        };
      } catch (err) { brokers = { error: err.message }; }
      return { year: y, manual, brokers, cryptoSalesIncluded: false, pprContributions: round(pprContribs(y)) };
    },
  },
  {
    name: 'calc_dividend_tax',
    description: 'Calcula o imposto português sobre dividendos estrangeiros à taxa autónoma de 28%, com crédito por dupla tributação limitado ao imposto português.',
    schema: { type: 'object', properties: {
      gross: { type: 'number', description: 'Dividendos brutos em euros' },
      withheldAbroad: { type: 'number', description: 'Imposto retido no estrangeiro em euros' },
      year: { type: 'integer' },
    }, required: ['gross'] },
    run: (a) => calc.dividendTax(a),
  },
  {
    name: 'calc_ppr_deduction_left',
    description: 'Dedução do PPR no IRS de um ano: 20% das entregas, limite pela idade a 1 de janeiro, quanto falta deduzir e quanto falta entregar.',
    schema: { type: 'object', properties: { year: { type: 'integer' } } },
    run({ year } = {}) {
      const y = yearArg(year);
      return calc.pprDeductionLeft({ contributions: pprContribs(y), age: ageOnJan1(y), year: y });
    },
  },
  {
    name: 'project_growth',
    description: 'Projeção de crescimento com capitalização mensal: valor final, total entregue, ganhos e um ponto por ano. Para "quanto vou ter daqui a N anos", usa como initial o património líquido atual (do Resumo atual ou de get_overview) ou o valor da parte em causa (carteira, PPR).',
    schema: { type: 'object', properties: {
      initial: { type: 'number', description: 'Valor inicial em euros' },
      monthly: { type: 'number', description: 'Entrega mensal em euros' },
      annualRatePct: { type: 'number', description: 'Rentabilidade anual em %' },
      years: { type: 'number', description: 'Número de anos (1 a 80)' },
    }, required: ['initial', 'monthly', 'annualRatePct', 'years'] },
    run: (a) => calc.projectGrowth(a),
  },
];
const TOOL_BY_NAME = Object.fromEntries(ASSISTANT_TOOLS.map((t) => [t.name, t]));
const TOOL_NAMES = new Set(Object.keys(TOOL_BY_NAME));
const MAX_TOOL_ROUNDS = 8;

async function runTool(name, input) {
  const tool = TOOL_BY_NAME[name];
  if (!tool) return { error: true, result: { error: `ferramenta desconhecida: ${name}` } };
  try { return { error: false, result: await tool.run(input && typeof input === 'object' ? input : {}) }; }
  catch (e) { return { error: true, result: { error: e.message } }; }
}

function cleanChat(msgs) {
  if (!Array.isArray(msgs) || !msgs.length || msgs.length > 40) throw new Error('conversa inválida');
  const out = msgs.map((m) => {
    if (!['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim()) throw new Error('mensagem inválida');
    return { role: m.role, content: m.content.slice(0, 8000) };
  });
  if (out[0].role !== 'user' || out[out.length - 1].role !== 'user') throw new Error('a conversa tem de começar e acabar no utilizador');
  return out;
}

// Ciclo do agente: pede ao modelo, corre as ferramentas que ele chamar, junta os resultados e repete.
// Cada fornecedor tem um adaptador com round(out, allowTools) e addResults(results).
async function agentLoop(adapter, out) {
  const usage = { input: 0, output: 0, cacheRead: 0 };
  for (let i = 0; ; i++) {
    const r = await adapter.round(out, i < MAX_TOOL_ROUNDS);
    for (const k of Object.keys(usage)) usage[k] += r.usage[k] || 0;
    if (r.finish === 'refusal') out({ t: 'error', m: adapter.refusal });
    else if (r.finish === 'max_tokens') out({ t: 'note', m: 'A resposta foi cortada por ser demasiado longa.' });
    if (!r.calls.length) break;
    if (i >= MAX_TOOL_ROUNDS) { out({ t: 'note', m: 'O assistente parou depois de demasiadas consultas aos dados.' }); break; }
    const results = [];
    for (const c of r.calls) {
      out({ t: 'tool', name: c.name });
      results.push({ ...c, ...(await runTool(c.name, c.input)) });
    }
    adapter.addResults(results);
  }
  out({ t: 'done', usage });
}

function anthropicAdapter(client, messages, system, onStream) {
  const tools = ASSISTANT_TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema }));
  const msgs = [...messages];
  return {
    refusal: 'O modelo não respondeu a este pedido por razões de segurança.',
    async round(out, allowTools) {
      const stream = client.beta.messages.stream({
        model: 'claude-opus-5-5',
        max_tokens: 64000,
        output_config: { effort: 'medium' },
        // Se o modelo recusar por segurança, a API tenta automaticamente outro modelo
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        cache_control: { type: 'ephemeral' },
        system,
        tools,
        tool_choice: { type: allowTools ? 'auto' : 'none' },
        messages: msgs,
      });
      onStream(stream);
      for await (const ev of stream) {
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') out({ t: 'text', d: ev.delta.text });
      }
      const final = await stream.finalMessage();
      const calls = final.stop_reason === 'tool_use'
        ? final.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input })) : [];
      if (calls.length) msgs.push({ role: 'assistant', content: final.content });
      return {
        calls,
        finish: final.stop_reason === 'refusal' ? 'refusal' : final.stop_reason === 'max_tokens' ? 'max_tokens' : null,
        usage: { input: final.usage.input_tokens, output: final.usage.output_tokens, cacheRead: final.usage.cache_read_input_tokens || 0 },
      };
    },
    addResults(results) {
      msgs.push({ role: 'user', content: results.map((r) => ({
        type: 'tool_result', tool_use_id: r.id, content: JSON.stringify(r.result), ...(r.error ? { is_error: true } : {}),
      })) });
    },
  };
}

async function assistantChat(req, res) {
  let messages;
  try { messages = cleanChat((await readBody(req)).messages); } catch (e) { return send(res, 400, { error: e.message }); }
  const provider = aiProvider();
  if (!provider) return send(res, 400, { error: 'Falta uma chave para o assistente (Definições → Ligações → Assistente).' });
  if (provider === 'gemini') return geminiChat(messages, res);
  if (provider === 'local') return localChat(messages, res);
  const client = await assistantClient();

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const out = (o) => { if (!res.writableEnded) res.write(JSON.stringify(o) + '\n'); };
  let stream = null;
  // Se o browser fechar a ligação a meio, pára o pedido ao modelo
  res.on('close', () => { if (stream && !res.writableEnded) stream.abort(); });
  try {
    const system = [
      { type: 'text', text: ASSISTANT_SYSTEM },
      { type: 'text', text: 'Resumo atual do utilizador (gerado pela app agora):\n\n' + await financialSummary() },
    ];
    await agentLoop(anthropicAdapter(client, messages, system, (s) => { stream = s; }), out);
  } catch (e) {
    const A = AnthropicSDK;
    const m = A && e instanceof A.AuthenticationError ? 'A chave da Anthropic é inválida ou foi revogada.'
      : A && e instanceof A.PermissionDeniedError ? 'A chave da Anthropic não tem permissão para este modelo.'
      : A && e instanceof A.RateLimitError ? 'Limite de pedidos da Anthropic atingido. Tenta daqui a pouco.'
      : A && e instanceof A.APIConnectionError ? 'Sem ligação à Anthropic. Verifica a internet.'
      : A && e instanceof A.APIError ? `Erro da Anthropic (${e.status ?? '?'}): ${e.message}`
      : e.name === 'APIUserAbortError' ? null : 'Erro: ' + e.message;
    if (m) out({ t: 'error', m });
  }
  res.end();
}

// ---------- Assistente com Google Gemini (chave gratuita do Google AI Studio) ----------
const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
let geminiModels = null; // os "flash" que a chave consegue usar, do mais recente para o mais antigo
async function pickGeminiModels(key) {
  if (geminiModels) return geminiModels;
  try {
    const r = await fetch(`${GEMINI_API}/models?pageSize=200`, { headers: { 'x-goog-api-key': key } });
    const list = r.ok ? (await r.json()).models || [] : [];
    const flash = list
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => ({ name: m.name.replace(/^models\//, ''), v: Number((m.name.match(/^models\/gemini-(\d+(?:\.\d+)?)-flash$/) || [])[1]) }))
      .filter((m) => m.v)
      .sort((a, b) => b.v - a.v);
    geminiModels = flash.length ? flash.map((m) => m.name) : ['gemini-2.5-flash'];
  } catch { return ['gemini-2.5-flash']; }
  return geminiModels;
}
const GEMINI_FIRST_RESPONSE_MS = 15000; // tempo para o modelo começar a responder (com pouco raciocínio, responde em 1 a 3 s)
const GEMINI_TIMEOUT_MS = 120000; // tempo máximo de uma ronda

function geminiError(status, msg) {
  return new Error(status === 400 && /API key/i.test(msg) ? 'A chave do Gemini é inválida.'
    : status === 403 ? 'A chave do Gemini não tem acesso a este modelo.'
    : status === 429 ? 'Chegaste ao limite gratuito do Gemini. Tenta mais tarde.'
    : `Erro do Gemini (${status}): ${msg.slice(0, 200)}`);
}
const geminiMsg = async (r) => (await r.json().catch(() => ({}))).error?.message || '';

function geminiAdapter(key, models, messages, system, signal) {
  let model = models[0];
  const declarations = ASSISTANT_TOOLS.map((t) => ({ name: t.name, description: t.description,
    ...(Object.keys(t.schema.properties).length ? { parameters: t.schema } : {}) }));
  const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  let useTools = true;
  const request = async (allowTools) => {
    // Se o modelo nem começa a responder a tempo, conta como sobrecarregado
    const start = new AbortController();
    const timer = setTimeout(() => start.abort(new DOMException('sem resposta', 'TimeoutError')), GEMINI_FIRST_RESPONSE_MS);
    try {
      return await fetch(`${GEMINI_API}/models/${model}:streamGenerateContent?alt=sse`, {
        method: 'POST', signal: AbortSignal.any([signal, start.signal, AbortSignal.timeout(GEMINI_TIMEOUT_MS)]),
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          // Pouco raciocínio: as contas vivem nas ferramentas, por isso a resposta pode ser rápida
          ...(model.startsWith('gemini-3') ? { generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } } : {}),
          ...(useTools ? { tools: [{ functionDeclarations: declarations }], toolConfig: { functionCallingConfig: { mode: allowTools ? 'AUTO' : 'NONE' } } } : {}),
        }),
      });
    } finally { clearTimeout(timer); }
  };
  return {
    refusal: 'O Gemini não respondeu a este pedido por razões de segurança.',
    async round(out, allowTools) {
      // Modelo sobrecarregado ou calado: passa ao seguinte da lista (e fica com ele nas rondas seguintes)
      let r;
      for (;;) {
        const i = models.indexOf(model), next = models[i + 1];
        const skip = (why) => { console.log(`Gemini: ${model} ${why}, a tentar ${next}`); model = next; };
        try { r = await request(allowTools); }
        catch (e) { if (e.name === 'TimeoutError' && !signal.aborted && next) { skip('sem resposta'); continue; } throw e; }
        // Modelo retirado pela Google: sai da lista de vez
        if (r.status === 404 && models.length > 1) { console.log(`Gemini: ${model} já não existe`); models.splice(i, 1); model = models[Math.min(i, models.length - 1)]; continue; }
        if ((r.status === 503 || r.status === 429) && next) { skip(`ocupado (${r.status})`); continue; }
        break;
      }
      // O modelo que respondeu passa para o início da lista: as próximas perguntas começam por ele
      if (r.ok && model !== models[0]) { models.splice(models.indexOf(model), 1); models.unshift(model); }
      if (r.ok) console.log(`Gemini: respondeu ${model}`);
      if (!r.ok) {
        const msg = await geminiMsg(r);
        // Modelo sem suporte para ferramentas: responde só com o resumo
        if (!(useTools && r.status === 400 && /function|tool/i.test(msg))) throw geminiError(r.status, msg);
        useTools = false;
        out({ t: 'note', m: 'Este modelo do Gemini não aceita ferramentas: a resposta usa só o resumo do património.' });
        r = await request(false);
        if (!r.ok) throw geminiError(r.status, await geminiMsg(r));
      }
      let buf = '', usage = null, finish = null;
      const parts = [], calls = [];
      const dec = new TextDecoder();
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const ev = JSON.parse(line.slice(5));
          const cand = ev.candidates?.[0];
          for (const p of cand?.content?.parts || []) {
            parts.push(p); // guardadas tal como vêm (com thoughtSignature) para a ronda seguinte
            if (p.functionCall) calls.push({ id: p.functionCall.id || null, name: p.functionCall.name, input: p.functionCall.args || {} });
            else if (p.text && !p.thought) out({ t: 'text', d: p.text });
          }
          if (cand?.finishReason) finish = cand.finishReason;
          if (ev.usageMetadata) usage = ev.usageMetadata;
        }
      }
      if (calls.length) contents.push({ role: 'model', parts });
      return {
        calls,
        finish: finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT' ? 'refusal' : finish === 'MAX_TOKENS' ? 'max_tokens' : null,
        usage: { input: usage?.promptTokenCount || 0, output: usage?.candidatesTokenCount || 0, cacheRead: usage?.cachedContentTokenCount || 0 },
      };
    },
    addResults(results) {
      contents.push({ role: 'user', parts: results.map((r) => ({ functionResponse: {
        ...(r.id ? { id: r.id } : {}), name: r.name, response: r.error ? r.result : { result: r.result },
      } })) });
    },
  };
}

async function geminiChat(messages, res) {
  const key = activeKey('gemini').key;
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const out = (o) => { if (!res.writableEnded) res.write(JSON.stringify(o) + '\n'); };
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });
  try {
    const [summaryText, models] = [await financialSummary(), await pickGeminiModels(key)];
    const system = ASSISTANT_SYSTEM + '\n\nResumo atual do utilizador (gerado pela app agora):\n\n' + summaryText;
    await agentLoop(geminiAdapter(key, models, messages, system, ctrl.signal), out);
  } catch (e) {
    if (e.name === 'TimeoutError') out({ t: 'error', m: 'O Gemini demorou demasiado a responder. Tenta daqui a pouco.' });
    else if (e.name !== 'AbortError') out({ t: 'error', m: e.message.startsWith('fetch failed') ? 'Sem ligação ao Gemini. Verifica a internet.' : e.message });
  }
  res.end();
}

// ---------- Assistente com um modelo local (Ollama, LM Studio ou outro servidor compatível com OpenAI) ----------
// Os pedidos só vão para o endereço configurado (neste PC ou na rede de casa)
const LOCAL_LIST_TIMEOUT_MS = 5000;
const LOCAL_TEST_TIMEOUT_MS = 60000;
const LOCAL_FIRST_RESPONSE_MS = 290000; // o primeiro pedido pode carregar o modelo para a memória
const LOCAL_TIMEOUT_MS = 600000;

function localError(e, baseUrl) {
  if (e.name === 'TimeoutError') return new Error('O modelo local demorou demasiado a responder. Pode estar a carregar: tenta outra vez daqui a pouco.');
  if (e.name === 'AbortError') return e;
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH/i.test(e.message + (e.cause?.code || ''))) {
    return new Error(baseUrl === localPreset?.baseUrl
      ? `O servidor do modelo local (${baseUrl}) ainda não responde. Se a Moneta acabou de arrancar, espera um minuto e tenta outra vez.`
      : `Não encontrei nenhum servidor em ${baseUrl}. Confirma que o Ollama ou o LM Studio está aberto.`);
  }
  return e;
}
const localMsg = async (r) => {
  const t = await r.text().catch(() => '');
  try { const j = JSON.parse(t); return String(j.error?.message || j.error || j.message || t); } catch { return t; }
};
const localHttpError = (status, msg, model, baseUrl) => new Error(status === 404 && model
  ? (baseUrl === localPreset?.baseUrl && model === localPreset.model
    ? `O modelo "${model}" ainda não está pronto. No primeiro arranque é descarregado (vários GB) e pode demorar: tenta outra vez daqui a uns minutos. O resto da Moneta já funciona.`
    : `O servidor local não tem o modelo "${model}". Escolhe outro na lista.`)
  : `Erro do modelo local (${status}): ${String(msg).slice(0, 200)}`);

async function localModels(rawUrl) {
  const baseUrl = localUrl(rawUrl);
  let r;
  try { r = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(LOCAL_LIST_TIMEOUT_MS), redirect: 'error' }); }
  catch (e) {
    if (e.name === 'TimeoutError') throw new Error(`O servidor em ${baseUrl} não respondeu em 5 segundos.`);
    throw localError(e, baseUrl);
  }
  if (!r.ok) throw r.status === 404 ? new Error(`O servidor em ${baseUrl} não tem a lista de modelos. Confirma que o endereço acaba em /v1.`) : localHttpError(r.status, await localMsg(r));
  const j = await r.json().catch(() => null);
  if (!Array.isArray(j?.data)) throw new Error('A resposta do servidor local não parece compatível com OpenAI.');
  return j.data.filter((m) => m && typeof m.id === 'string').map((m) => ({ id: m.id }));
}

async function localTest(rawUrl, model) {
  const baseUrl = localUrl(rawUrl);
  model = String(model || '').trim();
  if (!model) throw new Error('Escolhe um modelo primeiro.');
  const tool = { name: 'get_time', description: 'Devolve a hora atual.', schema: { type: 'object', properties: {} } };
  const body = (withTools) => JSON.stringify({
    model, stream: false, max_tokens: 200,
    messages: [{ role: 'user', content: withTools ? 'Que horas são? Usa a ferramenta get_time.' : 'Responde só "olá".' }],
    ...(withTools ? { tools: localllm.toOpenAITools([tool]) } : {}),
  });
  const t0 = Date.now();
  const signal = AbortSignal.timeout(LOCAL_TEST_TIMEOUT_MS);
  const post = (withTools) => fetch(`${baseUrl}/chat/completions`, { method: 'POST', signal, redirect: 'error',
    headers: { 'Content-Type': 'application/json' }, body: body(withTools) });
  try {
    let tools = true;
    let r = await post(true);
    if (!r.ok) {
      const msg = await localMsg(r);
      if (!(r.status === 400 && /tool|function/i.test(msg))) throw localHttpError(r.status, msg, model, baseUrl);
      tools = false;
      r = await post(false);
      if (!r.ok) throw localHttpError(r.status, await localMsg(r), model, baseUrl);
    }
    const j = await r.json();
    const m = j.choices?.[0]?.message || {};
    const reply = m.tool_calls?.length ? `(pediu a ferramenta ${m.tool_calls[0].function?.name})` : String(m.content || '').trim().slice(0, 200);
    return { ok: true, tools, ms: Date.now() - t0, reply };
  } catch (e) { throw localError(e, baseUrl); }
}

const LOCAL_TOOLS_NOTE = '\n\nUso das ferramentas: quando precisares de uma ferramenta, chama-a pelo mecanismo de ferramentas (tool calls) que recebes com o pedido; nunca escrevas a chamada como texto ou JSON na resposta. Usa só os nomes de ferramentas fornecidos. Depois de receberes o resultado, responde ao utilizador em texto normal.';

function localAdapter(baseUrl, model, messages, system, signal) {
  const tools = localllm.toOpenAITools(ASSISTANT_TOOLS);
  const msgs = localllm.toOpenAIMessages(messages, system);
  let useTools = true;
  const request = async (allowTools) => {
    const start = new AbortController();
    const timer = setTimeout(() => start.abort(new DOMException('sem resposta', 'TimeoutError')), LOCAL_FIRST_RESPONSE_MS);
    try {
      return await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, start.signal, AbortSignal.timeout(LOCAL_TIMEOUT_MS)]),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, stream: true, stream_options: { include_usage: true }, messages: msgs,
          ...(useTools ? { tools, tool_choice: allowTools ? 'auto' : 'none' } : {}),
        }),
      });
    } finally { clearTimeout(timer); }
  };
  return {
    refusal: 'O modelo local não respondeu a este pedido.',
    async round(out, allowTools) {
      let r = await request(allowTools);
      if (!r.ok) {
        const msg = await localMsg(r);
        // Modelo sem suporte para ferramentas: responde só com o resumo
        if (!(useTools && r.status === 400 && /tool|function/i.test(msg))) throw localHttpError(r.status, msg, model, baseUrl);
        useTools = false;
        out({ t: 'note', m: 'Este modelo local não sabe usar as ferramentas da app: a resposta usa só o resumo do património.' });
        r = await request(false);
        if (!r.ok) throw localHttpError(r.status, await localMsg(r), model, baseUrl);
      }
      const st = localllm.createStreamState();
      const dec = new TextDecoder();
      let buf = '';
      const onText = (d) => out({ t: 'text', d });
      const line = (l) => {
        l = l.trim();
        if (!l.startsWith('data:')) return;
        const payload = l.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        try { localllm.applyChunk(st, JSON.parse(payload), onText); } catch {}
      };
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
      }
      line(buf);
      const calls = localllm.endRound(st, useTools ? TOOL_NAMES : null, onText);
      if (calls.length) msgs.push(localllm.assistantToolMessage(st.text, calls));
      return {
        calls,
        finish: st.finish === 'content_filter' ? 'refusal' : st.finish === 'length' ? 'max_tokens' : null,
        usage: { input: st.usage?.prompt_tokens || 0, output: st.usage?.completion_tokens || 0, cacheRead: 0 },
      };
    },
    addResults(results) { msgs.push(...localllm.toolResultMessages(results)); },
  };
}

let presetLoad = null;
function waitForPreset(signal) {
  presetLoad ||= localllm.loadModel(localPreset).finally(() => { presetLoad = null; });
  const stop = AbortSignal.any([signal, AbortSignal.timeout(LOCAL_TIMEOUT_MS)]);
  return new Promise((resolve, reject) => {
    if (stop.aborted) return reject(stop.reason);
    stop.addEventListener('abort', () => reject(stop.reason), { once: true });
    presetLoad.then(resolve);
  });
}

async function localChat(messages, res) {
  const k = activeKey('local');
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const out = (o) => { if (!res.writableEnded) res.write(JSON.stringify(o) + '\n'); };
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });
  let baseUrl = k.key;
  try {
    baseUrl = localUrl(k.key);
    if (!k.secret) throw new Error('Falta escolher o modelo local (Definições, Ligações, Assistente).');
    const system = ASSISTANT_SYSTEM + LOCAL_TOOLS_NOTE + '\n\nResumo atual do utilizador (gerado pela app agora):\n\n' + await financialSummary();
    if (baseUrl === localPreset?.baseUrl && k.secret === localPreset.model) await waitForPreset(ctrl.signal);
    await agentLoop(localAdapter(baseUrl, k.secret, messages, system, ctrl.signal), out);
  } catch (e) {
    const err = localError(e, baseUrl);
    if (err.name !== 'AbortError') out({ t: 'error', m: err.message });
  }
  res.end();
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
  });
}

const ASSET_FIELDS = ['type', 'name', 'entity', 'value', 'notes', 'contribYear', 'contribTotal', 'rate', 'fundClass', 'unitPrice', 'unitPriceDate'];
const NUM_FIELDS = ['value', 'contribYear', 'contribTotal', 'rate', 'unitPrice'];
function cleanAsset(body) {
  const a = {};
  for (const f of ASSET_FIELDS) if (body[f] !== undefined) a[f] = body[f];
  for (const f of NUM_FIELDS) if (a[f] !== undefined) a[f] = a[f] === '' || a[f] === null ? null : Number(a[f]);
  return a;
}
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
function cleanMovement(b) {
  const amount = Number(b.amount);
  let units = b.units === '' || b.units == null ? null : Number(b.units);
  const price = b.price === '' || b.price == null ? null : Number(b.price);
  if (!isDate(b.date)) throw new Error('data inválida');
  if (!(amount > 0)) throw new Error('montante inválido');
  // O Save & Grow não tem comissão de subscrição: unidades = montante / valor da UP nesse dia.
  if (!(units > 0) && price > 0) units = amount / price;
  if (!(units > 0)) throw new Error('indica o número de unidades ou o valor da UP nesse dia');
  return { id: crypto.randomUUID(), date: b.date, amount, units, price: price || amount / units, note: String(b.note || '').slice(0, 200) };
}

const server = http.createServer(async (req, res) => {
  // Bloqueia pedidos de outros sites (DNS rebinding / CSRF)
  const host = (req.headers.host || '').split(':')[0];
  if (!['localhost', '127.0.0.1'].includes(host)) return send(res, 403, { error: 'host não permitido' });
  const origin = req.headers.origin;
  if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return send(res, 403, { error: 'origem não permitida' });

  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/state' && req.method === 'GET') return send(res, 200, publicState());
    if (p === '/api/recovery/dismiss' && req.method === 'POST') {
      if (data.recovery) { delete data.recovery; save(); }
      return send(res, 200, publicState());
    }
    if (p === '/api/summary' && req.method === 'GET') return send(res, 200, await summary());
    if (p === '/api/broker/refresh' && req.method === 'POST') { await Promise.all([getBroker(true), getExchanges(true)]); return send(res, 200, await summary()); }

    if (p === '/api/assets' && req.method === 'POST') {
      const body = await readBody(req);
      const a = cleanAsset(body);
      if (!a.name || !a.type) return send(res, 400, { error: 'nome e tipo são obrigatórios' });
      const now = new Date().toISOString();
      if (body.id) {
        const i = data.assets.findIndex((x) => x.id === body.id);
        if (i < 0) return send(res, 404, { error: 'não encontrado' });
        const prev = data.assets[i];
        data.assets[i] = { ...prev, ...a, updatedAt: now };
      } else {
        data.assets.push({ id: crypto.randomUUID(), ...a, createdAt: now, updatedAt: now });
      }
      save();
      return send(res, 200, publicState());
    }
    // Entregas de um PPR/fundo
    const mvAdd = p.match(/^\/api\/assets\/([\w-]+)\/movements$/);
    if (mvAdd && req.method === 'POST') {
      const a = data.assets.find((x) => x.id === mvAdd[1]);
      if (!a) return send(res, 404, { error: 'não encontrado' });
      let m;
      try { m = cleanMovement(await readBody(req)); } catch (e) { return send(res, 400, { error: e.message }); }
      (a.movements ||= []).push(m);
      a.movements.sort((x, y) => x.date.localeCompare(y.date));
      a.updatedAt = new Date().toISOString();
      save();
      return send(res, 200, publicState());
    }
    const mvDel = p.match(/^\/api\/assets\/([\w-]+)\/movements\/([\w-]+)$/);
    if (mvDel && req.method === 'DELETE') {
      const a = data.assets.find((x) => x.id === mvDel[1]);
      if (!a) return send(res, 404, { error: 'não encontrado' });
      a.movements = (a.movements || []).filter((m) => m.id !== mvDel[2]);
      save();
      return send(res, 200, publicState());
    }
    // Cotação (valor da UP)
    const px = p.match(/^\/api\/assets\/([\w-]+)\/price$/);
    if (px && req.method === 'POST') {
      const a = data.assets.find((x) => x.id === px[1]);
      if (!a) return send(res, 404, { error: 'não encontrado' });
      const b = await readBody(req);
      const price = Number(b.price);
      if (!(price > 0)) return send(res, 400, { error: 'cotação inválida' });
      a.unitPrice = price;
      a.unitPriceDate = isDate(b.date) ? b.date : new Date().toISOString().slice(0, 10);
      (a.priceHistory ||= []).push({ date: a.unitPriceDate, price });
      a.updatedAt = new Date().toISOString();
      save();
      return send(res, 200, publicState());
    }

    const del = p.match(/^\/api\/assets\/([\w-]+)$/);
    if (del && req.method === 'DELETE') {
      data.assets = data.assets.filter((x) => x.id !== del[1]);
      save();
      return send(res, 200, publicState());
    }

    if (p === '/api/sectors' && req.method === 'POST') {
      const b = await readBody(req);
      if (typeof b.ticker !== 'string' || !b.ticker) return send(res, 400, { error: 'ticker em falta' });
      const sector = String(b.sector || '').trim().slice(0, 60);
      data.sectors ||= {};
      if (sector) data.sectors[b.ticker] = sector; else delete data.sectors[b.ticker];
      save();
      for (const c of [brokerCache, ibkrCache]) if (c?.value?.positions) for (const x of c.value.positions) x.sector = sectorOf(x.ticker, x.short);
      return send(res, 200, { ok: true });
    }

    // Estimativa do IRS dos investimentos a partir do histórico das corretoras
    if (p === '/api/tax/estimate' && req.method === 'GET') {
      const year = Number(url.searchParams.get('year')) || new Date().getFullYear();
      try { return send(res, 200, await taxEstimate(year, url.searchParams.get('refresh') === '1')); }
      catch (e) { return send(res, 502, { error: e.message }); }
    }

    if (p === '/api/returns' && req.method === 'GET') {
      try { return send(res, 200, await returnsEstimate(url.searchParams.get('bench'), url.searchParams.get('refresh') === '1')); }
      catch (e) { return send(res, 502, { error: e.message }); }
    }

    if (p === '/api/dividends' && req.method === 'GET') {
      try { return send(res, 200, await dividendsCalendar(url.searchParams.get('refresh') === '1')); }
      catch (e) { return send(res, 502, { error: e.message }); }
    }

    // Dados fiscais por ano (introduzidos à mão quando não há acesso ao histórico)
    if (p === '/api/tax' && req.method === 'POST') {
      const b = await readBody(req);
      const year = String(b.year || '');
      if (!/^\d{4}$/.test(year)) return send(res, 400, { error: 'ano inválido' });
      const FIELDS = ['interestRate', 'interestReceived', 'dividendsGross', 'dividendsWithheld', 'gains', 'losses'];
      const cur = ((data.tax ||= {})[year] ||= {});
      for (const f of FIELDS) if (b[f] !== undefined) cur[f] = b[f] === '' || b[f] === null ? null : Number(b[f]);
      save();
      return send(res, 200, { ok: true, tax: data.tax });
    }

    if (p === '/api/assistant/chat' && req.method === 'POST') return assistantChat(req, res);

    // ----- Modelo local: listar modelos e testar -----
    if (p === '/api/local-llm/models' && req.method === 'POST') {
      const b = await readBody(req);
      try { return send(res, 200, { ok: true, models: await localModels(b.baseUrl) }); }
      catch (e) { return send(res, 200, { ok: false, error: e.message }); }
    }
    if (p === '/api/local-llm/test' && req.method === 'POST') {
      const b = await readBody(req);
      try { return send(res, 200, await localTest(b.baseUrl, b.model)); }
      catch (e) { return send(res, 200, { ok: false, error: e.message }); }
    }

    const lg = p.match(/^\/api\/logo\/([\w.-]{1,12})$/);
    if (lg && req.method === 'GET') {
      const logo = await getLogo(decodeURIComponent(lg[1]));
      if (!logo) return send(res, 404, { error: 'sem logótipo' });
      res.writeHead(200, { 'Content-Type': logo.type, 'Cache-Control': 'max-age=604800' });
      return res.end(logo.buf);
    }

    // ----- Ligações às corretoras: testar e depois guardar -----
    if (p === '/api/connections/test' && req.method === 'POST') {
      const b = await readBody(req);
      if (![...BROKERS, ...EXCHANGES].includes(b.platform)) return send(res, 400, { error: 'corretora desconhecida' });
      const cred = { platform: b.platform, key: String(b.key || '').trim(), secret: String(b.secret || '').trim(), env: b.env === 'demo' ? 'demo' : 'live' };
      if (!cred.key) return send(res, 400, { error: 'Cola a chave primeiro.' });
      if (b.platform === 'ibkr' && !cred.secret) return send(res, 400, { error: 'Falta o ID do relatório Flex.' });
      if (EXCHANGES.includes(b.platform) && !cred.secret) return send(res, 400, { error: NO_SECRET });
      try {
        const result = await CONN_TESTS[b.platform](cred);
        for (const [id, t] of connTests) if (Date.now() - t.at > 15 * 60_000) connTests.delete(id);
        const testId = crypto.randomUUID();
        connTests.set(testId, { cred, result, at: Date.now() });
        return send(res, 200, { ok: true, testId, result });
      } catch (e) {
        return send(res, 200, { ok: false, error: e.message });
      }
    }
    if (p === '/api/connections' && req.method === 'POST') {
      const b = await readBody(req);
      const t = connTests.get(String(b.testId || ''));
      if (!t || Date.now() - t.at > 15 * 60_000) return send(res, 400, { error: 'Testa a ligação outra vez antes de guardar.' });
      connTests.delete(b.testId);
      const now = new Date().toISOString();
      const k = { id: crypto.randomUUID(), platform: t.cred.platform, label: String(b.label || '').trim().slice(0, 60) || PLATFORMS[t.cred.platform],
        env: t.cred.env, key: t.cred.key, secret: t.cred.secret, createdAt: now, updatedAt: now,
        summary: { ...t.result, at: now } };
      storeSecret(k);
      data.keys.push(k);
      data.activeKeys[k.platform] = k.id; // a ligação nova passa a ser a usada
      resetPlatform(k.platform);
      save();
      return send(res, 200, { ...publicState(), savedId: k.id });
    }

    // ----- Chaves API -----
    if (p === '/api/keys' && req.method === 'POST') {
      const b = await readBody(req);
      if (!PLATFORMS[b.platform]) return send(res, 400, { error: 'plataforma desconhecida' });
      let key = String(b.key || '').trim();
      const secret = String(b.secret || '').trim();
      if (!key) return send(res, 400, { error: b.platform === 'local' ? 'o endereço do servidor é obrigatório' : 'a chave é obrigatória' });
      if (b.platform === 'local') {
        try { key = localUrl(key); } catch (e) { return send(res, 400, { error: e.message }); }
        if (!secret) return send(res, 400, { error: 'escolhe um modelo' });
      }
      let tested = null;
      if (EXCHANGES.includes(b.platform)) {
        if (!secret) return send(res, 400, { error: NO_SECRET });
        try { tested = await CONN_TESTS[b.platform]({ key, secret }); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      const now = new Date().toISOString();
      const k = { id: crypto.randomUUID(), platform: b.platform, label: String(b.label || '').trim().slice(0, 60) || 'Chave',
        env: b.env === 'demo' ? 'demo' : 'live', key, secret, createdAt: now, updatedAt: now,
        ...(tested ? { summary: { ...tested, at: now } } : {}) };
      storeSecret(k);
      data.keys.push(k);
      if (!activeKey(b.platform) || b.activate) data.activeKeys[b.platform] = k.id;
      if (AI_PROVIDERS.includes(b.platform) && (b.activate || !aiProvider())) data.settings.aiProvider = b.platform;
      if (activeKey(b.platform).id === k.id) resetPlatform(k.platform);
      save();
      return send(res, 200, publicState());
    }
    const kAct = p.match(/^\/api\/keys\/([\w-]+)\/activate$/);
    if (kAct && req.method === 'POST') {
      const k = data.keys.find((x) => x.id === kAct[1]);
      if (!k) return send(res, 404, { error: 'não encontrada' });
      data.activeKeys[k.platform] = k.id;
      if (AI_PROVIDERS.includes(k.platform)) data.settings.aiProvider = k.platform; // "Usar" também escolhe o modelo do assistente
      resetPlatform(k.platform); save();
      return send(res, 200, publicState());
    }
    const kId = p.match(/^\/api\/keys\/([\w-]+)$/);
    if (kId && req.method === 'POST') {
      const k = data.keys.find((x) => x.id === kId[1]);
      if (!k) return send(res, 404, { error: 'não encontrada' });
      const b = await readBody(req), before = k.key + '\n' + k.secret;
      if (EXCHANGES.includes(k.platform)) {
        const typed = (v) => (typeof v === 'string' ? v.trim() : '');
        const cred = { key: typed(b.key) || k.key, secret: b.clearSecret ? '' : typed(b.secret) || k.secret };
        if (cred.key + '\n' + cred.secret !== before) {
          // Uma chave nova passa pelo mesmo teste de permissões antes de substituir a atual
          if (!cred.key || !cred.secret) return send(res, 400, { error: cred.key ? NO_SECRET : 'Cola a chave primeiro.' });
          let result;
          try { result = await CONN_TESTS[k.platform](cred); } catch (e) { return send(res, 400, { error: e.message }); }
          if (!data.keys.includes(k)) return send(res, 404, { error: 'não encontrada' });
          k.summary = { ...result, at: new Date().toISOString() };
        }
      }
      if (typeof b.label === 'string' && b.label.trim()) k.label = b.label.trim().slice(0, 60);
      if (b.env) k.env = b.env === 'demo' ? 'demo' : 'live';
      if (typeof b.key === 'string' && b.key.trim()) {
        if (k.platform !== 'local') k.key = b.key.trim();
        else try { k.key = localUrl(b.key); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (typeof b.secret === 'string' && b.secret.trim()) k.secret = b.secret.trim();
      if (b.clearSecret) k.secret = '';
      if (k.key) storeSecret(k);
      if (k.platform === 'ibkr' && before !== k.key + '\n' + k.secret) forgetIbkrAccount(k.id);
      k.updatedAt = new Date().toISOString();
      const changed = before !== k.key + '\n' + k.secret;
      if (activeKey(k.platform)?.id === k.id && (changed || !EXCHANGES.includes(k.platform))) resetPlatform(k.platform);
      save();
      return send(res, 200, publicState());
    }
    if (kId && req.method === 'DELETE') {
      const k = data.keys.find((x) => x.id === kId[1]);
      if (!k) return send(res, 404, { error: 'não encontrada' });
      const wasActive = activeKey(k.platform)?.id === k.id;
      dropSecret(k);
      data.keys = data.keys.filter((x) => x.id !== k.id);
      if (wasActive) { delete data.activeKeys[k.platform]; resetPlatform(k.platform); }
      save();
      return send(res, 200, publicState());
    }

    // ----- Objetivos (casa, fundo de emergência, PPR, outros) -----
    if (p === '/api/goals' && req.method === 'POST') {
      const b = await readBody(req);
      const over = allocError({ [b.id || '__novo']: cleanAlloc(b.alloc) });
      if (over) return send(res, 400, { error: over });
      const name = String(b.name || '').trim().slice(0, 80);
      if (!name) return send(res, 400, { error: 'o nome é obrigatório' });
      const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v)));
      const g = {
        name, kind: ['casa', 'emergencia', 'ppr', 'outro'].includes(b.kind) ? b.kind : 'outro',
        target: num(b.target), saved: num(b.saved), monthly: num(b.monthly),
        deadline: /^\d{4}-\d{2}$/.test(b.deadline || '') ? b.deadline : '',
        note: String(b.note || '').trim().slice(0, 160), primary: Boolean(b.primary),
        alloc: cleanAlloc(b.alloc),
      };
      if (g.primary) for (const x of data.goals) x.primary = false;
      const now = new Date().toISOString();
      if (b.id) {
        const x = data.goals.find((y) => y.id === b.id);
        if (!x) return send(res, 404, { error: 'não encontrado' });
        const changes = describeGoalChange(x, g);
        Object.assign(x, g, { updatedAt: now });
        if (changes.length) logGoal(x, changes.join(' · '));
      } else {
        const ng = { id: crypto.randomUUID(), ...g, createdAt: now, updatedAt: now };
        logGoal(ng, `Objetivo criado com ${fmtC(Object.values(g.alloc).reduce((t, v) => t + v, g.saved || 0))}`);
        data.goals.push(ng);
      }
      if (!data.goals.some((x) => x.primary) && data.goals.length) data.goals[0].primary = true;
      recordGoalHistory(); // o valor de hoje passa logo a refletir a alteração
      save();
      return send(res, 200, publicState());
    }
    // Repartir o dinheiro livre por vários objetivos de uma vez: { alloc: { goalId: { fonte: € } } }
    if (p === '/api/goals/alloc' && req.method === 'POST') {
      const b = await readBody(req);
      const next = {};
      for (const g of data.goals) if (b.alloc && Object.hasOwn(b.alloc, g.id)) next[g.id] = cleanAlloc(b.alloc[g.id]);
      const over = allocError(next);
      if (over) return send(res, 400, { error: over });
      for (const g of data.goals) if (next[g.id]) {
        const lines = describeAlloc(g.alloc, next[g.id]);
        g.alloc = next[g.id];
        if (lines.length) logGoal(g, lines.join(' · '));
      }
      recordGoalHistory();
      save();
      return send(res, 200, publicState());
    }
    const gDel = p.match(/^\/api\/goals\/([\w-]+)$/);
    if (gDel && req.method === 'DELETE') {
      data.goals = data.goals.filter((x) => x.id !== gDel[1]);
      if (!data.goals.some((x) => x.primary) && data.goals.length) data.goals[0].primary = true;
      save();
      return send(res, 200, publicState());
    }

    // ----- Recursos -----
    if (p === '/api/resources' && req.method === 'POST') {
      const b = await readBody(req);
      const title = String(b.title || '').trim().slice(0, 140);
      const url = String(b.url || '').trim();
      if (!title) return send(res, 400, { error: 'o título é obrigatório' });
      if (url && !isHttpUrl(url)) return send(res, 400, { error: 'o link tem de começar por http:// ou https://' });
      const fields = { title, url, category: String(b.category || 'Outro').trim().slice(0, 40), note: String(b.note || '').trim().slice(0, 1000) };
      if (b.id) {
        const r = data.resources.find((x) => x.id === b.id);
        if (!r) return send(res, 404, { error: 'não encontrado' });
        Object.assign(r, fields, { updatedAt: new Date().toISOString() });
      } else data.resources.unshift({ id: crypto.randomUUID(), ...fields, createdAt: new Date().toISOString() });
      save();
      return send(res, 200, publicState());
    }
    const rDel = p.match(/^\/api\/resources\/([\w-]+)$/);
    if (rDel && req.method === 'DELETE') {
      data.resources = data.resources.filter((x) => x.id !== rDel[1]);
      save();
      return send(res, 200, publicState());
    }

    if (p === '/api/settings' && req.method === 'POST') {
      const b = await readBody(req);
      if (b.birthYear !== undefined) data.settings.birthYear = b.birthYear ? Number(b.birthYear) : null;
      if (b.birthDate !== undefined) {
        data.settings.birthDate = isDate(b.birthDate) ? b.birthDate : null;
        if (data.settings.birthDate) data.settings.birthYear = Number(b.birthDate.slice(0, 4));
      }
      if (b.t212) {
        const t = data.settings.t212;
        if (b.t212.env) t.env = b.t212.env === 'demo' ? 'demo' : 'live';
        t.key = ''; t.secret = '';
        accountInfo = null; brokerCache = null; instruments = null;
      }
      save();
      return send(res, 200, publicState());
    }

    // Ficheiros estáticos
    if (req.method === 'GET') {
      const file = path.normalize(path.join(PUBLIC_DIR, p === '/' ? 'index.html' : p));
      if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'proibido' });
      return fs.readFile(file, (err, buf) => {
        if (err) return send(res, 404, { error: 'não encontrado' });
        // no-cache: o browser confirma sempre se há versão nova (evita ver a app desatualizada)
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        res.end(buf);
      });
    }
    send(res, 404, { error: 'não encontrado' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Moneta a correr em  http://localhost:${PORT}\n`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
