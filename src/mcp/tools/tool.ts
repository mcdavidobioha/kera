import { ToolSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

const maxResultBytes = 64 * 1024;

type ToolData = { ok: boolean; [key: string]: unknown };

export interface RegisteredTool {
  definition: Tool;
  call(input: unknown): Promise<CallToolResult>;
}

export function toolError(code: string, message: string) {
  return { ok: false, error: { code, message } };
}

export function toolResult(result: ToolData): CallToolResult {
  const text = JSON.stringify(result);
  if (Buffer.byteLength(text) > maxResultBytes) {
    return toolResult(
      toolError('OUTPUT_LIMIT', 'The result exceeded the MCP output limit. Try a smaller request.'),
    );
  }
  return { content: [{ type: 'text', text }], structuredContent: result, isError: !result.ok };
}

export function defineTool<Args>(
  tool: Omit<Tool, 'inputSchema'>,
  schema: z.ZodType<Args, z.ZodTypeDef, unknown>,
  execute: (args: Args) => ToolData | Promise<ToolData>,
): RegisteredTool {
  const inputSchema = zodToJsonSchema(schema, { $refStrategy: 'none' });
  delete inputSchema.$schema;
  return {
    definition: ToolSchema.parse({ ...tool, inputSchema }),
    async call(input) {
      try {
        const args = schema.safeParse(input === undefined ? {} : input);
        if (!args.success) {
          return toolResult(
            toolError(
              'INVALID_ARGUMENTS',
              'Check the tool schema for required fields, types, and limits.',
            ),
          );
        }
        return toolResult(await execute(args.data));
      } catch {
        console.error(`Kera could not complete ${tool.name}.`);
        return toolResult(
          toolError(
            'OPERATION_FAILED',
            'Kera could not complete the operation. Check the server diagnostics before retrying.',
          ),
        );
      }
    },
  };
}
