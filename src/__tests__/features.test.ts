import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CSGOGSI, getRoundWin, isMapOver, normalizeMapName, parseTeam } from '../index.ts';
import type { CSGORaw, Phase, Player, PlayerExtension, TeamExtension, RoundEndEvent, RoundWins, Team } from '../index';
import { createGSIPacket } from './data/index.ts';

test('mapEnd > shares the legacy matchEnd payload and fires once per detected map end', () => {
	for (const winner of ['CT', 'T'] as const) {
		const gsi = new CSGOGSI();
		const legacy: RoundEndEvent[] = [];
		const current: RoundEndEvent[] = [];
		gsi.on('matchEnd', event => legacy.push(event));
		gsi.on('mapEnd', event => current.push(event));

		gsi.digest(createGSIPacket());
		gsi.digest(createGSIPacket({ round: { phase: 'over', win_team: winner } }));
		assert.equal(legacy.length, 0);
		assert.equal(current.length, 0);

		gsi.digest(createGSIPacket());
		const finalPacket = createGSIPacket({
			map: { phase: 'gameover' },
			round: { phase: 'over', win_team: winner }
		});
		gsi.digest(finalPacket);
		gsi.digest(finalPacket);

		assert.equal(legacy.length, 1);
		assert.equal(current.length, 1);
		assert.strictEqual(current[0], legacy[0]);
		assert.equal(current[0]!.winner.side, winner);
		assert.equal(current[0]!.mapEnd, true);
	}
});

/** Feeds a map end as CS2 sent it in November 2026: round end in one packet, gameover 3 packets later. */
const playLateGameover = (
	gsi: CSGOGSI,
	round: number,
	before: [ct: number, t: number],
	after: [ct: number, t: number]
) => {
	const roundEnds: RoundEndEvent[] = [];
	const mapEnds: RoundEndEvent[] = [];
	const legacy: RoundEndEvent[] = [];
	gsi.on('roundEnd', event => roundEnds.push(event));
	gsi.on('mapEnd', event => mapEnds.push(event));
	gsi.on('matchEnd', event => legacy.push(event));

	const score = { team_ct: { score: after[0] }, team_t: { score: after[1] } };
	gsi.digest(
		createGSIPacket({ map: { round: round - 1, team_ct: { score: before[0] }, team_t: { score: before[1] } } })
	);
	const roundOver = createGSIPacket({ map: { round, ...score }, round: { phase: 'over', win_team: 'CT' } });
	gsi.digest(roundOver);
	gsi.digest(roundOver);
	const mapEndsBeforeGameover = mapEnds.length;

	const gameover = createGSIPacket({
		map: { phase: 'gameover', round, ...score },
		round: { phase: 'freezetime', win_team: 'CT' }
	});
	gsi.digest(gameover);
	gsi.digest(gameover);
	return { roundEnds, mapEnds, legacy, mapEndsBeforeGameover };
};

test('mapEnd > fires with the deciding round end when the score decides the map, before gameover arrives', () => {
	const { roundEnds, mapEnds, legacy, mapEndsBeforeGameover } = playLateGameover(new CSGOGSI(), 17, [12, 4], [13, 4]);

	assert.equal(mapEndsBeforeGameover, 1);
	assert.equal(roundEnds.length, 1);
	assert.equal(roundEnds[0]!.mapEnd, true);
	assert.equal(mapEnds.length, 1);
	assert.strictEqual(mapEnds[0], roundEnds[0]);
	assert.strictEqual(legacy[0], mapEnds[0]);
	assert.equal(mapEnds[0]!.winner.side, 'CT');
	assert.equal(mapEnds[0]!.winner.score, 13);
	assert.equal(mapEnds[0]!.loser.score, 4);
});

