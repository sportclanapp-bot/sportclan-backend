import { listQuestions } from '../controllers/questions.controller'; // P2C-7
import { getTournamentHistory } from '../controllers/history.controller'; // P2C-8
import { moveMatches, postponeTournament } from '../controllers/reschedule.controller'; // P2C-5
import { getHandover, startHandover, answerHandover, cancelHandover } from '../controllers/handover.controller'; // P2C-9
import { bulkTeams, bulkEntries } from '../controllers/bulkAdd.controller'; // P2C-1 · BD-1
import { getShuttles } from '../controllers/shuttles.controller'; // BD-10
import { myFee, feeClaims, claimPaid, confirmPaid, rejectPaid } from '../controllers/fees.controller'; // P2C-17
import { setWatchLink } from '../controllers/watch.controller'; // P2C-19
import { redraw } from '../controllers/redraw.controller';
import { lateEntry } from '../controllers/lateEntry.controller'; // F-R1-16
import { listAnnouncements, postAnnouncement, deleteAnnouncement } from '../controllers/announcements.controller';
import { followTournament, unfollowTournament } from '../controllers/follows.controller';
import { getSquad, setSquad, checkSquadPlayer, setSquadLock, getDiscipline, changeBan, undoBanChange, getSquadPositions } from '../controllers/squads.controller';
import { setLots } from '../controllers/lots.controller';
import { createDecider } from '../controllers/decider.controller';
import { getSwiss, setSwissBye, swapSwissPairing, publishSwissRound, myByeRequests, askSwissBye, withdrawSwissBye, decideSwissBye } from '../controllers/swiss.controller';
import { getBoardPrizes } from '../controllers/boardPrizes.controller';
import { getFederation, setFederation } from '../controllers/boardFederation.controller'; // BG-10
import { exportTrf, getRoundSheet } from '../controllers/boardExports.controller'; // CH-4 · BG-9
import { getPrizes, setPrizes, confirmPrizes } from '../controllers/categoryPrizes.controller'; // BG-11
import { Router } from 'express';
import { guardIdParams } from '../middleware/uuidParams.middleware';
import {
  createTournament,
  addEvents,
  listTournaments,
  getTournament,
  getEntriesPage,
  createEntry,
  directAddTeam,
  replaceWithdrawnTeam,
  addPointsAdjustment,
  removePointsAdjustment,
  updateEntry,
  approveEntries,
  getLuckyLosers,
  getLadder,
  createLadderChallenge,
  nextBoxRound,
  addLuckyLoser,
  updateTournament,
  joinByCode,
  tournamentByCode,
  joinOptions,
  myTeamsForEntry,
  entryCheck,
  getBracket,
  updateFixtures,
  getTournamentChat,
  generateFixtures,
  getTournamentOrganisers,
  addTournamentOrganiser,
  removeTournamentOrganiser,
  reassignTournamentOrganiser,
} from '../controllers/tournaments.controller';
import {
  getTournamentAnalytics,
  getTournamentStandings,
  getTournamentTopPerformers, getTournamentLeaderBoard,
  addTournamentOfficial,
  removeTournamentOfficial,
  getTournamentOfficials,
} from '../controllers/features.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { listMyInvites, answerInvite, cancelInvite, listTournamentInvites } from '../controllers/tournamentInvites.controller'; // SEC-W-8
import { refuseLimitedMinor } from '../utils/parentalConsent'; // PD-5
import { getPlacings, getAwards, setAwards } from '../controllers/awards.controller';
import { getCourtBoard, nextToCourt, runningLate } from '../controllers/courtBoard.controller';
import { enterSelf, addPlayersEntry, createPairInvite, answerPairInvite, getPairs, relatedEntries } from '../controllers/pairEntries.controller';
import {
  getOfflinePack, claimHub, heartbeatHub, releaseHub, takeOverHub, setHubMatches,
  listDiscrepancies, resolveDiscrepancy,
} from '../controllers/tournamentHub.controller';

const router = Router();
// SC-397: 400 on a malformed id instead of letting it reach Postgres and 500.
guardIdParams(router);

