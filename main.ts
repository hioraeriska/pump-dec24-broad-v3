// Broad Curve Dip Ladder Dec24
// agent-fun/replay/v2 bot: hello / batch / done in, one reply per batch out.
// Selective mature-dip main sleeve + tiny broad filler sleeve for the
// 20-mint round-trip guardrail. Deterministic: no clock, no randomness,
// no network; all time comes from batch slots and event timestamps.

type Order = Record<string, unknown>;

const LAMPORTS = 1_000_000_000;
const CAPITAL_SOL = 10;
const MAX_POSITIONS = 5;
const MAX_ORDERS = 16;
const WINDOW_SEC = 6 * 3600;
const NO_BUY_AFTER = 5.55 * 3600;
const FLATTEN_AFTER = 5.8 * 3600;

interface TradeTick { t: number; buy: number; sell: number; user: string; }
interface Sample { t: number; price: number; }
interface MintState {
  born: number;
  lastSeen: number;
  price: number;
  peakPrice: number;
  realReserveSol: number;
  completed: boolean;
  trades: TradeTick[];
  samples: Sample[];
  cooldownUntil: number;
}
interface PosMeta {
  kind: "main" | "filler";
  entryT: number;
  tranches: number;
  lastAddT: number;
  peakMult: number;
  banked: number; // bitmask: 1=2x, 2=4x, 4=8x
}
interface Pending { mint: string; side: string; t: number; }

const mints = new Map<string, MintState>();
const meta = new Map<string, PosMeta>();
const pending = new Map<string, Pending>();
const qualifyingBuys = new Set<string>();
const roundTripped = new Set<string>();
let heldPrev = new Set<string>();
let firstSlot = -1;
let firstTs = -1;
let now = 0;
let startTs = -1;
let orderCounter = 0;
let peakEquity = CAPITAL_SOL;

function num(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : 0;
  return Number.isFinite(n) ? n : 0;
}

function stateFor(mint: string, t: number): MintState {
  let s = mints.get(mint);
  if (!s) {
    s = {
      born: t, lastSeen: t, price: 0, peakPrice: 0, realReserveSol: 0,
      completed: false, trades: [], samples: [], cooldownUntil: 0,
    };
    mints.set(mint, s);
  }
  return s;
}

function notePrice(s: MintState, t: number, virtualQuote: number, virtualToken: number, realQuote: number): void {
  if (virtualQuote > 0 && virtualToken > 0) {
    s.price = virtualQuote / virtualToken;
    if (s.price > s.peakPrice) s.peakPrice = s.price;
    const last = s.samples[s.samples.length - 1];
    if (!last || t - last.t >= 10) {
      s.samples.push({ t, price: s.price });
      while (s.samples.length > 2 && s.samples[0].t < t - 900) s.samples.shift();
    }
  }
  if (realQuote > 0) s.realReserveSol = realQuote / LAMPORTS;
  s.lastSeen = Math.max(s.lastSeen, t);
}

interface Flow { buy: number; sell: number; net: number; share: number; buyers: number; }
function flow180(s: MintState, t: number): Flow {
  while (s.trades.length > 0 && s.trades[0].t < t - 180) s.trades.shift();
  let buy = 0;
  let sell = 0;
  const buyers = new Set<string>();
  for (const tr of s.trades) {
    buy += tr.buy;
    sell += tr.sell;
    if (tr.buy > 0 && tr.user) buyers.add(tr.user);
  }
  const total = buy + sell;
  return { buy, sell, net: buy - sell, share: total > 0 ? buy / total : 0, buyers: buyers.size };
}

function momentum300(s: MintState, t: number): number {
  if (s.price <= 0) return 0;
  let old: Sample | undefined;
  for (const sm of s.samples) {
    if (sm.t <= t - 240) old = sm;
    else break;
  }
  if (!old || old.price <= 0) return 0;
  return s.price / old.price - 1;
}

function demandOk(s: MintState, t: number): Flow | null {
  const f = flow180(s, t);
  if (f.net < 1.5 || f.share < 0.68 || f.buyers < 8) return null;
  return f;
}

function probeSol(reserveSol: number, equity: number): number {
  let size = Math.min(0.35, Math.max(0.05, reserveSol * 0.004));
  size = Math.min(size, reserveSol * 0.009);
  if (equity < 8) size *= 0.5;
  return size;
}