test('mapEnd > falls back to a later gameover when the score does not decide the map', () => {
	// 15-9 is not a final score for MR12, e.g. a server that plays out all rounds.
	const { roundEnds, mapEnds, legacy, mapEndsBeforeGameover } = playLateGameover(new CSGOGSI(), 24, [14, 9], [15, 9]);

	assert.equal(mapEndsBeforeGameover, 0);
	assert.equal(roundEnds.length, 1);
	assert.equal(roundEnds[0]!.mapEnd, false);
	assert.equal(mapEnds.length, 1);
	assert.strictEqual(legacy[0], mapEnds[0]);
	assert.equal(mapEnds[0]!.mapEnd, true);
	assert.equal(mapEnds[0]!.map.phase, 'gameover');
	assert.strictEqual(mapEnds[0]!.winner, roundEnds[0]!.winner);
	assert.equal(mapEnds[0]!.winner.score, 15);
});

test('match settings > default to tournament play: MR12, MR3 overtimes until a team wins', () => {
	const gsi = new CSGOGSI();
	assert.equal(gsi.regulationMR, 12);
	assert.equal(gsi.overtimeMR, 3);
	assert.equal(gsi.maxOvertimes, Infinity);
});

test('mapEnd > maxOvertimes decides whether a regulation tie ends the map', () => {
	for (const [maxOvertimes, expected] of [
		[0, 'mapEnd'],
		[1, 'overtime'],
		[Infinity, 'overtime']
	] as const) {
		const gsi = new CSGOGSI();
		gsi.maxOvertimes = maxOvertimes;
		const events: string[] = [];
		gsi.on('mapEnd', () => events.push('mapEnd'));
		gsi.on('overtime', () => events.push('overtime'));

		gsi.digest(createGSIPacket({ map: { round: 23, team_ct: { score: 11 }, team_t: { score: 12 } } }));
		gsi.digest(
			createGSIPacket({
				map: { round: 24, team_ct: { score: 12 }, team_t: { score: 12 } },
				round: { phase: 'over', win_team: 'CT' }
			})
		);

		assert.deepEqual(events, [expected], `maxOvertimes = ${maxOvertimes}`);
	}
});

test('mapEnd > a tie after the last allowed overtime ends the map from the score (Premier 15-15)', () => {
	for (const [maxOvertimes, ends] of [
		[1, true],
		[Infinity, false]
	] as const) {
		const gsi = new CSGOGSI();
		gsi.maxOvertimes = maxOvertimes;
		const roundEnds: boolean[] = [];
		let mapEnds = 0;
		gsi.on('roundEnd', roundEnd => roundEnds.push(roundEnd.mapEnd));
		gsi.on('mapEnd', () => mapEnds++);

		gsi.digest(createGSIPacket({ map: { round: 29, team_ct: { score: 15 }, team_t: { score: 14 } } }));
		gsi.digest(
			createGSIPacket({
				map: { round: 30, team_ct: { score: 15 }, team_t: { score: 15 } },
				round: { phase: 'over', win_team: 'T' }
			})
		);

		assert.deepEqual(roundEnds, [ends], `maxOvertimes = ${maxOvertimes}`);
		assert.equal(mapEnds, ends ? 1 : 0, `maxOvertimes = ${maxOvertimes}`);
	}
});

