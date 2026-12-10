import { it } from 'vitest';
import { Host } from '../src/shared/host';
import { AiTeam } from '../src/bots/ai';
import { kindRole } from '../src/shared/orders';
import type { Role } from '../src/shared/types';
it('diag', () => {
  const h = new Host({ seed: 1002, mode: 'ai' });
  h.addPlayer('ai', 'AI', 'board');
  const team = new AiTeam(h, 'pro');
  for (const r of ['board', 'fry', 'counter'] as Role[]) team.enabled[r] = true;
  h.state.money = 1e9; h.startDay(2); h.apply('ai', { type: 'ready', on: true });
  const miss: Record<string, number> = {};
  const waste: Record<string, number> = {};
  const orig = h.apply.bind(h);
  h.apply = (pid, op, seq) => { if (op.type === 'stat.waste') waste[op.ingredientId] = (waste[op.ingredientId] ?? 0) + op.qty; return orig(pid, op, seq); };
  h.on((e) => { if (e.type === 'order.failed') { const o = h.state.orders[e.orderId]; const bag = h.state.bags[o.id] ?? []; const roles = new Set<string>(); for (const l of o.lines) { const have = h.state.pass.filter(p=>p.kind===l.kind).length + bag.filter(k=>k===l.kind).length; if (have < l.qty) roles.add(kindRole(l.kind)); } const k=[...roles].sort().join('+')||'packing'; miss[k]=(miss[k]??0)+1; } });
  let t = 0; const samples: string[] = [];
  while (h.state.phase !== 'settlement' && h.state.phase !== 'gameover' && t < 20000) { h.update(0.1); team.tick(0.1); t++;
    if (t % 1500 === 0) { const open = Object.values(h.state.orders).filter(o=>o.state==='open').length; samples.push(`t${h.state.clock|0} open${open} line${h.state.line.length} pass${h.state.pass.length} phu${h.state.phu.map(p=>p.patties.length).join('/')}`); } }
  console.log(miss, waste, 'phuExpired', h.state.dayStats.wasted - Object.values(waste).reduce((a,b)=>a+b,0), samples.join('\n'));
}, 60000);
