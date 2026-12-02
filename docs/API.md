# API Reference

Base URL: `http://localhost:3000`. Interactive docs: `http://localhost:3000/docs` (OpenAPI at
`/docs/openapi.json`). A Postman collection is in [postman_collection.json](postman_collection.json).

## Conventions

**Authentication**

| Header | Who | Used for |
| --- | --- | --- |
| `x-admin-key: <ADMIN_API_KEY>` | Platform operator | `/api/v1/admin/*` |
| `x-api-key: <organization key>` | A tenant (organization) | Every other `/api/v1/*` route |

The organization is always taken from the API key, never from the URL or body, so a tenant
can only see and change its own data. Another tenant's ids return `404`, exactly like ids
that don't exist.

**Errors** always have the same shape:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [{ "location": "body", "path": "message", "message": "Too small: expected string to have >=1 characters" }],
    "requestId": "8b0b1c3e-2f4f-4a51-9b7e-0f1d2c3b4a59"
  }
}
```

| Status | Code | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` / `BAD_REQUEST` | Invalid params, query or body; malformed JSON |
| 401 | `UNAUTHORIZED` | Missing or invalid API key |
| 404 | `NOT_FOUND` | Unknown id (or another tenant's id) |
| 409 | `CONFLICT` | Duplicate name/slug/file, closed conversation |
| 413 | `PAYLOAD_TOO_LARGE` | Upload over `MAX_UPLOAD_MB` |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Upload is not a real PDF or UTF-8 text file |
| 429 | `RATE_LIMITED` | Too many chat messages (see `Retry-After`) |
| 502 | `UPSTREAM_ERROR` | Every LLM provider failed |
| 503 | `SERVICE_UNAVAILABLE` | Processing queue unavailable |

Every response has an `x-request-id` header; quote it when reporting a problem.

The examples below use the seeded demo organization (`npm run db:seed`):

```bash
export API=http://localhost:3000
export KEY=sa_demo_acme_gadgets_local_dev_key
```

---

## Health

### `GET /health`
```json
{ "status": "ok", "uptimeSeconds": 42 }
```

### `GET /health/ready`
`200` when Postgres and Redis are reachable, `503` otherwise.
```json
{ "status": "ok", "checks": { "database": { "status": "up", "latencyMs": 2 }, "redis": { "status": "up", "latencyMs": 1 } } }
```

---

## Admin: organizations

### `POST /api/v1/admin/organizations`
```bash
curl -X POST $API/api/v1/admin/organizations -H "x-admin-key: $ADMIN_API_KEY" \
  -H "content-type: application/json" \
  -d '{"name": "My Shop", "systemPrompt": "You are Max, the friendly assistant of My Shop."}'
```
`201` (the `apiKey` is shown only here; only its hash is stored):
```json
{
  "organization": {
    "id": "0b6f5c1e-3f0e-4d43-9a57-8f0a1e2b3c4d",
    "name": "My Shop",
    "slug": "my-shop",
    "apiKeyPrefix": "sa_Xk3P9q",
    "createdAt": "2026-12-02T10:00:00.000Z",
    "updatedAt": "2026-12-02T10:00:00.000Z"
  },
  "apiKey": "sa_Xk3P9qL2mV8nR4tY7wZ1aB5cD6eF0gH"
}
```
`slug` is optional (derived from the name); `409` if it is taken.

### `GET /api/v1/admin/organizations`
```json
{ "items": [{ "id": "…", "name": "Acme Gadgets", "slug": "acme-gadgets", "apiKeyPrefix": "sa_demo_a", "createdAt": "…", "updatedAt": "…" }] }
```

---

## Organization (the calling tenant)

### `GET /api/v1/organization`
```json
{ "id": "…", "name": "Acme Gadgets", "slug": "acme-gadgets", "apiKeyPrefix": "sa_demo_a", "createdAt": "…", "updatedAt": "…" }
```

### `GET /api/v1/organization/system-prompt`
```json
{ "version": 1, "content": "You are Gizmo, the support assistant for Acme Gadgets…", "isActive": true, "createdAt": "…" }
```

### `PUT /api/v1/organization/system-prompt`
Saves a **new version** and activates it (old versions are kept).
```bash
curl -X PUT $API/api/v1/organization/system-prompt -H "x-api-key: $KEY" \
  -H "content-type: application/json" -d '{"content": "You are Gizmo. Be upbeat and brief."}'
```
`201`:
```json
{ "version": 2, "content": "You are Gizmo. Be upbeat and brief.", "isActive": true, "createdAt": "…" }
```

### `GET /api/v1/organization/system-prompt/versions`
```json
{ "items": [{ "version": 2, "isActive": true, "content": "…", "createdAt": "…" }, { "version": 1, "isActive": false, "content": "…", "createdAt": "…" }] }
```

### `POST /api/v1/organization/system-prompt/versions/:version/activate`
Rolls back to an earlier version. Returns that version with `isActive: true`; `404` if it doesn't exist.

---

## Knowledge bases

### `POST /api/v1/knowledge-bases`
```bash
curl -X POST $API/api/v1/knowledge-bases -H "x-api-key: $KEY" \
  -H "content-type: application/json" -d '{"name": "Warranty", "description": "Warranty terms"}'
```
`201`:
```json
{ "id": "5d1e7a2b-…", "name": "Warranty", "description": "Warranty terms", "createdAt": "…", "updatedAt": "…" }
```
`409` if the org already has a knowledge base with that name.

### `GET /api/v1/knowledge-bases`
`{ "items": [ …knowledge bases… ] }`

### `GET /api/v1/knowledge-bases/:kbId`
One knowledge base, or `404`.

### `PATCH /api/v1/knowledge-bases/:kbId`
Body: `{ "name"?: string, "description"?: string | null }` (at least one). Returns the updated knowledge base.

### `DELETE /api/v1/knowledge-bases/:kbId`
`204`. Deletes its documents, chunks and stored files.

---

## Documents

### `POST /api/v1/knowledge-bases/:kbId/documents`
Multipart upload, field `file`, `.pdf` or `.txt`.
```bash
curl -X POST $API/api/v1/knowledge-bases/$KB_ID/documents -H "x-api-key: $KEY" \
  -F "file=@sample-data/acme-gadgets/faq.txt"
```
`202` (stored and queued; the worker processes it):
```json
{
  "id": "9a7c3f10-…",
  "knowledgeBaseId": "5d1e7a2b-…",
  "filename": "faq.txt",
  "mimeType": "text/plain",
  "sizeBytes": 1532,
  "status": "pending",
  "errorMessage": null,
  "chunkCount": 0,
  "processedAt": null,
  "createdAt": "…",
  "updatedAt": "…"
}
```
Errors: `409` same file already in this knowledge base (`details.existingDocumentId`),
`413` too large, `415` not a real PDF / UTF-8 text, `503` queue unavailable (the
document is marked `failed`; retry with reindex).

### `GET /api/v1/knowledge-bases/:kbId/documents?status=ready`
`{ "items": [ …documents… ] }`. `status` is optional: `pending | processing | ready | failed`.

### `GET /api/v1/knowledge-bases/:kbId/documents/:documentId`
Poll this to follow processing:
```json
{ "id": "9a7c3f10-…", "filename": "faq.txt", "status": "ready", "chunkCount": 1, "errorMessage": null, "processedAt": "…", "…": "…" }
```
A failed document explains why, e.g. `"status": "failed", "errorMessage": "No text could be extracted (scanned PDFs need OCR, which is not supported)"`.

### `GET /api/v1/knowledge-bases/:kbId/documents/:documentId/chunks`
The extracted text as stored chunks, in order: exactly what the agent searches.
```json
{
  "items": [
    { "id": "c2d4…", "chunkIndex": 0, "content": "Acme Gadgets Limited Warranty\nWarranty period\nAll Acme Gadgets electronics come with a 1-year limited warranty…", "tokenCount": 302 }
  ]
}
```

### `GET /api/v1/knowledge-bases/:kbId/documents/:documentId/file`
The original uploaded file (`application/pdf` or `text/plain; charset=utf-8`), with a
`Content-Disposition` carrying the original filename.
```bash
curl -H "x-api-key: $KEY" -o warranty.pdf $API/api/v1/knowledge-bases/$KB_ID/documents/$DOC_ID/file
```
`404` if the file is no longer stored (for example after a restart on hosting with a temporary
disk); the chunks stay searchable.

### `DELETE /api/v1/knowledge-bases/:kbId/documents/:documentId`
`204`. Removes the document, its chunks, its file and any queued job.

### `POST /api/v1/knowledge-bases/:kbId/documents/:documentId/reindex`
`202` with the document back in `pending`; it is processed again.

---

## Retrieval

### `POST /api/v1/retrieval/search`
Searches the org's knowledge bases directly (no LLM), for testing and tuning.
```bash
curl -X POST $API/api/v1/retrieval/search -H "x-api-key: $KEY" \
  -H "content-type: application/json" -d '{"query": "Can I return an opened item?", "topK": 3}'
```
```json
{
  "found": true,
  "chunks": [
    {
      "chunkId": "c2d4…",
      "documentId": "9a7c…",
      "documentName": "refund-policy.txt",
      "knowledgeBaseId": "5d1e…",
      "content": "Acme Gadgets Refund Policy\nRefund window\nYou can return most items within 30 days…",
      "score": 0.7841
    }
  ]
}
```
Optional: `knowledgeBaseIds` (limit to these), `topK` (1–20), `minScore` (0–1). When nothing
passes the threshold: `{ "found": false, "chunks": [] }`.

---

## Customers and orders (mock shop data)

### `GET /api/v1/customers?email=alex.morgan@example.com`
```json
{ "items": [{ "id": "7e2b…", "name": "Alex Morgan", "email": "alex.morgan@example.com", "phone": "+1-555-0101", "createdAt": "…" }] }
```

### `POST /api/v1/customers`
Adds a customer. The email is stored lower-cased and must be unique within the organization (`409` otherwise).
```json
{ "name": "Rohan Mehta", "email": "rohan.mehta@example.com", "phone": "+91-98200-00001" }
```

### `POST /api/v1/customers/:customerId/orders`
Adds an order; the total is computed from the items. Prices are integer minor units
(cents/paise). Order numbers are upper-cased and unique per organization.
```json
{
  "orderNumber": "GE-5001",
  "status": "shipped",
  "currency": "INR",
  "items": [{ "name": "Smart TV 55 inch", "quantity": 1, "unitPriceCents": 4299900 }],
  "carrier": "Delhivery",
  "trackingNumber": "DLV123456789",
  "estimatedDelivery": "2026-12-20"
}
```
`201` returns the order with `"totalCents": 4299900`. The agent's `get_order_status` tool can
look it up straight away (shown to the customer as `₹42,999.00`).

### `GET /api/v1/customers/:customerId`
The customer with their orders:
```json
{
  "id": "7e2b…", "name": "Alex Morgan", "email": "alex.morgan@example.com", "phone": "+1-555-0101", "createdAt": "…",
  "orders": [
    {
      "id": "…", "orderNumber": "ORD-1002", "status": "shipped",
      "items": [{ "sku": "SW-S2", "name": "Smart Watch S2", "quantity": 1, "unitPriceCents": 24900 }],
      "totalCents": 26899, "currency": "USD", "carrier": "FedEx", "trackingNumber": "612999AA10NEW",
      "estimatedDelivery": "2026-12-04", "placedAt": "…"
    }
  ]
}
```

---

## Conversations and chat

### `POST /api/v1/conversations`
```bash
curl -X POST $API/api/v1/conversations -H "x-api-key: $KEY" \
  -H "content-type: application/json" -d '{"customerId": "7e2b…"}'
```
`201`:
```json
{ "id": "c0nv…", "customerId": "7e2b…", "title": null, "status": "open", "createdAt": "…", "updatedAt": "…" }
```

### `POST /api/v1/conversations/:conversationId/messages`
The chat endpoint. Rate limited per conversation and per organization.
```bash
curl -X POST $API/api/v1/conversations/$CONV_ID/messages -H "x-api-key: $KEY" \
  -H "content-type: application/json" -d '{"message": "Where is my order ORD-1002?"}'
```
```json
{
  "conversationId": "c0nv…",
  "messageId": "m5…",
  "reply": "Your order ORD-1002 (Smart Watch S2 and USB-C charger) has shipped with FedEx, tracking number 612999AA10NEW. It should arrive on 4 December.",
  "citations": [],
  "toolsUsed": [{ "name": "get_order_status", "ok": true, "deduplicated": false }],
  "usage": { "promptTokens": 1690, "completionTokens": 61, "totalTokens": 1751 },
  "escalated": false,
  "conversationStatus": "open"
}
```
A knowledge-base answer includes citations:
```json
{
  "reply": "Opened items that aren't defective can be returned within 30 days with a 15% restocking fee (source: refund-policy.txt).",
  "citations": [{ "documentId": "9a7c…", "documentName": "refund-policy.txt", "chunkId": "c2d4…", "score": 0.7841 }],
  "toolsUsed": [{ "name": "search_knowledge_base", "ok": true, "deduplicated": false }],
  "…": "…"
}
```
Body: `message` (1–4,000 chars), optional `knowledgeBaseIds`. Errors: `404` unknown
conversation, `409` closed conversation, `429` rate limited (with `Retry-After`), `502` every
LLM provider failed (nothing is stored, so the same message can be resent).

### `POST /api/v1/conversations/:conversationId/messages/stream`
Same request; the response is a Server-Sent Events stream:
```
event: tool_call
data: {"name":"search_knowledge_base"}

event: tool_result
data: {"name":"search_knowledge_base","ok":true}

event: delta
data: {"text":"All Acme Gadgets electronics have a "}

event: delta
data: {"text":"1-year limited warranty (source: warranty-policy.pdf)."}

event: done
data: {"conversationId":"…","messageId":"…","reply":"All Acme Gadgets electronics have a 1-year limited warranty (source: warranty-policy.pdf).","citations":[…],"toolsUsed":[…],"usage":{…},"escalated":false,"conversationStatus":"open"}
```
If something fails after the stream started: `event: error` with `{ "code", "message" }`.
Show `delta` text as it arrives and use `done.reply` as the final text. `EventSource` only
supports GET, so read the stream with `fetch()`.

### `GET /api/v1/conversations?customerId=…`
`{ "items": [ …conversations, most recently active first… ] }`

### `GET /api/v1/conversations/:conversationId`
The full stored history, including tool calls and results, plus the memory summary:
```json
{
  "id": "c0nv…", "customerId": "7e2b…", "title": "Where is my order ORD-1002?", "status": "open",
  "summary": null,
  "messages": [
    { "id": "…", "role": "user", "content": "Where is my order ORD-1002?", "toolCalls": null, "usage": null, "…": "…" },
    { "id": "…", "role": "assistant", "content": null, "toolCalls": [{ "id": "call_1", "name": "get_order_status", "arguments": "{\"orderNumber\":\"ORD-1002\"}" }], "usage": { "promptTokens": 812, "completionTokens": 18, "totalTokens": 830 }, "model": "…", "promptVersion": 1 },
    { "id": "…", "role": "tool", "toolName": "get_order_status", "content": "{\"ok\":true,\"data\":{…}}" },
    { "id": "…", "role": "assistant", "content": "Your order ORD-1002 has shipped…", "citations": [], "usage": { "…": "…" }, "promptVersion": 1 }
  ]
}
```

### `PATCH /api/v1/conversations/:conversationId`
Body: `{ "status": "closed" }` or `{ "status": "open" }`.

### `DELETE /api/v1/conversations/:conversationId`
`204`. Deletes the conversation with its messages, memory summary and tool log. Tickets
created from it are kept (their `conversationId` becomes `null`). `404` for an unknown id or
another organization's conversation.

---

## Tickets

Created by the agent (`create_support_ticket`, `escalate_to_human`); read and updated by the
human team.

### `GET /api/v1/tickets?status=open&kind=escalation`
```json
{
  "items": [{
    "id": "t1…", "kind": "escalation", "subject": "Customer needs a human agent",
    "description": "Customer is upset that ORD-1002 is late and asked for a manager.",
    "priority": "high", "status": "open", "conversationId": "c0nv…", "customerId": "7e2b…",
    "createdAt": "…", "updatedAt": "…"
  }]
}
```
Filters: `status` (`open | in_progress | resolved | closed`), `kind` (`support | escalation`), `conversationId`.

### `GET /api/v1/tickets/:ticketId`
One ticket.

### `PATCH /api/v1/tickets/:ticketId`
Body: `{ "status": "resolved" }`.

### `DELETE /api/v1/tickets/:ticketId`
`204`. Deletes the ticket; `404` for an unknown id or another organization's ticket.

---

## Tools and usage

### `GET /api/v1/tools`
The exact tool definitions sent to the LLM:
```json
{
  "items": [{
    "name": "get_order_status",
    "description": "Get the status, items, total, carrier, tracking number and estimated delivery of one of the current customer's orders…",
    "parameters": { "type": "object", "properties": { "orderNumber": { "type": "string", "minLength": 3, "maxLength": 40, "description": "…" } }, "required": ["orderNumber"] },
    "idempotent": false
  }]
}
```

### `GET /api/v1/agent/system-prompt`
The exact system prompt the LLM receives for this organization (with a placeholder
customer), and its parts:
```json
{
  "rulesVersion": "rules-v4",
  "organizationPromptVersion": 1,
  "platformPersona": "- Be warm, calm and professional. …",
  "organizationPersona": "You are Gizmo, the support assistant for Acme Gadgets…",
  "systemPrompt": "You are the customer support assistant for Acme Gadgets.\n\nRULES (always follow these…)…"
}
```
The prompt is built in four layers: fixed rules, the platform persona (same for every
organization), the organization's versioned persona, then the verified customer and today's date.

### `GET /api/v1/usage?from=2026-12-01&to=2026-12-31`
Token usage of the org's LLM calls (default: last 30 days):
```json
{
  "from": "2026-12-01T00:00:00.000Z",
  "to": "2026-12-31T00:00:00.000Z",
  "totals": { "llmCalls": 42, "promptTokens": 51234, "completionTokens": 2310, "totalTokens": 53544 },
  "byModel": [{ "model": "<LLM_MODEL>", "llmCalls": 42, "promptTokens": 51234, "completionTokens": 2310, "totalTokens": 53544 }],
  "byDay": [{ "day": "2026-12-02", "llmCalls": 42, "promptTokens": 51234, "completionTokens": 2310, "totalTokens": 53544 }]
}
```
