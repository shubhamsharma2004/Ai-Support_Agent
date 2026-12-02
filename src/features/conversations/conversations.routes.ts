import { Router, type RequestHandler } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { conversationsController as controller } from './conversations.controller.js';
import {
  conversationParams,
  createConversationBody,
  listConversationsQuery,
  sendMessageBody,
  updateConversationBody,
} from './conversations.schema.js';

/**
 * Mounted under /api/v1/conversations behind the tenant API key. The chat rate limiters
 * are passed in by app.ts (they need Redis), so this file stays free of infrastructure.
 */
export function createConversationsRouter(chatRateLimiters: RequestHandler[]) {
  const router = Router();

  router.post('/', validate({ body: createConversationBody }), controller.create);
  router.get('/', validate({ query: listConversationsQuery }), controller.list);
  router.get('/:conversationId', validate({ params: conversationParams }), controller.get);
  router.patch(
    '/:conversationId',
    validate({ params: conversationParams, body: updateConversationBody }),
    controller.update,
  );
  router.delete('/:conversationId', validate({ params: conversationParams }), controller.delete);
  router.post(
    '/:conversationId/messages',
    validate({ params: conversationParams, body: sendMessageBody }),
    ...chatRateLimiters,
    controller.sendMessage,
  );
  router.post(
    '/:conversationId/messages/stream',
    validate({ params: conversationParams, body: sendMessageBody }),
    ...chatRateLimiters,
    controller.streamMessage,
  );

  return router;
}
