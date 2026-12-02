import { describe, expect, it } from 'vitest';
import { agentPrompt } from '../ui/agent-prompt.js';

const base = { id: 'abc-123', method: 'POST', path: '/webhooks/stripe' };

describe('agentPrompt', () => {
  it('asks the agent to find and fix a crash', () => {
    expect(agentPrompt({ ...base, responseStatus: 503 })).toBe(
      'Use Kera to inspect request abc-123 (POST /webhooks/stripe, failed with 503).\n' +
        'Find why my handler crashed, fix it, then replay the request to confirm.',
    );
  });

  it('asks the agent about a rejection', () => {
    expect(agentPrompt({ ...base, responseStatus: 422 })).toBe(
      'Use Kera to inspect request abc-123 (POST /webhooks/stripe, was rejected with 422).\n' +
        'Find why my handler rejected it, fix it if needed, then replay the request to confirm.',
    );
  });

  it('asks the agent why the app was unreachable', () => {
    expect(agentPrompt({ ...base, responseStatus: null })).toBe(
      'Use Kera to inspect request abc-123 (POST /webhooks/stripe, never reached my app).\n' +
        'Check why my app was unreachable, then replay the request to confirm.',
    );
  });

  it('asks the agent to check a request that worked', () => {
    expect(agentPrompt({ ...base, responseStatus: 200 })).toBe(
      'Use Kera to inspect request abc-123 (POST /webhooks/stripe, succeeded with 200).\n' +
        'Check that my handler behaves as expected.',
    );
  });

  it('includes markup in the path literally, because the prompt is plain text', () => {
    expect(
      agentPrompt({ ...base, path: '/x<script>alert(1)</script>', responseStatus: 500 }),
    ).toContain('POST /x<script>alert(1)</script>, failed with 500');
  });
});
