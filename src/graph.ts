// Call graph types and core data structures

export interface CallEdge {
  caller: FunctionNode;
  callee: FunctionNode;
  frequency: number; // runtime call frequency (default 1 for static-only)
}

export interface FunctionNode {
  name: string;
  file: string;
  line?: number;
  /** Unique key: file:name */
  id: string;
  entryPoint?: EntryPointInfo;
}

export interface EntryPointInfo {
  type: 'api-endpoint' | 'event-handler' | 'cron-job' | 'cli-command' | 'export';
  route?: string;
}

export interface CallGraph {
  nodes: Map<string, FunctionNode>;
  /** callee-id → caller edges (reverse graph for impact analysis) */
  reverseEdges: Map<string, CallEdge[]>;
  /** caller-id → callee edges (forward graph) */
  forwardEdges: Map<string, CallEdge[]>;
}

export interface ImpactResult {
  function: string;
  file: string;
  direct_callers: number;
  transitive_callers: number;
  affected_endpoints: string[];
  estimated_daily_calls: number;
  risk: number;
  recommendation: string;
}

export interface AnalysisResult {
  changed_functions: number;
  risk_score: number;
  risk_level: 'low' | 'medium' | 'high' | 'critical';
  impacts: ImpactResult[];
  safe_changes: string[];
}

export interface AnalyzeOptions {
  changedFiles?: string[];
  diff?: string;
  tracePath?: string;
  dailyCallMultiplier?: number;
}

export function createEmptyGraph(): CallGraph {
  return {
    nodes: new Map(),
    reverseEdges: new Map(),
    forwardEdges: new Map(),
  };
}

export function addNode(graph: CallGraph, node: FunctionNode): void {
  graph.nodes.set(node.id, node);
}

export function addEdge(graph: CallGraph, edge: CallEdge): void {
  // Ensure nodes exist
  addNode(graph, edge.caller);
  addNode(graph, edge.callee);

  // Forward edge
  const fwd = graph.forwardEdges.get(edge.caller.id) || [];
  fwd.push(edge);
  graph.forwardEdges.set(edge.caller.id, fwd);

  // Reverse edge
  const rev = graph.reverseEdges.get(edge.callee.id) || [];
  rev.push(edge);
  graph.reverseEdges.set(edge.callee.id, rev);
}

export function mergeGraphs(a: CallGraph, b: CallGraph): CallGraph {
  const merged = createEmptyGraph();
  for (const [id, node] of a.nodes) merged.nodes.set(id, node);
  for (const [id, node] of b.nodes) merged.nodes.set(id, node);

  for (const [id, edges] of a.forwardEdges) {
    merged.forwardEdges.set(id, [...edges]);
  }
  for (const [id, edges] of b.forwardEdges) {
    const existing = merged.forwardEdges.get(id) || [];
    merged.forwardEdges.set(id, [...existing, ...edges]);
  }

  for (const [id, edges] of a.reverseEdges) {
    merged.reverseEdges.set(id, [...edges]);
  }
  for (const [id, edges] of b.reverseEdges) {
    const existing = merged.reverseEdges.get(id) || [];
    merged.reverseEdges.set(id, [...existing, ...edges]);
  }

  return merged;
}