test('isMapOver > final scores for regulation, overtimes and draws', () => {
	const cases: [winner: number, loser: number, maxOvertimes: number, regulationMR: number, over: boolean][] = [
		[13, 11, Infinity, 12, true],
		[13, 0, Infinity, 12, true],
		[12, 11, Infinity, 12, false],
		[12, 12, Infinity, 12, false],
		[13, 12, Infinity, 12, false],
		[15, 13, Infinity, 12, false],
		[15, 15, Infinity, 12, false],
		[16, 14, Infinity, 12, true],
		[16, 12, Infinity, 12, true],
		[16, 15, Infinity, 12, false],
		[18, 18, Infinity, 12, false],
		[19, 16, Infinity, 12, true],
		[19, 17, Infinity, 12, true],
		[18, 16, Infinity, 12, false],
		[12, 12, 0, 12, true],
		[12, 11, 0, 12, false],
		[13, 11, 0, 12, true],
		[12, 12, 1, 12, false],
		[15, 15, 1, 12, true],
		[16, 14, 1, 12, true],
		[15, 14, 1, 12, false],
		[15, 15, 2, 12, false],
		[18, 18, 2, 12, true],
		[19, 17, 2, 12, true],
		[16, 14, Infinity, 15, true],
		[16, 15, Infinity, 15, false],
		[19, 17, Infinity, 15, true],
		[15, 15, 0, 15, true]
	];
	for (const [winner, loser, maxOvertimes, regulationMR, over] of cases) {
		assert.equal(
			isMapOver(winner, loser, regulationMR, 3, maxOvertimes),
			over,
			`${winner}-${loser}, MR${regulationMR}, maxOvertimes ${maxOvertimes}`
		);
	}
});

test('getRoundWin > attributes rounds across halftime and overtime side swaps', () => {
	const ct = { name: 'A', side: 'CT' } as Team;
	const t = { name: 'B', side: 'T' } as Team;
	const roundWins: RoundWins = {
		'1': 'ct_win_elimination',
		'13': 't_win_bomb',
		'25': 't_win_elimination',
		'28': 'ct_win_defuse'
	};
	// round 28 is being played: A is on CT in the second half of overtime 1
	const winner = (round: number) => getRoundWin(28, { ct, t }, roundWins, round, 12, 3)?.team.name;
	assert.equal(winner(1), 'A'); // starting sides
	assert.equal(winner(13), 'A'); // A on T after halftime
	assert.equal(winner(25), 'A'); // overtime 1 starts on the sides of the second half
	assert.equal(winner(28), 'A');
	assert.deepEqual(getRoundWin(28, { ct, t }, roundWins, 25, 12, 3), {
		team: ct,
		round: 25,
		side: 'T',
		outcome: 't_win_elimination'
	});
	assert.equal(getRoundWin(28, { ct, t }, roundWins, 2, 12, 3), null);
});

test('mapEnd > a later gameover is not credited to a round end it does not belong to', () => {
	const cases = {
		'the next freezetime started first': { round: 17, lastRound: { phase: 'freezetime' as const } },
		'map.round differs from the round end': {
			round: 18,
			lastRound: { phase: 'over' as const, win_team: 'CT' as const }
		}
	};
	for (const [name, { round, lastRound }] of Object.entries(cases)) {
		const gsi = new CSGOGSI();
		const mapEnds: RoundEndEvent[] = [];
		gsi.on('mapEnd', event => mapEnds.push(event));

		gsi.digest(createGSIPacket({ map: { round: 16 } }));
		gsi.digest(createGSIPacket({ map: { round: 17 }, round: { phase: 'over', win_team: 'CT' } }));
		gsi.digest(createGSIPacket({ map: { round: 17 }, round: lastRound }));
		gsi.digest(createGSIPacket({ map: { phase: 'gameover', round }, round: { phase: 'freezetime' } }));

		assert.equal(mapEnds.length, 0, name);
	}
});

test('emitter > multiple once listeners are each removed after one call', () => {
	const gsi = new CSGOGSI();
	const calls: string[] = [];
	gsi.once('warmupStart', () => calls.push('first'));
	gsi.once('warmupStart', () => calls.push('second'));
	gsi.emit('warmupStart');
	assert.equal(gsi.listenerCount('warmupStart'), 0);
	assert.equal(gsi.emit('warmupStart'), false);
	assert.deepEqual(calls, ['first', 'second']);
});

test('emitter > mixed prepended, once and persistent listeners preserve order', () => {
	const gsi = new CSGOGSI();
	const calls: string[] = [];
	gsi.on('warmupStart', () => calls.push('persistent'));
	gsi.once('warmupStart', () => calls.push('once'));
	gsi.prependOnceListener('warmupStart', () => calls.push('prepended'));
	gsi.emit('warmupStart');
	gsi.emit('warmupStart');
	assert.deepEqual(calls, ['prepended', 'persistent', 'once', 'persistent']);
});

