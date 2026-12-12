import { readFileSync } from 'fs';
import { join } from 'path';

const doc = readFileSync(join(__dirname, '..', 'docs', 'agent-pipeline.md'), 'utf8');

describe('docs/agent-pipeline.md observability section', () => {
  it('replaces the planned section with a live Observability section', () => {
    expect(doc).not.toContain('## Planned Observability');
    const start = doc.indexOf('## Observability');
    const end = doc.indexOf('## Model Analytics And Routing Roadmap');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const section = doc.slice(start, end);
    for (const s of ['scripts/langfuse_trace.py', 'run-total', 'agent-reconcile', 'LANGFUSE_PUBLIC_KEY', '`outcome`', '`merged`', '`attempt`']) {
      expect(section).toContain(s);
    }
  });
});
