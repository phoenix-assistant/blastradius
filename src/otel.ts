// OpenTelemetry trace JSON ingestion
// Builds a call graph with real call frequencies from trace spans

import * as fs from 'fs';
import { CallGraph, FunctionNode, createEmptyGraph, addEdge } from './graph';

interface OTelSpan {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name: string;
  attributes?: Record<string, any>;
  kind?: number;
}

interface OTelTrace {
  resourceSpans?: Array<{
    scopeSpans?: Array<{
      spans?: OTelSpan[];
    }>;
  }>;
  // Also support flat array of spans
  spans?: OTelSpan[];
}

function extractSpans(data: OTelTrace): OTelSpan[] {
  if (data.spans) return data.spans;
  const spans: OTelSpan[] = [];
  for (const rs of data.resourceSpans || []) {
    for (const ss of rs.scopeSpans || []) {
      for (const span of ss.spans || []) {
        spans.push(span);
      }
    }
  }
  return spans;
}

function spanToNode(span: OTelSpan): FunctionNode {
  const attrs = span.attributes || {};
  const file = attrs['code.filepath'] || attrs['code.namespace'] || 'unknown';
  const name = attrs['code.function'] || span.name;
  return {
    name,
    file,
    id: `${file}:${name}`,
  };
}

export function buildGraphFromTraces(tracePath: string): CallGraph {
  const graph = createEmptyGraph();
  const content = fs.readFileSync(tracePath, 'utf-8');
  const data: OTelTrace = JSON.parse(content);
  const spans = extractSpans(data);

  // Build span-id → span map
  const spanMap = new Map<string, OTelSpan>();
  for (const span of spans) {
    if (span.spanId) spanMap.set(span.spanId, span);
  }

  // Count call edges
  const edgeCounts = new Map<string, { caller: FunctionNode; callee: FunctionNode; count: number }>();

  for (const span of spans) {
    if (!span.parentSpanId) continue;
    const parent = spanMap.get(span.parentSpanId);
    if (!parent) continue;

    const caller = spanToNode(parent);
    const callee = spanToNode(span);
    const key = `${caller.id}->${callee.id}`;

    const existing = edgeCounts.get(key);
    if (existing) {
      existing.count++;
    } else {
      edgeCounts.set(key, { caller, callee, count: 1 });
    }
  }

  for (const { caller, callee, count } of edgeCounts.values()) {
    addEdge(graph, { caller, callee, frequency: count });
  }

  return graph;
}