test('emitter > new listeners wait for the next dispatch', () => {
	const gsi = new CSGOGSI();
	const calls: string[] = [];
	gsi.once('warmupStart', () => {
		calls.push('first');
		gsi.on('warmupStart', () => calls.push('new'));
	});
	gsi.once('warmupStart', () => calls.push('second'));
	gsi.emit('warmupStart');
	assert.deepEqual(calls, ['first', 'second']);
	gsi.emit('warmupStart');
	assert.deepEqual(calls, ['first', 'second', 'new']);
});

test('emitter > off removes one duplicate registration and rawListeners returns functions', () => {
	const gsi = new CSGOGSI();
	let calls = 0;
	const listener = () => calls++;
	gsi.on('warmupStart', listener);
	gsi.on('warmupStart', listener);
	gsi.off('warmupStart', listener);
	assert.deepEqual(gsi.rawListeners('warmupStart'), [listener]);
	gsi.emit('warmupStart');
	assert.equal(calls, 1);
});

test('emitter > repeated once registration of the same function is consumed', () => {
	const gsi = new CSGOGSI();
	let calls = 0;
	const listener = () => calls++;
	gsi.once('warmupStart', listener);
	gsi.once('warmupStart', listener);
	gsi.emit('warmupStart');
	gsi.emit('warmupStart');
	assert.equal(calls, 2);
	assert.equal(gsi.listenerCount('warmupStart'), 0);
});

test('emitter > single once listener is removed before recursive emission', () => {
	const gsi = new CSGOGSI();
	let calls = 0;
	gsi.once('warmupStart', () => {
		calls++;
		assert.equal(gsi.emit('warmupStart'), false);
	});
	gsi.emit('warmupStart');
	assert.equal(calls, 1);
});

test('emitter > lifecycle notifications cover once registration and consumption', () => {
	const gsi = new CSGOGSI();
	const added: string[] = [];
	const removed: string[] = [];
	gsi.on('newListener', name => added.push(name));
	gsi.on('removeListener', name => removed.push(name));
	const listener = () => {};
	gsi.once('warmupStart', listener);
	gsi.emit('warmupStart');
	gsi.off('warmupStart', listener);
	assert.ok(added.includes('warmupStart'));
	assert.deepEqual(removed, ['warmupStart']);
});

test('emitter > removeAllListeners without a name clears every event', () => {
	const gsi = new CSGOGSI();
	gsi.on('warmupStart', () => {});
	gsi.on('warmupEnd', () => {});
	gsi.removeAllListeners();
	assert.deepEqual(gsi.eventNames(), []);
});

test('team > zero series score overrides raw score, absent extension retains it', () => {
	const raw = createGSIPacket().map!.team_ct;
	raw.matches_won_this_series = 2;
	const extension: TeamExtension = {
		id: 'team',
		name: 'Team',
		country: null,
		logo: null,
		map_score: 0,
		extra: {}
	};
	assert.equal(parseTeam(raw, 'left', 'CT', extension).matches_won_this_series, 0);
	assert.equal(parseTeam(raw, 'left', 'CT', { ...extension, map_score: 1 }).matches_won_this_series, 1);
	assert.equal(parseTeam(raw, 'left', 'CT', null).matches_won_this_series, 2);
	const gsi = new CSGOGSI();
	gsi.teams.left = extension;
	assert.equal(gsi.digest(createGSIPacket({ map: { team_ct: raw } }))?.map.team_ct.matches_won_this_series, 0);
});

