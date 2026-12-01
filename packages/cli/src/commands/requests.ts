import { integer, jsonOption, parseCommand, statusFilter } from '../input.js';
import { json, row, tableHeader, useColor, write } from '../output.js';
import { openTraffic } from '../traffic.js';

export function requests(args: string[]): void {
  const { values } = parseCommand(args, {
    ...jsonOption,
    limit: { type: 'string' },
    status: { type: 'string' },
    provider: { type: 'string' },
    path: { type: 'string' },
  });
  const limit = integer(values.limit ?? '20', 1, 1000, '--limit');
  const status = values.status === undefined ? {} : statusFilter(values.status);
  const traffic = openTraffic();
  try {
    const items = traffic.service.listRequests({
      limit,
      ...status,
      ...(values.provider !== undefined && { provider: values.provider }),
      ...(values.path !== undefined && { pathContains: values.path }),
    });
    write(
      values.json
        ? json(items)
        : items.length
          ? [tableHeader(), ...items.map((item) => row(item, useColor()))].join('\n')
          : 'No captured requests match.',
    );
  } finally {
    traffic.close();
  }
}
