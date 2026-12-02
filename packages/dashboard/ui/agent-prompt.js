import { outcome } from './request-list-model.js';

/**
 * @param {Pick<import('@kera-internal/core').RequestListItem, 'id' | 'method' | 'path' | 'responseStatus'>} request
 * @returns {string}
 */
export function agentPrompt({ id, method, path, responseStatus }) {
  const subject = `Use Kera to inspect request ${id} (${method} ${path}, `;
  switch (outcome({ responseStatus })) {
    case 'crashed':
      return `${subject}failed with ${responseStatus}).\nFind why my handler crashed, fix it, then replay the request to confirm.`;
    case 'rejected':
      return `${subject}was rejected with ${responseStatus}).\nFind why my handler rejected it, fix it if needed, then replay the request to confirm.`;
    case 'no-response':
      return `${subject}never reached my app).\nCheck why my app was unreachable, then replay the request to confirm.`;
    default:
      return `${subject}succeeded with ${responseStatus}).\nCheck that my handler behaves as expected.`;
  }
}
