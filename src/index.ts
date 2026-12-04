import type {
	GameState,
	GameStateRaw,
	Events,
	KillEvent,
	Observer,
	PlayerExtension,
	KillEventRaw,
	RoundEndEvent,
	TeamExtension,
	RoundResult,
	EventNames
} from './interfaces';
import type { HurtEventRaw } from './mirv';
import type { MirvDigestResult, HurtEvent } from './parsed';
import {
	getRoundWin,
	mapSteamIDToPlayer,
	parseTeam,
	getHalfFromRound,
	didTeamWinThatRound,
	parseGrenades,
	isMapOver
} from './utils.ts';

import { TypedEventEmitter, type ArgumentEvents } from './typedEmitter.ts';
import { findBombsite, normalizeMapName, type BombsiteResolver, type CSGOGSIOptions } from './bombsites.ts';

type EventArguments = { [K in keyof Events]: Parameters<Events[K]> } & Record<string, any[]>;

type EventCallbacks =
	| Events
	| {
			[K in keyof EventArguments]: K extends keyof Events ? Events[K] : ArgumentEvents<EventArguments>[K];
	  };

type RoundPlayerDamage = {
	steamid: string;
	damage: number;
};

type RoundDamage = {
	round: number;
	players: RoundPlayerDamage[];
};

class CSGOGSI extends TypedEventEmitter<EventArguments, EventCallbacks, EventNames> {
	private readonly bombsiteResolvers = new Map<string, BombsiteResolver>();
	/** The latest roundEnd payload, for matching a gameover that arrives after it. */
	private lastRoundEnd?: RoundEndEvent;
	teams: {
		left: TeamExtension | null;
		right: TeamExtension | null;
	};
	damage: RoundDamage[];
	players: PlayerExtension[];
	overtimeMR: number;
	regulationMR: number;
	/**
	 * Overtimes played before a tie ends the map as a draw: `0` makes a regulation tie a draw, `1` is Premier,
	 * and `Infinity` plays overtimes until a team wins, as tournaments do.
	 */
	maxOvertimes: number;
	last?: GameState;
	current?: GameState;

	constructor(options: CSGOGSIOptions = {}) {
		super();
		for (const [mapName, resolver] of Object.entries(options.bombsiteResolvers ?? {})) {
			this.setBombsiteResolver(mapName, resolver);
		}
		this.teams = {
			left: null,
			right: null
		};
		this.players = [];
		// tournament defaults: MR12, MR3 overtimes until a team wins
		this.overtimeMR = 3;
		this.regulationMR = 12;
		this.maxOvertimes = Infinity;
		this.damage = [];
	}

	/** Override site lookup for one map on this parser instance. */
	setBombsiteResolver(mapName: string, resolver: BombsiteResolver): this {
		this.bombsiteResolvers.set(normalizeMapName(mapName), resolver);
		return this;
	}

	/** Remove an override and restore built-in lookup for this map. */
	removeBombsiteResolver(mapName: string): this {
		this.bombsiteResolvers.delete(normalizeMapName(mapName));
		return this;
	}

	findSite(mapName: string, position: number[]) {
		const name = normalizeMapName(mapName);
		const resolver = this.bombsiteResolvers.get(name);
		return resolver ? resolver(position) : findBombsite(name, position);
	}

