import { z } from 'zod';
import { API_CATALOG, type Endpoint } from './api-catalog.js';

type JsonSchema = Record<string, unknown>;

const toSchema = (schema: z.ZodType): JsonSchema =>
  z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'input', unrepresentable: 'any' }) as JsonSchema;

/** /api/v1/kb/:kbId -> /api/v1/kb/{kbId} */
const toOpenApiPath = (path: string) => path.replace(/:(\w+)/g, '{$1}');

function parameters(endpoint: Endpoint) {
  const result: JsonSchema[] = [];
  const add = (location: 'path' | 'query', schema: z.ZodType | undefined) => {
    if (!schema) return;
    const json = toSchema(schema);
    const properties = (json.properties ?? {}) as Record<string, JsonSchema>;
    const required = new Set((json.required as string[] | undefined) ?? []);
    for (const [name, property] of Object.entries(properties)) {
      result.push({ name, in: location, required: location === 'path' || required.has(name), schema: property });
    }
  };
  add('path', endpoint.params);
  add('query', endpoint.query);
  return result;
}

function requestBody(endpoint: Endpoint) {
  if (endpoint.upload) {
    return {
      required: true,
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            properties: { file: { type: 'string', format: 'binary', description: '.pdf or .txt' } },
            required: ['file'],
          },
        },
      },
    };
  }
  if (!endpoint.body) return undefined;
  return {
    required: true,
    content: {
      'application/json': {
        schema: toSchema(endpoint.body),
        ...(endpoint.example === undefined ? {} : { example: endpoint.example }),
      },
    },
  };
}

function responses(endpoint: Endpoint) {
  return Object.fromEntries(
    Object.entries(endpoint.responses).map(([status, description]) => {
      const code = Number(status);
      if (code >= 400) {
        return [status, { description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }];
      }
      if (code === 204) return [status, { description }];
      const mediaType = endpoint.stream ? 'text/event-stream' : 'application/json';
      return [status, { description, content: { [mediaType]: { schema: { type: endpoint.stream ? 'string' : 'object' } } } }];
    }),
  );
}

/** Builds the OpenAPI 3.0 document from the endpoint catalog and the Zod schemas. */
export function buildOpenApiDocument() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const endpoint of API_CATALOG) {
    const path = toOpenApiPath(endpoint.path);
    const body = requestBody(endpoint);
    paths[path] ??= {};
    paths[path][endpoint.method] = {
      tags: [endpoint.tag],
      summary: endpoint.summary,
      ...(endpoint.description ? { description: endpoint.description } : {}),
      security:
        endpoint.auth === 'tenant' ? [{ TenantApiKey: [] }] : endpoint.auth === 'admin' ? [{ AdminKey: [] }] : [],
      parameters: parameters(endpoint),
      ...(body ? { requestBody: body } : {}),
      responses: responses(endpoint),
    };
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'AI Customer Support Agent API',
      version: '1.0.0',
      description:
        'Multi-tenant support agent: knowledge bases (RAG), tool calling and conversation memory. Tenant endpoints use the organization API key (x-api-key); creating organizations uses the admin key (x-admin-key).',
    },
    servers: [{ url: '/' }],
    tags: [...new Set(API_CATALOG.map((e) => e.tag))].map((name) => ({ name })),
    components: {
      securitySchemes: {
        TenantApiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
        AdminKey: { type: 'apiKey', in: 'header', name: 'x-admin-key' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: { type: 'string', example: 'VALIDATION_ERROR' },
                message: { type: 'string' },
                details: {},
                requestId: { type: 'string' },
              },
              required: ['code', 'message'],
            },
          },
        },
      },
    },
    paths,
  };
}
