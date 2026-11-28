import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { eventsApiError } from '@auto-invent/core';
import { EVENTS_MCP_URL } from './config';

type ToolInfo = { name: string; description?: string; inputSchema?: { properties?: Record<string, unknown>; required?: string[] } };

export class McpSchemaMismatch extends Error {}

/**
 * An API refusal inside an MCP result. The live server answers a refused call with an ordinary
 * result, `{ "message": "...", "httpStatus": 400 }` and `isError` false, so a refused write
 * looks exactly like a successful one unless the body is read.
 */
export function mcpRefusal(result: unknown): { status: number; message: string } | null {
  if (!result || typeof result !== 'object') return null;
  const { httpStatus, message } = result as { httpStatus?: unknown; message?: unknown };
  if (typeof httpStatus !== 'number' || httpStatus < 400) return null;
  return { status: httpStatus, message: typeof message === 'string' && message ? message : `The Events API answered ${httpStatus}` };
}

/**
 * The live Events MCP server namespaces its tools ("AWSEventsPublicApi-Mcp-prod___GetSchedule").
 * This returns the operation name ("GetSchedule") for any namespaced or plain tool name.
 */
export function bareToolName(name: string): string {
  return name.replace(/^.*___/, '');
}

/**
 * Matches a tool by operation name, whether or not the server namespaces it. Strands anchors
 * regex filters at the start of the name (like Python's re.match), so match from the beginning.
 */
export function toolMatcher(operation: string): RegExp {
  return new RegExp(`^(?:.*___)?${operation}$`);
}

/**
 * App-level client for the official Events MCP server (https://api.awsevents.com/mcp), using the
 * attendee's Builder ID access token. Arguments are checked against each tool's published input
 * schema before calling, so a mismatch falls back to REST instead of failing half-way.
 */
export class EventsMcp {
  private client: Client | null = null;
  private tools: ToolInfo[] = [];
  private tokenUsed: string | null = null;
  lastError: string | null = null;
  connectedAt: number | null = null;

  constructor(
    private readonly getToken: () => Promise<string | undefined>,
    /** Test seam: supply a transport (e.g. in-memory) instead of streamable HTTP. */
    private readonly makeTransport?: (token: string) => Transport,
  ) {}

  private async connect(): Promise<Client> {
    const token = await this.getToken();
    if (!token) throw new Error('Sign in to use the Events MCP server');
    if (this.client && this.tokenUsed === token) return this.client;
    await this.client?.close().catch(() => undefined);
    const transport =
      this.makeTransport?.(token) ??
      new StreamableHTTPClientTransport(new URL(EVENTS_MCP_URL), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    const client = new Client({ name: 'auto-invent', version: '0.1.0' });
    try {
      await client.connect(transport);
      this.tools = (await client.listTools()).tools as ToolInfo[];
      this.client = client;
      this.tokenUsed = token;
      this.connectedAt = Date.now();
      this.lastError = null;
      return client;
    } catch (err) {
      this.lastError = (err as Error).message;
      throw err;
    }
  }

  async listTools(): Promise<ToolInfo[]> {
    await this.connect();
    return this.tools;
  }

  /** Calls a tool after checking our argument names against its input schema. */
  async call<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    const c = await this.connect();
    const tool = this.tools.find((t) => t.name === name) ?? this.tools.find((t) => bareToolName(t.name) === name);
    if (!tool) throw new McpSchemaMismatch(`The Events MCP server has no tool named ${name}`);
    const props = tool.inputSchema?.properties;
    if (props) {
      const unknown = Object.keys(args).filter((k) => !(k in props));
      const missing = (tool.inputSchema?.required ?? []).filter((k) => !(k in args));
      if (unknown.length || missing.length) {
        throw new McpSchemaMismatch(`${name} arguments don't match its schema (unknown: ${unknown.join(', ') || 'none'}; missing: ${missing.join(', ') || 'none'})`);
      }
    }
    const r = await c.callTool({ name: tool.name, arguments: args });
    if (r.isError) {
      const text = (r.content as Array<{ type: string; text?: string }>).map((x) => x.text ?? '').join(' ');
      throw new Error(`MCP ${name} failed: ${text.slice(0, 300)}`);
    }
    const out = resultOf(r as { structuredContent?: unknown; content?: unknown });
    const refused = mcpRefusal(out);
    // The same typed error the REST client throws, so callers handle a refusal one way.
    if (refused) throw eventsApiError(refused.status, refused.message);
    return out as T;
  }

  status() {
    return {
      connected: !!this.client,
      connectedAt: this.connectedAt,
      tools: this.tools.map((t) => bareToolName(t.name)),
      lastError: this.lastError,
    };
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => undefined);
    this.client = null;
    this.tokenUsed = null;
  }
}

function resultOf(r: { structuredContent?: unknown; content?: unknown }): unknown {
  if (r.structuredContent) return r.structuredContent;
  const text = ((r.content ?? []) as Array<{ type: string; text?: string }>).find((x) => x.type === 'text')?.text;
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
