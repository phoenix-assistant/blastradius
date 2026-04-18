// Main API entry point

import * as fs from 'fs';
import { AnalysisResult, AnalyzeOptions, CallGraph } from './graph';
import { buildCallGraphFromDir, getChangedFunctions, parseDiffForFiles } from './parser';
import { buildGraphFromTraces } from './otel';
import { analyzeImpact, riskLevel } from './impact';
import { mergeGraphs } from './graph';

export { CallGraph, FunctionNode, ImpactResult, AnalysisResult, AnalyzeOptions } from './graph';
export { buildCallGraphFromDir, getChangedFunctions, parseDiffForFiles } from './parser';
export { buildGraphFromTraces } from './otel';
export {
  findTransitiveCallers,
  propagateRisk,
  findAffectedEntryPoints,
  computeFunctionRisk,
  analyzeImpact,
  riskLevel,
  getRecommendation,
} from './impact';

/**
 * Analyze the blast radius of code changes.
 *
 * @param dir - Project directory to analyze
 * @param options - Analysis options
 * @returns Analysis result with risk scores and impact details
 */
export function analyze(dir: string, options: AnalyzeOptions = {}): AnalysisResult {
  // Build static call graph
  let graph: CallGraph = buildCallGraphFromDir(dir);

  // Optionally merge with runtime traces
  if (options.tracePath && fs.existsSync(options.tracePath)) {
    const traceGraph = buildGraphFromTraces(options.tracePath);
    graph = mergeGraphs(graph, traceGraph);
  }

  // Determine changed files
  let changedFiles: string[] = options.changedFiles || [];
  if (options.diff) {
    changedFiles = [...changedFiles, ...parseDiffForFiles(options.diff)];
  }

  if (changedFiles.length === 0) {
    return {
      changed_functions: 0,
      risk_score: 0,
      risk_level: 'low',
      impacts: [],
      safe_changes: [],
    };
  }

  // Find changed functions
  const changedNodes = getChangedFunctions(graph, changedFiles);

  if (changedNodes.length === 0) {
    return {
      changed_functions: 0,
      risk_score: 0,
      risk_level: 'low',
      impacts: [],
      safe_changes: changedFiles.map(f => `${f} — no functions detected`),
    };
  }

  // Analyze impact
  const { impacts, safeChanges } = analyzeImpact(
    graph,
    changedNodes,
    options.dailyCallMultiplier
  );

  // Overall risk score: max of individual risks
  const overallRisk = impacts.length > 0
    ? Math.max(...impacts.map(i => i.risk))
    : 0;

  return {
    changed_functions: changedNodes.length,
    risk_score: overallRisk,
    risk_level: riskLevel(overallRisk),
    impacts,
    safe_changes: safeChanges,
  };
}