test('player > extension matches by steamid with an application id', () => {
	const extension: PlayerExtension = {
		id: 'player-1',
		steamid: '76561199031036917',
		name: 'Override',
		realName: null,
		country: null,
		avatar: null,
		extra: {}
	};
	const gsi = new CSGOGSI();
	gsi.players = [extension];
	const result = gsi.digest(createGSIPacket());
	assert.equal(result?.players.find(player => player.steamid === extension.steamid)?.name, 'Override');
});

test('roundStart > emits no arguments with current round state available', () => {
	const gsi = new CSGOGSI();
	const rounds: number[] = [];
	gsi.on('roundStart', (...args) => {
		assert.deepEqual(args, []);
		rounds.push(gsi.current!.map.round + 1);
		assert.equal(gsi.current?.round?.phase, 'live');
		assert.equal(gsi.last?.round?.phase, 'freezetime');
	});
	for (const round of [0, 12, 24, 27, 30]) {
		gsi.digest(createGSIPacket({ map: { round }, round: { phase: 'freezetime' } }));
		gsi.digest(createGSIPacket({ map: { round }, round: { phase: 'live' } }));
		gsi.digest(createGSIPacket({ map: { round }, round: { phase: 'live' } }));
	}
	assert.deepEqual(rounds, [1, 13, 25, 28, 31]);
});

test('roundStart > does not infer a start from the first live packet or a pause', () => {
	const gsi = new CSGOGSI();
	let calls = 0;
	gsi.on('roundStart', () => calls++);
	gsi.digest(createGSIPacket());
	gsi.digest(createGSIPacket({ phase_countdowns: { phase: 'paused' } }));
	gsi.digest(createGSIPacket({ phase_countdowns: { phase: 'live' } }));
	assert.equal(calls, 0);
});

test('roundStart > ignores warmup, missing round state, and cross-map comparisons', () => {
	const gsi = new CSGOGSI();
	let calls = 0;
	gsi.on('roundStart', () => calls++);
	gsi.digest(createGSIPacket({ map: { phase: 'warmup' }, round: { phase: 'freezetime' } }));
	gsi.digest(createGSIPacket({ map: { phase: 'warmup' }, round: { phase: 'live' } }));
	gsi.digest({ ...createGSIPacket(), round: undefined });
	gsi.digest(createGSIPacket());
	gsi.digest(createGSIPacket({ round: { phase: 'freezetime' } }));
	gsi.digest(createGSIPacket({ map: { name: 'de_nuke' } }));
	assert.equal(calls, 0);
});

test('observerTargetChange > carries previous/current players and free-camera transitions', () => {
	const gsi = new CSGOGSI();
	const changes: [Player | null, Player | null][] = [];
	gsi.on('observerTargetChange', (from, to) => changes.push([from, to]));
	const first = '76561199031036917';
	const second = '76561198238326438';
	const packet = (steamid: string) => createGSIPacket({ player: { steamid } });
	gsi.digest(packet(first));
	gsi.digest(packet(second));
	gsi.digest(packet(second));
	gsi.digest(packet('observer-camera'));
	gsi.digest(packet(first));
	assert.deepEqual(
		changes.map(([from, to]) => [from?.steamid ?? null, to?.steamid ?? null]),
		[
			[first, second],
			[second, null],
			[null, first]
		]
	);
});

test('observerTargetChange > no event for first/missing target or a new map', () => {
	const gsi = new CSGOGSI();
	let calls = 0;
	gsi.on('observerTargetChange', () => calls++);
	gsi.digest({ ...createGSIPacket(), player: undefined });
	gsi.digest({ ...createGSIPacket(), player: undefined });
	gsi.digest(createGSIPacket({ map: { name: 'de_nuke' } }));
	assert.equal(calls, 0);
});

test('map names > normalize workshop paths, separators, case and compiled extensions', () => {
	for (const name of ['de_mirage', 'workshop/123/de_mirage', 'maps\\DE_MIRAGE.bsp', 'DE_MIRAGE.VPK']) {
		assert.equal(normalizeMapName(name), 'de_mirage');
		assert.equal(CSGOGSI.findSite(name, [0, -1000, 0]), 'A');
	}
	assert.equal(CSGOGSI.findSite('constructor', [0, 0, 0]), null);
	assert.equal(CSGOGSI.findSite('__proto__', [0, 0, 0]), null);
});