router.post('/', authenticateToken, refuseLimitedMinor, createTournament);
router.get('/', authenticateToken, listTournaments);
router.post('/join', authenticateToken, refuseLimitedMinor, joinByCode);
// 6 Oct 2026: a code's tournament, and which teams can enter it (before picking one).
router.get('/code/:code', authenticateToken, tournamentByCode);
router.get('/code/:code/teams', authenticateToken, joinOptions);
// Phase 5 security SEC-W-8 / SEC-W-4: invitations a person accepts (entry, official, co-organiser, squad place)
router.get('/invites/mine', authenticateToken, listMyInvites);
router.post('/invites/:inviteId/:action', authenticateToken, refuseLimitedMinor, answerInvite);
router.delete('/invites/:inviteId', authenticateToken, cancelInvite);
router.get('/:id/invites', authenticateToken, listTournamentInvites);
router.post('/:id/entry-check', authenticateToken, entryCheck);
router.get('/:id/my-teams', authenticateToken, myTeamsForEntry);
router.get('/:id', authenticateToken, getTournament);
router.get('/:id/bracket', authenticateToken, getBracket);
// E64-023: follow a tournament (its results, champion and announcements).
router.post('/:id/follow', authenticateToken, followTournament);
router.delete('/:id/follow', authenticateToken, unfollowTournament);
router.patch('/:id', authenticateToken, updateTournament);
router.post('/:id/events', authenticateToken, addEvents); // badminton gap 1
router.patch('/:id/fixtures', authenticateToken, updateFixtures);
router.post('/:id/generate-fixtures', authenticateToken, generateFixtures);
router.post('/:id/redraw', authenticateToken, redraw); // badminton 7.13
router.post('/:id/late-entry', authenticateToken, lateEntry); // F-R1-16: a late team, the draw made again
router.get('/:id/analytics', authenticateToken, getTournamentAnalytics);
router.get('/:id/standings', authenticateToken, getTournamentStandings);
router.get('/:id/top-performers', authenticateToken, getTournamentTopPerformers);
router.get('/:id/leaders/:stat', authenticateToken, getTournamentLeaderBoard); // audit #78: a whole board, paged
router.get('/:id/chat', authenticateToken, getTournamentChat);
router.get('/:id/officials', authenticateToken, getTournamentOfficials);
router.post('/:id/officials', authenticateToken, addTournamentOfficial);
router.delete('/:id/officials/:officialId', authenticateToken, removeTournamentOfficial);
router.get('/:id/organisers', authenticateToken, getTournamentOrganisers);
router.post('/:id/organisers', authenticateToken, addTournamentOrganiser);
router.delete('/:id/organisers/:userId', authenticateToken, removeTournamentOrganiser);
router.post('/:id/reassign-organiser', authenticateToken, reassignTournamentOrganiser);
router.post('/:id/entries/direct', authenticateToken, directAddTeam);
router.post('/:id/entries/:entryId/replace', authenticateToken, replaceWithdrawnTeam); // P2C-21
router.post('/:id/points-adjustments', authenticateToken, addPointsAdjustment); // P2C-12
router.delete('/:id/points-adjustments/:adjId', authenticateToken, removePointsAdjustment); // P2C-12
router.get('/:id/questions', authenticateToken, listQuestions); // P2C-7
router.get('/:id/history', authenticateToken, getTournamentHistory); // P2C-8
router.post('/:id/move-matches', authenticateToken, moveMatches); // P2C-5
router.post('/:id/postpone', authenticateToken, postponeTournament); // P2C-5
router.get('/:id/handover', authenticateToken, getHandover); // P2C-9
router.post('/:id/handover', authenticateToken, startHandover); // P2C-9
router.post('/:id/handover/answer', authenticateToken, answerHandover); // P2C-9
router.delete('/:id/handover', authenticateToken, cancelHandover); // P2C-9
router.post('/:id/bulk-teams', authenticateToken, bulkTeams); // P2C-1
router.post('/:id/bulk-entries', authenticateToken, bulkEntries); // BD-1: a singles / doubles event's players by pasting
router.get('/:id/shuttles', authenticateToken, getShuttles); // BD-10: the shuttles used (organisers)
router.get('/:id/my-fee', authenticateToken, myFee); // P2C-17
router.get('/:id/fee-claims', authenticateToken, feeClaims); // P2C-17
router.post('/:id/entries/:entryId/paid', authenticateToken, claimPaid); // P2C-17
router.post('/:id/entries/:entryId/paid/confirm', authenticateToken, confirmPaid); // P2C-17
router.post('/:id/entries/:entryId/paid/reject', authenticateToken, rejectPaid); // P2C-17
router.put('/:id/watch', authenticateToken, setWatchLink); // P2C-19
router.post('/:id/entries/approve', authenticateToken, approveEntries); // E64-007: approve many at once
router.post('/:id/entries', authenticateToken, refuseLimitedMinor, createEntry);
router.patch('/:id/entries/:entryId', authenticateToken, updateEntry);
// Stage 9 · T7: lucky losers from the qualifying draws.
router.get('/:id/lucky-losers', authenticateToken, getLuckyLosers);
// Stage 9 · T16: ladders and box leagues.
router.get('/:id/ladder', authenticateToken, getLadder);
router.post('/:id/ladder/challenges', authenticateToken, createLadderChallenge);
router.post('/:id/box/next-round', authenticateToken, nextBoxRound);
router.post('/:id/lucky-losers', authenticateToken, addLuckyLoser);
// Badminton gap 2: singles and pair entries.
router.post('/:id/enter-self', authenticateToken, refuseLimitedMinor, enterSelf);
router.post('/:id/entries/players', authenticateToken, refuseLimitedMinor, addPlayersEntry);
router.get('/:id/pairs', authenticateToken, getPairs);
router.post('/:id/pair-invites', authenticateToken, refuseLimitedMinor, createPairInvite);
router.post('/:id/pair-invites/:inviteId/:action', authenticateToken, refuseLimitedMinor, answerPairInvite);
// Badminton gap 5: the court board, sending the next match to a free court, running late.
router.get('/:id/court-board', authenticateToken, getCourtBoard);
// Badminton gap 8: winner, runner-up, semi-finalists (per event), with the players.
router.get('/:id/placings', authenticateToken, getPlacings);
// Stage 8 · F7: computed and organiser's awards.
router.get('/:id/awards', authenticateToken, getAwards);
router.put('/:id/awards', authenticateToken, setAwards);
// Stage 8 · F8: a draw of lots for teams level on every tie-break.
router.put('/:id/lots', authenticateToken, setLots);
// Q31: …or a decider match between the two level teams.
router.post('/:id/decider', authenticateToken, createDecider);
// Stage 12 · CH2: a Swiss run the FIDE way — byes asked for, checking / swapping, publishing.
router.get('/:id/swiss', authenticateToken, getSwiss);
router.put('/:id/swiss/byes', authenticateToken, setSwissBye);
router.post('/:id/swiss/swap', authenticateToken, swapSwissPairing);
router.post('/:id/swiss/publish', authenticateToken, publishSwissRound);
// Stage 12 follow-up: byes a player asks for.
router.get('/:id/swiss/bye-requests/mine', authenticateToken, myByeRequests);
router.post('/:id/swiss/bye-requests', authenticateToken, askSwissBye);
router.delete('/:id/swiss/bye-requests/:reqId', authenticateToken, withdrawSwissBye);
router.post('/:id/swiss/bye-requests/:reqId/decide', authenticateToken, decideSwissBye);
router.get('/:id/board-prizes', authenticateToken, getBoardPrizes); // Stage 12 · CH5
router.get('/:id/federation', authenticateToken, getFederation); // BG-10 B
router.put('/:id/federation/:teamId', authenticateToken, setFederation); // BG-10 B
router.get('/:id/export/trf', authenticateToken, exportTrf); // CH-4 B
router.get('/:id/rounds/:round/sheet', authenticateToken, getRoundSheet); // BG-9 B
router.get('/:id/prizes', authenticateToken, getPrizes); // BG-11 B
router.put('/:id/prizes', authenticateToken, setPrizes); // BG-11 B
router.post('/:id/prizes/confirm', authenticateToken, confirmPrizes); // BG-11 B
// Stage 8 · F3 / F16 / F5: squads, ID checks, bans.
router.get('/:id/squads/:teamId', authenticateToken, getSquad);
router.put('/:id/squads/:teamId', authenticateToken, setSquad);
router.patch('/:id/squads/:teamId/check', authenticateToken, checkSquadPlayer);
router.put('/:id/squad-lock', authenticateToken, setSquadLock);
router.get('/:id/discipline', authenticateToken, getDiscipline);
router.post('/:id/ban-changes', authenticateToken, changeBan); // FB-6
router.get('/:id/squad-positions', authenticateToken, getSquadPositions); // FB-7
router.delete('/:id/ban-changes/:changeId', authenticateToken, undoBanChange); // FB-6
// Stage 8 · F21: the organiser's announcements (any sport).
router.get('/:id/announcements', authenticateToken, listAnnouncements);
router.post('/:id/announcements', authenticateToken, postAnnouncement);
router.delete('/:id/announcements/:aid', authenticateToken, deleteAnnouncement);
router.get('/:id/entries', authenticateToken, getEntriesPage); // Oct 2026: entries a page at a time
// Badminton gap 6: after a retirement, the entry here and its players' entries in the other events.
router.get('/:id/teams/:teamId/related-entries', authenticateToken, relatedEntries);
router.post('/:id/next-to-court', authenticateToken, nextToCourt);
router.post('/:id/running-late', authenticateToken, runningLate);

// SC-433 · the offline tournament hub. The pack is everything the organiser's
// phone needs for a day with no signal; the lease keeps it to one phone; the
// discrepancies are the arguments the server refused to settle on its own.
router.get('/:id/offline-pack', authenticateToken, getOfflinePack);
router.post('/:id/hub-lease', authenticateToken, claimHub);
router.post('/:id/hub-lease/heartbeat', authenticateToken, heartbeatHub);
router.post('/:id/hub-lease/release', authenticateToken, releaseHub);
router.post('/:id/hub-lease/takeover', authenticateToken, takeOverHub);
router.post('/:id/hub-lease/matches', authenticateToken, setHubMatches); // E64-020: the matches the hub records
router.get('/:id/discrepancies', authenticateToken, listDiscrepancies);
router.post('/:id/discrepancies/:discrepancyId/resolve', authenticateToken, resolveDiscrepancy);

export default router;
