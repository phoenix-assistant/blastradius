import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import {
  createEmptyGraph,
  addNode,
  addEdge,
  FunctionNode,
  CallGraph,
  mergeGraphs,
} from '../src/graph';
import {
  findTransitiveCallers,
  propagateRisk,
  findAffectedEntryPoints,
  computeFunctionRisk,
  analyzeImpact,
  riskLevel,
  getRecommendation,
} from '../src/impact';
import { parseDiffForFiles } from '../src/parser';

function makeNode(name: string, file: string = 'src/test.ts', entryPoint?: FunctionNode['entryPoint']): FunctionNode {
  return { name, file, id: `${file}:${name}`, entryPoint };
}

function buildTestGraph(): CallGraph {
  const graph = createEmptyGraph();
  const handler = makeNode('handleCheckout', 'src/api.ts', { type: 'api-endpoint', route: '/api/checkout' });
  const process = makeNode('processPayment', 'src/payments.ts');
  const validate = makeNode('validateCard', 'src/payments.ts');
  const log = makeNode('logTransaction', 'src/logger.ts');
  const format = makeNode('formatDate', 'src/utils.ts');

  // handler → process → validate
  // handler → log
  // format has no callers
  addEdge(graph, { caller: handler, callee: process, frequency: 100 });
  addEdge(graph, { caller: process, callee: validate, frequency: 100 });
  addEdge(graph, { caller: handler, callee: log, frequency: 100 });

  addNode(graph, format);

  return graph;
}

describe('CallGraph', () => {
  it('should create empty graph', () => {
    const g = createEmptyGraph();
    assert.equal(g.nodes.size, 0);
  });

  it('should add nodes and edges', () => {
    const g = buildTestGraph();
    assert.equal(g.nodes.size, 5);
    assert.equal(g.forwardEdges.get('src/api.ts:handleCheckout')?.length, 2);
  });

  it('should merge graphs', () => {
    const a = createEmptyGraph();
    const b = createEmptyGraph();
    addNode(a, makeNode('foo', 'a.ts'));
    addNode(b, makeNode('bar', 'b.ts'));
    const merged = mergeGraphs(a, b);
    assert.equal(merged.nodes.size, 2);
  });
});

describe('Transitive Impact', () => {
  it('should find direct callers', () => {
    const g = buildTestGraph();
    const callers = findTransitiveCallers(g, 'src/payments.ts:processPayment');
    assert.ok(callers.some(c => c.nodeId === 'src/api.ts:handleCheckout'));
  });

  it('should find transitive callers through chain', () => {
    const g = buildTestGraph();
    const callers = findTransitiveCallers(g, 'src/payments.ts:validateCard');
    assert.equal(callers.length, 2); // processPayment + handleCheckout
    assert.ok(callers.some(c => c.nodeId === 'src/api.ts:handleCheckout' && c.depth === 2));
  });

  it('should return empty for isolated nodes', () => {
    const g = buildTestGraph();
    const callers = findTransitiveCallers(g, 'src/utils.ts:formatDate');
    assert.equal(callers.length, 0);
  });
});

describe('Risk Propagation', () => {
  it('should assign base risk to changed nodes', () => {
    const g = buildTestGraph();
    const risk = propagateRisk(g, ['src/payments.ts:validateCard']);
    assert.ok((risk.get('src/payments.ts:validateCard') || 0) >= 1.0);
  });

  it('should propagate risk to callers', () => {
    const g = buildTestGraph();
    const risk = propagateRisk(g, ['src/payments.ts:validateCard']);
    const processRisk = risk.get('src/payments.ts:processPayment') || 0;
    assert.ok(processRisk > 0, 'processPayment should have propagated risk');
  });

  it('should not propagate to unconnected nodes', () => {
    const g = buildTestGraph();
    const risk = propagateRisk(g, ['src/payments.ts:validateCard']);
    const formatRisk = risk.get('src/utils.ts:formatDate') || 0;
    assert.equal(formatRisk, 0);
  });
});

describe('Entry Point Detection', () => {
  it('should find affected API endpoints', () => {
    const g = buildTestGraph();
    const eps = findAffectedEntryPoints(g, 'src/payments.ts:validateCard');
    assert.ok(eps.some(ep => ep.entryPoint?.route === '/api/checkout'));
  });

  it('should return empty for leaf with no entry point callers', () => {
    const g = buildTestGraph();
    const eps = findAffectedEntryPoints(g, 'src/utils.ts:formatDate');
    assert.equal(eps.length, 0);
  });
});

describe('Risk Scoring', () => {
  it('should compute low risk for isolated function', () => {
    const score = computeFunctionRisk(0, 0, 0, 0);
    assert.equal(score, 0);
  });

  it('should compute high risk for heavily called function', () => {
    const score = computeFunctionRisk(50, 5, 2_000_000, 1.0);
    assert.ok(score >= 80, `Expected >= 80, got ${score}`);
  });

  it('should cap at 100', () => {
    const score = computeFunctionRisk(200, 20, 10_000_000, 5.0);
    assert.equal(score, 100);
  });
});

describe('Risk Level', () => {
  it('should classify levels correctly', () => {
    assert.equal(riskLevel(10), 'low');
    assert.equal(riskLevel(40), 'medium');
    assert.equal(riskLevel(70), 'high');
    assert.equal(riskLevel(90), 'critical');
  });
});

describe('Recommendation', () => {
  it('should recommend canary for critical risk', () => {
    assert.ok(getRecommendation(85).includes('canary'));
  });

  it('should recommend standard for low risk', () => {
    assert.ok(getRecommendation(10).includes('standard'));
  });
});

describe('Diff Parsing', () => {
  it('should extract files from git diff', () => {
    const diff = `diff --git a/src/payments.ts b/src/payments.ts
index abc123..def456 100644
--- a/src/payments.ts
+++ b/src/payments.ts
@@ -10,3 +10,4 @@
 some code
+new line
diff --git a/src/auth.ts b/src/auth.ts
--- a/src/auth.ts
+++ b/src/auth.ts
`;
    const files = parseDiffForFiles(diff);
    assert.ok(files.includes('src/payments.ts'));
    assert.ok(files.includes('src/auth.ts'));
  });
});

describe('Full Analysis', () => {
  it('should produce complete analysis for changed functions', () => {
    const g = buildTestGraph();
    const changedNodes = [g.nodes.get('src/payments.ts:validateCard')!];
    const { impacts, safeChanges } = analyzeImpact(g, changedNodes);
    assert.equal(impacts.length, 1);
    assert.equal(impacts[0].function, 'validateCard');
    assert.ok(impacts[0].risk >= 0);
  });

  it('should mark isolated functions as safe', () => {
    const g = buildTestGraph();
    const changedNodes = [g.nodes.get('src/utils.ts:formatDate')!];
    const { impacts, safeChanges } = analyzeImpact(g, changedNodes);
    assert.ok(safeChanges.length > 0);
    assert.ok(safeChanges[0].includes('formatDate'));
  });
});