function handleBatch(msg: any): Order[] {
  const slot = num(msg.slot);
  const events: any[] = Array.isArray(msg.events) ? msg.events : [];
  let eventTs = -1;
  for (const ev of events) {
    const t = num(ev.timestamp) || num(ev.block_time);
    if (t > eventTs) eventTs = t;
  }
  if (firstSlot < 0) {
    firstSlot = slot;
    firstTs = eventTs > 0 ? eventTs : 0;
    startTs = firstTs;
  }
  // Calibrate seconds-per-slot from the stream itself (the replay's slot
  // clock is not wall-clock Solana): event timestamps are authoritative,
  // slots only advance time across event-less batches.
  let secPerSlot = 0.22;
  if (eventTs > firstTs && slot > firstSlot) {
    secPerSlot = Math.min(0.6, Math.max(0.1, (eventTs - firstTs) / (slot - firstSlot)));
  }
  const slotTs = firstTs > 0 ? firstTs + (slot - firstSlot) * secPerSlot : eventTs;
  now = Math.max(now, eventTs, Math.min(slotTs, eventTs > 0 ? eventTs + 30 : slotTs));
  if (startTs <= 0 && eventTs > 0) { startTs = eventTs; firstTs = eventTs; firstSlot = slot; now = Math.max(now, eventTs); }
  const t = now;
  const elapsed = startTs > 0 ? t - startTs : 0;

  for (const ev of events) {
    const mint = String(ev.mint ?? "");
    if (!mint) continue;
    const et = num(ev.timestamp) || num(ev.block_time) || t;
    const s = stateFor(mint, et);
    if (ev.event === "CreateEvent") {
      s.born = Math.min(s.born, et);
      notePrice(s, et, num(ev.virtual_quote_reserves) || num(ev.virtual_sol_reserves),
        num(ev.virtual_token_reserves), 0);
    } else if (ev.event === "CompleteEvent") {
      s.completed = true;
      s.lastSeen = Math.max(s.lastSeen, et);
    } else if (ev.event === "TradeEvent") {
      const sol = num(ev.sol_amount) / LAMPORTS;
      s.trades.push({
        t: et,
        buy: ev.is_buy ? sol : 0,
        sell: ev.is_buy ? 0 : sol,
        user: String(ev.user ?? ""),
      });
      notePrice(s, et, num(ev.virtual_quote_reserves) || num(ev.virtual_sol_reserves),
        num(ev.virtual_token_reserves),
        num(ev.real_quote_reserves) || num(ev.real_sol_reserves));
    }
  }

  const marks: any[] = Array.isArray(msg.marks) ? msg.marks : [];
  for (const mk of marks) {
    const mint = String(mk.mint ?? "");
    if (!mint) continue;
    const s = stateFor(mint, t);
    notePrice(s, t, num(mk.virtual_quote_reserves), num(mk.virtual_token_reserves),
      num(mk.real_quote_reserves));
  }

  const fills: any[] = Array.isArray(msg.fills) ? msg.fills : [];
  for (const fl of fills) {
    const cid = String(fl.client_id ?? "");
    if (cid) pending.delete(cid);
    const mint = String(fl.mint ?? "");
    if (mint && fl.side === "buy" && num(fl.quote_lamports) >= 10_000_000 &&
        String(fl.status ?? "").toLowerCase().includes("fill")) {
      qualifyingBuys.add(mint);
    }
  }
  for (const [cid, p] of pending) {
    if (t - p.t > 120) pending.delete(cid);
  }
  const pendingMints = new Set<string>();
  for (const p of pending.values()) pendingMints.add(p.mint);

  // Exact account sync.
  const account = msg.account ?? {};
  const cashSol = num(account.cash_lamports) / LAMPORTS;
  const positions: any[] = Array.isArray(account.positions) ? account.positions : [];
  interface Pos { mint: string; tokens: number; costSol: number; valueSol: number; mult: number; }
  const held: Pos[] = [];
  const heldNow = new Set<string>();
  for (const p of positions) {
    const mint = String(p.mint ?? "");
    const tokens = num(p.token_amount);
    if (!mint || tokens <= 0) continue;
    heldNow.add(mint);
    const costSol = num(p.cost_lamports) / LAMPORTS;
    const s = mints.get(mint);
    const valueSol = s && s.price > 0 ? (tokens * s.price) / LAMPORTS : costSol;
    held.push({ mint, tokens, costSol, valueSol, mult: costSol > 0 ? valueSol / costSol : 1 });
    if (!meta.has(mint)) {
      meta.set(mint, { kind: "main", entryT: t, tranches: 1, lastAddT: t, peakMult: 1, banked: 0 });
    }
  }
  for (const mint of heldPrev) {
    if (!heldNow.has(mint)) {
      if (qualifyingBuys.has(mint)) roundTripped.add(mint);
      meta.delete(mint);
      const s = mints.get(mint);
      if (s) s.cooldownUntil = Math.max(s.cooldownUntil, t + 45);
    }
  }
  heldPrev = heldNow;

  let exposure = 0;
  let equity = cashSol;
  for (const p of held) { exposure += p.costSol; equity += p.valueSol; }
  if (equity > peakEquity) peakEquity = equity;
  const drawdown = peakEquity > 0 ? 1 - equity / peakEquity : 0;
  const mainStopped = equity < 6.5 || drawdown > 0.22;

  const orders: Order[] = [];
  const sellOrder = (mint: string, tokens: number): void => {
    if (orders.length >= MAX_ORDERS || tokens <= 0) return;
    const cid = "s" + String(++orderCounter);
    orders.push({
      side: "sell", client_id: cid, mint,
      token_amount: String(Math.floor(tokens)), max_slippage_bps: 2500,
    });
    pending.set(cid, { mint, side: "sell", t });
    pendingMints.add(mint);
  };
  const buyOrder = (mint: string, sol: number): void => {
    if (orders.length >= MAX_ORDERS || sol <= 0) return;
    const cid = "b" + String(++orderCounter);
    orders.push({
      side: "buy", client_id: cid, mint,
      quote_lamports: String(Math.floor(sol * LAMPORTS)), max_slippage_bps: 1200,
    });
    pending.set(cid, { mint, side: "buy", t });
    pendingMints.add(mint);
  };

  // ---- exits first ----
  const flatten = elapsed >= FLATTEN_AFTER;
  for (const p of held) {
    if (pendingMints.has(p.mint)) continue;
    const m = meta.get(p.mint);
    if (!m) continue;
    if (p.mult > m.peakMult) m.peakMult = p.mult;
    const s = mints.get(p.mint);
    if (flatten) { sellOrder(p.mint, p.tokens); continue; }
    if (m.kind === "filler") {
      if (t - m.entryT >= 60 || p.mult >= 1.08 || p.mult <= 0.90) sellOrder(p.mint, p.tokens);
      continue;
    }
    // main sleeve ladder + protection
    if (p.mult >= 8 && !(m.banked & 4)) { m.banked |= 4; sellOrder(p.mint, p.tokens * 0.4); continue; }
    if (p.mult >= 4 && !(m.banked & 2)) { m.banked |= 2; sellOrder(p.mint, p.tokens * 0.3); continue; }
    if (p.mult >= 2 && !(m.banked & 1)) { m.banked |= 1; sellOrder(p.mint, p.tokens * 0.3); continue; }
    if (m.peakMult >= 1.4 && p.mult < 0.62 * m.peakMult) { sellOrder(p.mint, p.tokens); continue; }
    if (p.mult <= 0.82) { sellOrder(p.mint, p.tokens); continue; }
    if (t - m.entryT >= 900 && p.mult < 1.08) { sellOrder(p.mint, p.tokens); continue; }
    if (s && p.mult < 1.2) {
      const f = flow180(s, t);
      if (f.sell > 2 * f.buy && f.sell >= 0.5) { sellOrder(p.mint, p.tokens); continue; }
    }
    if (s && s.completed && p.mult < 1.2) { sellOrder(p.mint, p.tokens); continue; }
  }

  if (elapsed >= NO_BUY_AFTER || orders.length >= MAX_ORDERS) return orders;

  let openCount = held.length;
  let cashLeft = cashSol;
  let exposureLeft = 6 - exposure;
  const tryBuy = (mint: string, wantSol: number): boolean => {
    const size = Math.min(wantSol, cashLeft - 2, exposureLeft);
    if (size < 0.0105) return false;
    buyOrder(mint, size);
    cashLeft -= size;
    exposureLeft -= size;
    return true;
  };

  // ---- winner adds ----
  if (!mainStopped) {
    for (const p of held) {
      if (orders.length >= MAX_ORDERS) break;
      const m = meta.get(p.mint);
      const s = mints.get(p.mint);
      if (!m || !s || m.kind !== "main") continue;
      if (pendingMints.has(p.mint) || m.tranches >= 5) continue;
      if (p.mult < 1.15 || t - m.lastAddT < 90) continue;
      if (s.realReserveSol < 8 || s.realReserveSol > 90 || s.completed) continue;
      if (!demandOk(s, t)) continue;
      if (tryBuy(p.mint, probeSol(s.realReserveSol, equity))) {
        m.tranches += 1;
        m.lastAddT = t;
      }
    }
  }

  // ---- main sleeve: mature dip + broad demand ----
  if (!mainStopped && openCount < MAX_POSITIONS) {
    interface Cand { mint: string; score: number; reserve: number; }
    const cands: Cand[] = [];
    for (const [mint, s] of mints) {
      if (heldNow.has(mint) || pendingMints.has(mint) || s.completed) continue;
      if (t < s.cooldownUntil) continue;
      if (t - s.born < 720) continue;
      if (s.realReserveSol < 8 || s.realReserveSol > 90) continue;
      if (s.price <= 0 || s.peakPrice <= 0) continue;
      const dip = s.price / s.peakPrice;
      if (dip < 0.30 || dip > 0.60) continue;
      const mom = momentum300(s, t);
      if (mom < -0.30 || mom > 0.90) continue;
      const f = demandOk(s, t);
      if (!f) continue;
      cands.push({ mint, score: f.net * f.share * Math.min(f.buyers, 30), reserve: s.realReserveSol });
    }
    cands.sort((a, b) => (b.score - a.score) || (a.mint < b.mint ? -1 : 1));
    for (const c of cands) {
      if (openCount >= MAX_POSITIONS || orders.length >= MAX_ORDERS) break;
      const want = probeSol(c.reserve, equity);
      if (want < 0.05) continue;
      if (tryBuy(c.mint, want)) {
        meta.set(c.mint, { kind: "main", entryT: t, tranches: 1, lastAddT: t, peakMult: 1, banked: 0 });
        openCount += 1;
      }
    }
  }

  // ---- filler sleeve: guardrail pace toward 26 distinct round trips ----
  const fillerOpen = held.filter((p) => meta.get(p.mint)?.kind === "filler").length;
  const paceTarget = Math.min(26, 2 + (26 * elapsed) / WINDOW_SEC);
  const fillerDone = roundTripped.size;
  if (fillerDone + fillerOpen < paceTarget && fillerOpen < 3 && openCount < MAX_POSITIONS) {
    interface Cand { mint: string; score: number; }
    const cands: Cand[] = [];
    for (const [mint, s] of mints) {
      if (heldNow.has(mint) || pendingMints.has(mint) || s.completed) continue;
      if (roundTripped.has(mint) || qualifyingBuys.has(mint)) continue;
      if (t < s.cooldownUntil) continue;
      if (t - s.born < 90) continue;
      if (s.realReserveSol < 8) continue;
      if (s.price <= 0 || s.peakPrice <= 0) continue;
      if (s.price / s.peakPrice < 0.25) continue;
      const mom = momentum300(s, t);
      if (mom < -0.40 || mom > 1.5) continue;
      const f = flow180(s, t);
      if (f.buyers < 4 || f.net <= 0 || f.share < 0.55) continue;
      cands.push({ mint, score: f.net * f.share * Math.min(f.buyers, 20) });
    }
    cands.sort((a, b) => (b.score - a.score) || (a.mint < b.mint ? -1 : 1));
    let slots = Math.min(3 - fillerOpen, MAX_POSITIONS - openCount);
    // Keep at least one slot free for the main sleeve unless pace is behind.
    if (fillerDone + fillerOpen >= paceTarget - 1 && slots > 1 && openCount < MAX_POSITIONS - 1) {
      slots = Math.min(slots, MAX_POSITIONS - 1 - openCount);
    }
    for (const c of cands) {
      if (slots <= 0 || orders.length >= MAX_ORDERS) break;
      const s = mints.get(c.mint);
      if (!s) continue;
      const want = Math.min(0.013, s.realReserveSol * 0.009);
      if (tryBuy(c.mint, want)) {
        meta.set(c.mint, { kind: "filler", entryT: t, tranches: 1, lastAddT: t, peakMult: 1, banked: 0 });
        openCount += 1;
        slots -= 1;
      }
    }
  }

  return orders.slice(0, MAX_ORDERS);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    idx = buffer.indexOf("\n");
    if (!line) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === "batch") {
      let orders: Order[] = [];
      try { orders = handleBatch(msg); } catch { orders = []; }
      process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
    }
    // hello and done need no reply
  }
});
