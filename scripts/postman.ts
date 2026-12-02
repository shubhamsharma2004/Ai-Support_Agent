import { z } from 'zod';
import { API_CATALOG, type Endpoint } from '../src/docs/api-catalog.js';

// Builds a Postman (v2.1) collection from the same endpoint catalog as the OpenAPI docs.

const DEMO_API_KEY = 'sa_demo_acme_gadgets_local_dev_key';

function queryKeys(schema: z.ZodType | undefined): string[] {
  if (!schema) return [];
  const json = z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'input', unrepresentable: 'any' }) as {
    properties?: Record<string, unknown>;
  };
  return Object.keys(json.properties ?? {});
}

function item(endpoint: Endpoint) {
  const rawPath = endpoint.path.replace(/:(\w+)/g, '{{$1}}');
  const query = queryKeys(endpoint.query).map((key) => ({ key, value: '', disabled: true }));
  const headers = [
    ...(endpoint.auth === 'tenant' ? [{ key: 'x-api-key', value: '{{apiKey}}' }] : []),
    ...(endpoint.auth === 'admin' ? [{ key: 'x-admin-key', value: '{{adminKey}}' }] : []),
    ...(endpoint.body ? [{ key: 'Content-Type', value: 'application/json' }] : []),
  ];

  const body = endpoint.upload
    ? { mode: 'formdata', formdata: [{ key: 'file', type: 'file', src: 'sample-data/acme-gadgets/faq.txt' }] }
    : endpoint.body
      ? { mode: 'raw', raw: JSON.stringify(endpoint.example ?? {}, null, 2), options: { raw: { language: 'json' } } }
      : undefined;

  const captureLines = Object.entries(endpoint.captures ?? {}).map(
    ([variable, field]) => `pm.collectionVariables.set('${variable}', pm.response.json().${field});`,
  );

  return {
    name: endpoint.summary,
    request: {
      method: endpoint.method.toUpperCase(),
      header: headers,
      url: {
        raw: `{{baseUrl}}${rawPath}`,
        host: ['{{baseUrl}}'],
        path: rawPath.split('/').filter(Boolean),
        ...(query.length ? { query } : {}),
      },
      ...(body ? { body } : {}),
      ...(endpoint.description ? { description: endpoint.description } : {}),
    },
    ...(captureLines.length
      ? {
          event: [
            {
              listen: 'test',
              script: {
                type: 'text/javascript',
                exec: ['if (pm.response.code < 300) {', ...captureLines.map((l) => `  ${l}`), '}'],
              },
            },
          ],
        }
      : {}),
  };
}

export function buildPostmanCollection() {
  const tags = [...new Set(API_CATALOG.map((endpoint) => endpoint.tag))];
  return {
    info: {
      name: 'AI Customer Support Agent',
      description:
        'Generated from src/docs/api-catalog.ts (npm run docs:postman). Set apiKey to an organization key; the defaults match the seeded demo data. Create calls store ids (kbId, documentId, conversationId) in collection variables.',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: [
      { key: 'baseUrl', value: 'http://localhost:3000' },
      { key: 'adminKey', value: '' },
      { key: 'apiKey', value: DEMO_API_KEY },
      { key: 'kbId', value: '' },
      { key: 'documentId', value: '' },
      { key: 'customerId', value: '' },
      { key: 'conversationId', value: '' },
      { key: 'ticketId', value: '' },
      { key: 'version', value: '1' },
    ],
    item: tags.map((tag) => ({
      name: tag,
      item: API_CATALOG.filter((endpoint) => endpoint.tag === tag).map(item),
    })),
  };
}