	digest(raw: GameStateRaw): GameState | null {
		if (!raw.allplayers || !raw.map || !raw.phase_countdowns) {
			return null;
		}
		this.emit('raw', raw);
		let isCTLeft = true;

		const examplePlayerT = Object.values(raw.allplayers).find(
			({ observer_slot, team }) => observer_slot && team === 'T'
		);
		const examplePlayerCT = Object.values(raw.allplayers).find(
			({ observer_slot, team }) => observer_slot && team === 'CT'
		);

		if (examplePlayerCT && examplePlayerCT.observer_slot && examplePlayerT && examplePlayerT.observer_slot) {
			if ((examplePlayerCT.observer_slot || 10) > (examplePlayerT.observer_slot || 10)) {
				isCTLeft = false;
			}
		}

		const bomb = raw.bomb;

		const teamCT = parseTeam(
			raw.map.team_ct,
			isCTLeft ? 'left' : 'right',
			'CT',
			isCTLeft ? this.teams.left : this.teams.right
		);
		const teamT = parseTeam(
			raw.map.team_t,
			isCTLeft ? 'right' : 'left',
			'T',
			isCTLeft ? this.teams.right : this.teams.left
		);

		const playerMapper = mapSteamIDToPlayer(raw.allplayers, { CT: teamCT, T: teamT }, this.players);

		const players = Object.keys(raw.allplayers).map(playerMapper);
		const observed = players.find(player => raw.player && player.steamid === raw.player.steamid) || null;

		const observer: Observer = {
			activity: raw.player?.activity,
			spectarget: raw.player?.spectarget,
			position: raw.player?.position.split(', ').map(n => Number(n)),
			forward: raw.player?.forward.split(', ').map(n => Number(n))
		};

		const rounds: RoundResult[] = [];

		if (raw.round && raw.map && raw.map.round_wins) {
			let currentRound = raw.map.round + 1;

			if (raw.round && (raw.round.phase === 'over' || raw.map?.phase === 'gameover')) {
				currentRound = raw.map.round;
			}
			for (let i = 1; i <= currentRound; i++) {
				const result = getRoundWin(
					currentRound,
					{ ct: teamCT, t: teamT },
					raw.map.round_wins,
					i,
					this.regulationMR,
					this.overtimeMR
				);
				if (!result) continue;

				rounds.push(result);
			}
		}

		if (this.last && normalizeMapName(this.last.map.name) !== normalizeMapName(raw.map.name)) {
			this.damage = [];
		}

		let currentRoundForDamage = raw.map.round + 1;
		if (raw.round && (raw.round.phase === 'over' || raw.map?.phase === 'gameover')) {
			currentRoundForDamage = raw.map.round;
		}
		let currentRoundDamage = this.damage.find(damage => damage.round === currentRoundForDamage);

		if (!currentRoundDamage) {
			currentRoundDamage = {
				round: currentRoundForDamage,
				players: []
			};

			this.damage.push(currentRoundDamage);
		}

		if (
			(raw.map.round === 0 && raw.phase_countdowns.phase === 'freezetime') ||
			raw.phase_countdowns.phase === 'warmup'
		) {
			this.damage = [];
		}

		currentRoundDamage.players = players.map(player => ({
			steamid: player.steamid,
			damage: player.state.round_totaldmg
		}));

		for (const player of players) {
			const { current, damage } = this;
			if (!current) continue;

			const damageForRound = damage.filter(damageEntry => damageEntry.round < currentRoundForDamage);

			if (damageForRound.length === 0) continue;
			//damagex.players.find(player => player.steamid === steamid).damage
			const damageEntries = damageForRound.map(damageEntry => {
				const playerDamageEntry = damageEntry.players.find(
					playerDamage => playerDamage.steamid === player.steamid
				);
				return playerDamageEntry ? playerDamageEntry.damage : 0;
			});
			const adr = damageEntries.reduce((a, b) => a + b, 0) / (raw.map.round || 1);
			player.state.adr = Math.floor(adr);
		}

		const data: GameState = {
			provider: raw.provider,
			observer,
			round: raw.round
				? {
						phase: raw.round.phase,
						bomb: raw.round.bomb,
						win_team: raw.round.win_team
					}
				: null,
			player: observed,
			players: players,
			bomb: bomb
				? {
						state: bomb.state,
						countdown: bomb.countdown ? parseFloat(bomb.countdown) : undefined,
						position: bomb.position.split(', ').map(pos => parseFloat(pos)),
						player: players.find(player => player.steamid === bomb.player) || undefined,
						site:
							bomb.state === 'planted' ||
							bomb.state === 'defused' ||
							bomb.state === 'defusing' ||
							bomb.state === 'planting'
								? this.findSite(
										raw.map.name,
										bomb.position.split(', ').map(n => parseFloat(n))
									)
								: null
					}
				: null,
			grenades: parseGrenades(raw.grenades),
			phase_countdowns: {
				phase: raw.phase_countdowns.phase,
				phase_ends_in: parseFloat(raw.phase_countdowns.phase_ends_in),
				timeout_team:
					raw.phase_countdowns.phase === 'timeout_ct'
						? teamCT
						: raw.phase_countdowns.phase === 'timeout_t'
							? teamT
							: undefined
			},
			auth: raw.auth,
			map: {
				mode: raw.map.mode,
				name: raw.map.name,
				phase: raw.map.phase,
				round: raw.map.round,
				team_ct: teamCT,
				team_t: teamT,
				num_matches_to_win_series: raw.map.num_matches_to_win_series,
				current_spectators: raw.map.current_spectators,
				souvenirs_total: raw.map.souvenirs_total,
				round_wins: raw.map.round_wins ?? {},
				rounds
			}
		};

		this.current = data;

		if (data.map.phase === 'warmup' && this.last?.map.phase !== 'warmup') {
			this.emit('warmupStart');
		}

		if (!this.last) {
			this.emit('data', data);
			this.last = data;
			return data;
		}
		const last = this.last;

		if (data.map.phase !== 'warmup' && last.map.phase === 'warmup') {
			this.emit('warmupEnd');
		}

		if (normalizeMapName(last.map.name) === normalizeMapName(data.map.name)) {
			if (
				data.map.phase === 'live' &&
				last.round &&
				last.round.phase !== 'live' &&
				data.round?.phase === 'live'
			) {
				this.emit('roundStart');
			}

			if (last.player?.steamid !== data.player?.steamid) {
				this.emit('observerTargetChange', last.player, data.player);
			}
		}

		// Round end
		if (last.round && data.round && data.round.win_team && !last.round.win_team) {
			const winner = data.round.win_team === 'CT' ? data.map.team_ct : data.map.team_t;
			const loser = data.round.win_team === 'CT' ? data.map.team_t : data.map.team_ct;

			const oldWinner = data.round.win_team === 'CT' ? last.map.team_ct : last.map.team_t;

			if (winner.score === oldWinner.score) {
				winner.score += 1;
			}

			const roundEnd: RoundEndEvent = {
				winner,
				loser,
				map: data.map,
				// CS2 can send gameover a few packets after the deciding round, so the score decides as well.
				mapEnd:
					data.map.phase === 'gameover' ||
					isMapOver(winner.score, loser.score, this.regulationMR, this.overtimeMR, this.maxOvertimes)
			};
			this.lastRoundEnd = roundEnd;
			this.emit('roundEnd', roundEnd);

			// Map end, with the legacy event retained for existing consumers.
			if (roundEnd.mapEnd && last.map.phase !== 'gameover') {
				this.emit('matchEnd', roundEnd);
				this.emit('mapEnd', roundEnd);
			}

			if (!roundEnd.mapEnd && winner.score === this.regulationMR && loser.score === this.regulationMR) {
				this.emit('overtime');
			}
		} else if (data.map.phase === 'gameover' && last.map.phase !== 'gameover') {
			// A map end the score did not show, e.g. other server settings: gameover a few packets after the
			// round end. map.round does not change in between, so it belongs to that round while it is over.
			const previous = this.lastRoundEnd;
			if (
				previous &&
				!previous.mapEnd &&
				last.round?.phase === 'over' &&
				previous.map.round === data.map.round &&
				normalizeMapName(previous.map.name) === normalizeMapName(data.map.name)
			) {
				const mapEnd: RoundEndEvent = { ...previous, map: data.map, mapEnd: true };
				this.emit('matchEnd', mapEnd);
				this.emit('mapEnd', mapEnd);
			}
		}

		//Bomb actions
		if (last.bomb && data.bomb) {
			if (
				last.bomb.state === 'planting' &&
				data.bomb.state !== 'planting' &&
				data.bomb.state !== 'planted' &&
				data.bomb.state !== 'defusing'
			) {
				this.emit('bombPlantStop', last.bomb.player);
			}
			if ((last.bomb.state === 'planting' || last.bomb.state === 'carried') && data.bomb.state === 'planted') {
				this.emit('bombPlant', last.bomb.player);
			} else if (last.bomb.state !== 'exploded' && data.bomb.state === 'exploded') {
				this.emit('bombExplode');
			} else if (last.bomb.state !== 'defused' && data.bomb.state === 'defused') {
				this.emit('bombDefuse', last.bomb.player);
			} else if (last.bomb.state !== 'defusing' && data.bomb.state === 'defusing') {
				this.emit('defuseStart', data.bomb.player);
			} else if (last.bomb.state === 'defusing' && data.bomb.state !== 'defusing') {
				this.emit('defuseStop', last.bomb.player);
			} else if (last.bomb.state !== 'planting' && data.bomb.state === 'planting') {
				this.emit('bombPlantStart', last.bomb.player);
			}
		} else if (!last.bomb && data.bomb && data.bomb.state === 'exploded') {
			this.emit('bombExplode');
		}

		// Intermission (between halfs)
		if (data.map.phase === 'intermission' && last.map.phase !== 'intermission') {
			this.emit('intermissionStart');
		} else if (data.map.phase !== 'intermission' && last.map.phase === 'intermission') {
			this.emit('intermissionEnd');
		}

		const { phase } = data.phase_countdowns;
		const lastPhase = last.phase_countdowns.phase;

		// Generic phase transition
		if (phase && lastPhase && phase !== lastPhase) {
			this.emit('phaseChange', lastPhase, phase);
		}

		// Freezetime (between round end & start)
		if (phase === 'freezetime' && lastPhase !== 'freezetime') {
			this.emit('freezetimeStart');
		} else if (phase !== 'freezetime' && lastPhase === 'freezetime') {
			this.emit('freezetimeEnd');
		}

		// Pauses
		if (phase && lastPhase) {
			if (phase === 'paused' && lastPhase !== 'paused') {
				this.emit('pauseStart');
			} else if (phase !== 'paused' && lastPhase === 'paused') {
				this.emit('pauseEnd');
			}
		}

		// Timeouts
		if (phase && lastPhase) {
			if (phase.startsWith('timeout') && !lastPhase.startsWith('timeout')) {
				const team = phase === 'timeout_ct' ? teamCT : teamT;

				this.emit('timeoutStart', team);
			} else if (lastPhase.startsWith('timeout') && !phase.startsWith('timeout')) {
				this.emit('timeoutEnd');
			}
		}

		const mvp =
			data.players.find(player => {
				const previousData = last.players.find(previousPlayer => previousPlayer.steamid === player.steamid);
				if (!previousData) return false;
				if (player.stats.mvps > previousData.stats.mvps) return true;
				return false;
			}) || null;

		if (mvp) {
			this.emit('mvp', mvp);
		}
		this.emit('data', data);
		this.last = data;
		return data;
	}

