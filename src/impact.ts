// Transitive impact analysis and PageRank-style risk propagation

import { CallGraph, FunctionNode, CallEdge, ImpactResult } from './graph';

/**
 * BFS from changed functions through reverse call graph.
 * Returns all transitive callers with depth info.
 */
export function findTransitiveCallers(
  graph: CallGraph,
  startNodeId: string
): { nodeId: string; depth: number }[] {
  const visited = new Map<string, number>(); // nodeId → depth
  const queue: { nodeId: string; depth: number }[] = [{ nodeId: startNodeId, depth: 0 }];
  visited.set(startNodeId, 0);

  while (queue.length > 0) {
    const { nodeId, depth } = queue.shift()!;
    const callers = graph.reverseEdges.get(nodeId) || [];

    for (const edge of callers) {
      const callerId = edge.caller.id;
      if (!visited.has(callerId)) {
        visited.set(callerId, depth + 1);
        queue.push({ nodeId: callerId, depth: depth + 1 });
      }
    }
  }

  // Remove the start node itself
  visited.delete(startNodeId);
  return Array.from(visited.entries()).map(([nodeId, depth]) => ({ nodeId, depth }));
}

/**
 * PageRank-style risk propagation.
 * Changed functions start with base risk, propagated to callers weighted by edge frequency.
 */
export function propagateRisk(
  graph: CallGraph,
  changedNodeIds: string[],
  iterations: number = 10,
  dampingFactor: number = 0.85
): Map<string, number> {
  const risk = new Map<string, number>();

  // Initialize: changed nodes get base risk of 1.0
  for (const id of graph.nodes.keys()) {
    risk.set(id, changedNodeIds.includes(id) ? 1.0 : 0);
  }

  for (let i = 0; i < iterations; i++) {
    const newRisk = new Map<string, number>();

    for (const [nodeId] of graph.nodes) {
      let incomingRisk = 0;

      // Risk flows from callees to callers (via forward edges to this node as callee)
      const callerEdges = graph.reverseEdges.get(nodeId) || [];
      // Actually we want: if this node CALLS something risky, risk flows up
      // So we propagate from callee → caller via reverse edges

      // Forward: this node's callees contribute risk to this node
      const calleeEdges = graph.forwardEdges.get(nodeId) || [];
      for (const edge of calleeEdges) {
        const calleeRisk = risk.get(edge.callee.id) || 0;
        const totalFreq = getTotalOutFrequency(graph, edge.callee.id);
        incomingRisk += calleeRisk * (edge.frequency / Math.max(totalFreq, 1));
      }

      const baseRisk = changedNodeIds.includes(nodeId) ? 1.0 : 0;
      newRisk.set(nodeId, baseRisk + dampingFactor * incomingRisk);
    }

    for (const [k, v] of newRisk) risk.set(k, v);
  }

  return risk;
}

function getTotalOutFrequency(graph: CallGraph, nodeId: string): number {
  const edges = graph.reverseEdges.get(nodeId) || [];
  return edges.reduce((sum, e) => sum + e.frequency, 0) || 1;
}

/**
 * Find all entry points affected by a changed function.
 */
export function findAffectedEntryPoints(
  graph: CallGraph,
  startNodeId: string
): FunctionNode[] {
  const callers = findTransitiveCallers(graph, startNodeId);
  const entryPoints: FunctionNode[] = [];

  // Check if the start node itself is an entry point
  const startNode = graph.nodes.get(startNodeId);
  if (startNode?.entryPoint) entryPoints.push(startNode);

  for (const { nodeId } of callers) {
    const node = graph.nodes.get(nodeId);
    if (node?.entryPoint) {
      entryPoints.push(node);
    }
  }

  return entryPoints;
}

/**
 * Estimate daily calls based on edge frequencies and a multiplier.
 */
export function estimateDailyCalls(
  graph: CallGraph,
  nodeId: string,
  multiplier: number = 86400 // scale per-second to daily
): number {
  const edges = graph.reverseEdges.get(nodeId) || [];
  const totalFreq = edges.reduce((sum, e) => sum + e.frequency, 0);
  return totalFreq * multiplier;
}

/**
 * Compute a 0-100 risk score for a single changed function.
 */
export function computeFunctionRisk(
  transitiveCallerCount: number,
  affectedEndpointCount: number,
  estimatedDailyCalls: number,
  pageRankScore: number
): number {
  // Normalize components
  const depthScore = Math.min(transitiveCallerCount / 50, 1) * 30;
  const endpointScore = Math.min(affectedEndpointCount / 5, 1) * 25;
  const trafficScore = Math.min(estimatedDailyCalls / 1_000_000, 1) * 25;
  const prScore = Math.min(pageRankScore, 1) * 20;

  return Math.round(Math.min(depthScore + endpointScore + trafficScore + prScore, 100));
}

/**
 * Get risk level from score.
 */
export function riskLevel(score: number): 'low' | 'medium' | 'high' | 'critical' {
  if (score >= 80) return 'critical';
  if (score >= 60) return 'high';
  if (score >= 30) return 'medium';
  return 'low';
}

/**
 * Get recommendation based on risk score.
 */
export function getRecommendation(score: number): string {
  if (score >= 80) return 'staging + canary deployment recommended';
  if (score >= 60) return 'thorough testing and staged rollout recommended';
  if (score >= 30) return 'standard testing sufficient, monitor after deploy';
  return 'low risk — standard deployment';
}

/**
 * Build full impact analysis for changed functions.
 */
export function analyzeImpact(
  graph: CallGraph,
  changedNodes: FunctionNode[],
  dailyCallMultiplier: number = 86400
): { impacts: ImpactResult[]; safeChanges: string[] } {
  const changedIds = changedNodes.map(n => n.id);
  const riskScores = propagateRisk(graph, changedIds);
  const impacts: ImpactResult[] = [];
  const safeChanges: string[] = [];

  for (const node of changedNodes) {
    const callers = findTransitiveCallers(graph, node.id);
    const directCallers = (graph.reverseEdges.get(node.id) || []).length;
    const entryPoints = findAffectedEntryPoints(graph, node.id);
    const dailyCalls = estimateDailyCalls(graph, node.id, dailyCallMultiplier);
    const prScore = riskScores.get(node.id) || 0;

    const risk = computeFunctionRisk(
      callers.length,
      entryPoints.length,
      dailyCalls,
      prScore
    );

    if (callers.length === 0 && directCallers === 0) {
      safeChanges.push(`${node.file}:${node.name} — no callers affected`);
    } else {
      impacts.push({
        function: node.name,
        file: node.file,
        direct_callers: directCallers,
        transitive_callers: callers.length,
        affected_endpoints: entryPoints
          .filter(ep => ep.entryPoint?.route)
          .map(ep => ep.entryPoint!.route!),
        estimated_daily_calls: dailyCalls,
        risk,
        recommendation: getRecommendation(risk),
      });
    }
  }

  // Sort by risk descending
  impacts.sort((a, b) => b.risk - a.risk);

  return { impacts, safeChanges };
}