test('bombsites > configured resolvers work in digest and are isolated per instance', () => {
	const gsi = new CSGOGSI({ bombsiteResolvers: { 'maps/DE_CUSTOM.bsp': ([x]) => (x! > 0 ? 'A' : 'B') } });
	const packet = createGSIPacket({
		map: { name: 'workshop/123/de_custom' },
		bomb: { state: 'planted', position: '1, 2, 3' }
	});
	assert.equal(gsi.digest(packet)?.bomb?.site, 'A');
	assert.equal(gsi.current?.map.name, 'workshop/123/de_custom');
	assert.equal(gsi.findSite('de_custom', [-1, 2, 3]), 'B');
	assert.equal(new CSGOGSI().findSite('de_custom', [1, 2, 3]), null);
	assert.equal(CSGOGSI.findSite('de_custom', [1, 2, 3]), null);
});

test('bombsites > override null is authoritative and removing it restores defaults', () => {
	const gsi = new CSGOGSI();
	assert.equal(
		gsi.setBombsiteResolver('DE_MIRAGE.bsp', () => null),
		gsi
	);
	assert.equal(gsi.findSite('workshop/123/de_mirage', [0, -1000, 0]), null);
	assert.equal(CSGOGSI.findSite('de_mirage', [0, -1000, 0]), 'A');
	gsi.removeBombsiteResolver('workshop/123/DE_MIRAGE');
	assert.equal(gsi.findSite('de_mirage', [0, -1000, 0]), 'A');
});

test('bombsites > active site states use overrides while carried/dropped/exploded do not', () => {
	const gsi = new CSGOGSI({ bombsiteResolvers: { de_mirage: () => 'B' } });
	for (const state of ['planting', 'planted', 'defusing', 'defused'] as const) {
		assert.equal(gsi.digest(createGSIPacket({ bomb: { state } }))?.bomb?.site, 'B');
	}
	for (const state of ['carried', 'dropped', 'exploded'] as const) {
		assert.equal(gsi.digest(createGSIPacket({ bomb: { state } }))?.bomb?.site, null);
	}
});

test('map names > equivalent names preserve damage history and round transitions', () => {
	const gsi = new CSGOGSI();
	const rounds: number[] = [];
	gsi.on('roundStart', () => rounds.push(gsi.current!.map.round + 1));
	gsi.digest(createGSIPacket({ map: { name: 'workshop/123/de_mirage', round: 1 }, round: { phase: 'freezetime' } }));
	gsi.digest(createGSIPacket({ map: { name: 'maps\\DE_MIRAGE.bsp', round: 2 } }));
	assert.equal(gsi.damage.length, 2);
	assert.deepEqual(rounds, [3]);
});

// Compile-only assertions also exercise the package's exported declarations during typecheck.
function publicTypes(gsi: CSGOGSI, raw: CSGORaw) {
	const phase: Phase = { phase: 'live', phase_ends_in: 10 };
	gsi.on('roundStart', () => gsi.current?.map.round);
	gsi.on('observerTargetChange', (from, to) => [from?.steamid, to?.steamid]);
	gsi.emit('raw', raw);
	gsi.emit('roundStart');
	// @ts-expect-error roundStart has no payload.
	gsi.emit('roundStart', 1);
	// @ts-expect-error roundStart callbacks cannot require a round argument.
	gsi.on('roundStart', (round: number) => {});
	// @ts-expect-error PlayerExtension requires an application id.
	const player: PlayerExtension = {
		steamid: '1',
		name: 'Player',
		realName: null,
		country: null,
		avatar: null,
		extra: {}
	};
	return phase;
}