	/** @deprecated Legacy event ingestion; retained for compatibility. */
	digestMIRV(raw: KillEventRaw | HurtEventRaw, eventType = 'player_death'): MirvDigestResult {
		if (eventType === 'player_death') {
			const rawKill = raw as KillEventRaw;

			if (!this.last) {
				return null;
			}
			const data = rawKill.keys;
			const killer = this.last.players.find(player => player.steamid === data.attacker.xuid);
			const victim = this.last.players.find(player => player.steamid === data.userid.xuid);
			const assister = this.last.players.find(
				player => player.steamid === data.assister.xuid && data.assister.xuid !== '0'
			);
			if (!victim) {
				return null;
			}
			const kill: KillEvent = {
				killer: killer || (data.weapon === 'trigger_hurt' || data.weapon === 'worldspawn' ? victim : null),
				victim,
				assister: assister || null,
				flashed: data.assistedflash,
				headshot: data.headshot,
				weapon: data.weapon,
				wallbang: data.penetrated > 0,
				attackerblind: data.attackerblind,
				thrusmoke: data.thrusmoke,
				noscope: data.noscope,
				attackerinair: data.attackerinair
			};
			this.emit('kill', kill);
			return kill;
		}
		const rawHurt = raw as HurtEventRaw;

		if (!this.last) {
			return null;
		}
		const data = rawHurt.keys;
		const attacker = this.last.players.find(player => player.steamid === data.attacker.xuid);
		const victim = this.last.players.find(player => player.steamid === data.userid.xuid);

		if (!attacker || !victim) {
			return null;
		}
		const kill: HurtEvent = {
			attacker,
			victim,
			health: data.health,
			armor: data.armor,
			weapon: data.weapon,
			dmg_health: data.dmg_health,
			dmg_armor: data.dmg_armor,
			hitgroup: data.hitgroup
		};
		this.emit('hurt', kill);
		return kill;
	}

