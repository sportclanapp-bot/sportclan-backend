import { Router } from 'express';
import { guardIdParams } from '../middleware/uuidParams.middleware';
import {
  createInvite,
  listInvites,
  respondToInvite,
  withdrawInvite,
} from '../controllers/invites.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { refuseLimitedMinor, refuseLimitedTarget } from '../utils/parentalConsent'; // PD-5

const router = Router();
// SC-397: 400 on a malformed id instead of letting it reach Postgres and 500.
guardIdParams(router);

router.post('/', authenticateToken, refuseLimitedMinor, refuseLimitedTarget('receiver_id'), createInvite);
router.get('/', authenticateToken, listInvites);
router.patch('/:id', authenticateToken, refuseLimitedMinor, respondToInvite);
router.delete('/:id', authenticateToken, withdrawInvite);

export default router;
