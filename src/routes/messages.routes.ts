import { Router } from 'express';
import { guardIdParams } from '../middleware/uuidParams.middleware';
import {
  listChats, getOrCreateDM, createGroup, updateGroup,
  addMember, removeMember, promoteMember, leaveGroup, deleteGroup,
  getMessages, sendMessage, deleteMessage, forwardMessage,
  markAsRead, setTyping, getGroupMembers, batchMarkRead, reactToMessage,
  getUnreadCount, getChat,
} from '../controllers/messages.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { refuseLimitedMinor, refuseLimitedTarget } from '../utils/parentalConsent'; // PD-5

const router = Router();
// SC-397: 400 on a malformed id instead of letting it reach Postgres and 500.
guardIdParams(router);

// All message routes require auth
router.use(authenticateToken);
// PD-5: a limited under-18 account has no chat (the unread count still answers, so Home doesn't error).
router.use((req, res, next) => (req.method === 'GET' && req.path === '/unread-count' ? next() : refuseLimitedMinor(req, res, next)));

// Chats
router.get('/chats', listChats);
router.get('/chats/:id', getChat); // B09-F19: one chat, for Group info
// SC-349: total unread across ALL chats (Home header 💬 dot). Declared before the
// /chats/:id routes — it is a sibling path, but keeping the flat routes together
// makes the ordering obvious.
router.get('/unread-count', getUnreadCount);
router.post('/dm', refuseLimitedTarget('other_user_id', 'user_id'), getOrCreateDM);

// Groups
router.post('/groups', refuseLimitedTarget('member_ids'), createGroup);
router.patch('/groups/:id', updateGroup);
router.post('/groups/:id/members', refuseLimitedTarget('user_id'), addMember);
router.delete('/groups/:id/members/:memberId', removeMember);
router.post('/groups/:id/members/:memberId/promote', promoteMember);
router.post('/groups/:id/leave', leaveGroup);
router.delete('/groups/:id', deleteGroup);
router.get('/groups/:id/members', getGroupMembers);

// Messages
router.get('/chats/:id/messages', getMessages);
router.post('/chats/:id/messages', sendMessage);
router.post('/chats/:id/read', markAsRead);
router.post('/chats/:id/typing', setTyping); // SC-344 real typing signal
router.post('/read', batchMarkRead);
router.delete('/messages/:messageId', deleteMessage);
router.patch('/messages/:messageId/react', reactToMessage);
router.post('/forward', forwardMessage);

export default router;