	static findSite(mapName: string, position: number[]) {
		return findBombsite(normalizeMapName(mapName), position);
	}
}

export {
	CSGOGSI,
	mapSteamIDToPlayer,
	parseTeam,
	getHalfFromRound,
	didTeamWinThatRound,
	isMapOver,
	getRoundWin,
	type RoundDamage
};

export type {
	GameState,
	GameStateRaw,
	Side,
	RoundOutcome,
	WeaponType,
	Observer,
	HurtEventRaw,
	WeaponRaw,
	TeamRaw,
	PlayerRaw,
	PlayerObservedRaw,
	PlayersRaw,
	Provider,
	HurtEvent,
	RoundWins,
	MapRaw,
	RoundRaw,
	BombRaw,
	PhaseCountdownRaw,
	PhaseCountdown,
	Events,
	Team,
	Player,
	Bomb,
	MapState,
	RoundState,
	RoundEndEvent,
	KillEvent,
	KillEventRaw,
	TeamExtension,
	RoundResult,
	PlayerExtension,
	Orientation,
	Grenade,
	GrenadeBaseRaw,
	GrenadeBase,
	DecoySmokeGrenade,
	DecoySmokeGrenadeRaw,
	InfernoGrenade,
	InfernoGrenadeRaw,
	FragOrFireBombOrFlashbangGrenade,
	FragOrFireBombOrFlashbangGrenadeRaw,
	Weapon,
	GrenadeRaw
} from './interfaces';

export type {
	Score,
	CSGO,
	CSGORaw,
	Phase,
	PhaseRaw,
	Map,
	Round,
	RoundInfo,
	RawKill,
	RawHurt,
	DigestMirvType,
	FragOrFireBombOrFlashbandGrenade,
	FragOrFireBombOrFlashbandGrenadeRaw,
	MirvDigestResult
} from './interfaces';

export { normalizeMapName } from './bombsites.ts';
export type { Bombsite, BombsiteResolver, CSGOGSIOptions } from './bombsites.ts';
