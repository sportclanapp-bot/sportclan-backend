import { refuseDisbandedTeam, refuseEntryTeam, refuseClosedTeam } from '../utils/teamVisibility';
import { Router } from 'express';
import { guardIdParams } from '../middleware/uuidParams.middleware';
import { getTeamHonours } from '../controllers/honours.controller';
import { bulkPlayers } from '../controllers/bulkAdd.controller'; // P2C-1
import { followTeam, unfollowTeam } from '../controllers/follows.controller';
import {
  createTeam,
  listTeams,
  getTeam,
  addTeamMember,
  removeTeamMember,
  listTeamBans,
  unbanTeamMember,
  updateMemberRole,
  updateTeam,
  joinTeamByCode,
  disbandTeam,
  requestToJoin,
  listJoinRequests,
  decideJoinRequest,
  withdrawJoinRequest,
} from '../controllers/teams.controller';
import { listExpenses, addExpense, updateExpense, deleteExpense, getExpenseSummary, listExpenseLog } from '../controllers/teamExpenses.controller';
import { getTeamInsights } from '../controllers/advancedStats.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { refuseLimitedMinor, refuseLimitedTarget } from '../utils/parentalConsent'; // PD-5

const router = Router();
// SC-397: 400 on a malformed id instead of letting it reach Postgres and 500.
guardIdParams(router);

router.post('/', authenticateToken, refuseLimitedMinor, createTeam);
router.post('/join', authenticateToken, refuseLimitedMinor, joinTeamByCode);
router.get('/', authenticateToken, listTeams);
router.get('/:id', authenticateToken, getTeam);
router.post('/:id/bulk-players', authenticateToken, bulkPlayers); // P2C-1
router.get('/:id/honours', authenticateToken, getTeamHonours); // Q51: a closed or disbanded team keeps its honours
// E64-023: follow a team (its match results). The handler refuses a disbanded or someone else's private team;
// unfollowing is always allowed.
router.post('/:id/follow', authenticateToken, followTeam);
router.delete('/:id/follow', authenticateToken, unfollowTeam);
// Hard-delete list #6: a disbanded team answers 410 on every route below that
// carries refuseDisbandedTeam. Left open: the team page (it says whether you
// were a member), the three expense READS (former members keep the history),
// and withdrawing your own pending join request.
// SC-275: Team insights (PREMIUM + member-gated inside the handler). Additive.
router.get('/:id/insights', authenticateToken, refuseDisbandedTeam, getTeamInsights);
router.post('/:id/members', authenticateToken, refuseLimitedTarget('user_id'), refuseDisbandedTeam, refuseEntryTeam, refuseClosedTeam, addTeamMember); // Q39: a closed team takes nobody
router.delete('/:id/members/:userId', authenticateToken, refuseDisbandedTeam, refuseEntryTeam, removeTeamMember);
// SC-359 · removed-member (ban) visibility + undo. Managers only.
router.get('/:id/bans', authenticateToken, refuseDisbandedTeam, listTeamBans);
router.delete('/:id/bans/:userId', authenticateToken, refuseDisbandedTeam, unbanTeamMember);
router.patch('/:id/members/:userId/role', authenticateToken, refuseDisbandedTeam, refuseEntryTeam, updateMemberRole);
router.patch('/:id', authenticateToken, refuseDisbandedTeam, refuseEntryTeam, updateTeam);
router.delete('/:id', authenticateToken, refuseDisbandedTeam, refuseEntryTeam, disbandTeam);
router.post('/:id/join-requests', authenticateToken, refuseLimitedMinor, refuseDisbandedTeam, refuseEntryTeam, refuseClosedTeam, requestToJoin);
router.get('/:id/join-requests', authenticateToken, refuseDisbandedTeam, listJoinRequests);
router.patch('/:id/join-requests/:userId', authenticateToken, refuseDisbandedTeam, refuseEntryTeam, refuseClosedTeam, decideJoinRequest);
router.delete('/:id/join-requests/me', authenticateToken, withdrawJoinRequest);
router.get('/:id/expenses', authenticateToken, listExpenses);
router.get('/:id/expenses/summary', authenticateToken, getExpenseSummary);
// SC-361: read-only by design — the audit trail has no write route, and the
// table is append-only in the database too (migration 077).
router.get('/:id/expenses/log', authenticateToken, listExpenseLog);
router.post('/:id/expenses', authenticateToken, refuseDisbandedTeam, addExpense);
router.patch('/:id/expenses/:expenseId', authenticateToken, refuseDisbandedTeam, updateExpense);
router.delete('/:id/expenses/:expenseId', authenticateToken, refuseDisbandedTeam, deleteExpense);

export default router;
