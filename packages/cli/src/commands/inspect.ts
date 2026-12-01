import { jsonOption, parseCommand, requestId } from '../input.js';
import { json, write } from '../output.js';
import { openTraffic } from '../traffic.js';

export function inspect(args: string[]): void {
  const { values, positionals } = parseCommand(
    args,
    { ...jsonOption, raw: { type: 'boolean' } },
    1,
  );
  const id = requestId(positionals[0]);
  const traffic = openTraffic();
  try {
    const result = traffic.service.inspectRequest(id, { raw: values.raw ?? false });
    if (values.json) write(json(result));
    else if (result.ok) write(json(result.request, true));
    else console.error(result.error.message);
    if (!result.ok) process.exitCode = 1;
  } finally {
    traffic.close();
  }
}
