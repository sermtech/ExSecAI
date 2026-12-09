// LIBB-04: /graph/analysis answered 500 on both servers. analyzeCommunities ran
// EXACT betweenness centrality (Brandes, O(V*E)) synchronously in the memory
// host. On a graph the live root's size (14,326 nodes / 32,114 edges, read from
// GET /api/memory/graph/stats on 2026-10-27) that is minutes of blocked event
// loop against the proxy's 10 s READ deadline, so the call timed out (500), and
// every other read queued behind it timed out too (the "intermittent"
// entity/path/search 500s). analyzeImpact ran the same full computation to read
// ONE node's score.
import { test } from 'node:test';
import assert from 'node:assert';
import { MemoryGraph, approxBetweenness, BETWEENNESS_PIVOTS } from '../scripts/core/memory-graph.js';
import betweennessCentrality from 'graphology-metrics/centrality/betweenness.js';

function syntheticGraph(n, e, seed = 42) {
  let s = seed;
  // mulberry32: an LCG in plain doubles loses precision and cycles, which once
  // hung this generator (it could not find enough distinct pairs).
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const entities = Array.from({ length: n }, (_, i) => ({ entity_id: `e${i}`, entity_name: `E ${i}`, entity_type: 'topic' }));
  const rels = [];
  const seen = new Set();
  while (rels.length < e) {
    const a = Math.floor(rnd() * n);
    const b = rnd() < 0.5 ? Math.floor(rnd() * Math.min(300, n)) : Math.floor(rnd() * n);
    if (a === b) continue;
    const k = a < b ? `${a},${b}` : `${b},${a}`;
    if (seen.has(k)) continue;
    seen.add(k);
    rels.push({ source_entity: `e${a}`, target_entity: `e${b}`, keywords: '', description: '', weight: 1 + (rels.length % 3) });
  }
  const g = new MemoryGraph();
  g.buildFromData(entities, rels);
  return g;
}

test('approxBetweenness is EXACT when the graph has no more nodes than pivots', () => {
  const g = syntheticGraph(100, 300);
  assert.ok(g.graph.order <= BETWEENNESS_PIVOTS);
  const exact = betweennessCentrality(g.graph, { normalized: true });
  const approx = approxBetweenness(g.graph);
  for (const id of Object.keys(exact)) {
    assert.ok(Math.abs(exact[id] - approx[id]) < 1e-12, `${id}: ${exact[id]} vs ${approx[id]}`);
  }
});

test('approxBetweenness ranks the same top nodes as the exact measure on a larger graph', () => {
  const g = syntheticGraph(1500, 3500);
  const exact = betweennessCentrality(g.graph, { normalized: true });
  const approx = approxBetweenness(g.graph);
  const top = (m) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id]) => id);
  const overlap = top(exact).filter(id => top(approx).includes(id)).length;
  // An ESTIMATE: 7 of the exact top 10 at 256 pivots on this graph (measured
  // 2026-10-27; its 300 hubs have near-equal centrality, so ranks are noisy).
  assert.ok(overlap >= 6, `top-10 overlap ${overlap}`);
});

test('analyzeCommunities and analyzeImpact finish well inside the 10 s READ deadline at live size', { timeout: 60_000 }, async (tc) => {
  const g = syntheticGraph(14326, 32114);
  let t = Date.now();
  const analysis = await g.analyzeCommunities();
  const analysisMs = Date.now() - t;
  assert.ok(analysis.communities.length > 0);
  assert.ok(Array.isArray(analysis.bridges) && Array.isArray(analysis.gaps));
  t = Date.now();
  const impact = await g.analyzeImpact('e1');
  const impactMs = Date.now() - t;
  assert.ok(impact.impactScore >= 0 && impact.impactScore <= 1);
  tc.diagnostic(`analysisMs=${analysisMs} impactMs=${impactMs}`);
  assert.ok(analysisMs < 5000, `analysis took ${analysisMs} ms`);
  assert.ok(impactMs < 5000, `impact took ${impactMs} ms`);
});
