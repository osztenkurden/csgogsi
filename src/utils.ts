import type {
	PlayerRaw,
	Team,
	PlayerExtension,
	Player,
	PlayersRaw,
	Side,
	Orientation,
	TeamExtension,
	TeamRaw,
	RoundResult,
	RoundWins
} from '.';
import type { GrenadeRaw } from './csgo';
import type { Grenade } from './parsed';

const parsePlayer = (basePlayer: PlayerRaw, steamid: string, team: Team, extensions: PlayerExtension[]) => {
	const extension = extensions.find(player => player.steamid === steamid);
	const player: Player = {
		steamid,
		name: (extension && extension.name) || basePlayer.name,
		defaultName: basePlayer.name,
		clan: basePlayer.clan,
		observer_slot: basePlayer.observer_slot,
		stats: basePlayer.match_stats,
		weapons: Object.entries(basePlayer.weapons).map(([id, weapon]) => ({ ...weapon, id })),
		state: { ...basePlayer.state, smoked: basePlayer.state.smoked || 0, adr: 0 },
		position: basePlayer.position.split(', ').map(pos => Number(pos)),
		forward: basePlayer.forward.split(', ').map(pos => Number(pos)),
		team,
		avatar: (extension && extension.avatar) || null,
		country: (extension && extension.country) || null,
		realName: (extension && extension.realName) || null,
		extra: (extension && extension.extra) || {}
	};

	return player;
};

export const mapSteamIDToPlayer =
	(players: PlayersRaw, teams: { CT: Team; T: Team }, extensions: PlayerExtension[]) => (steamid: string) =>
		parsePlayer(players[steamid]!, steamid, teams[players[steamid]!.team], extensions);

export const parseTeam = (
	team: TeamRaw,
	orientation: Orientation,
	side: Side,
	extension: TeamExtension | null
): Team => ({
	score: team.score,
	logo: (extension && extension.logo) || null,
	consecutive_round_losses: team.consecutive_round_losses,
	timeouts_remaining: team.timeouts_remaining,
	matches_won_this_series: extension?.map_score ?? team.matches_won_this_series,
	side,
	name: (extension && extension.name) || team.name || (side === 'CT' ? 'Counter-Terrorists' : 'Terrorists'),
	country: (extension && extension.country) || null,
	id: (extension && extension.id) || null,
	orientation,
	extra: (extension && extension.extra) || {}
});

export const getHalfFromRound = (round: number, regulationMR: number, mr: number) => {
	let currentRoundHalf = 1;
	if (round <= 2 * regulationMR) {
		currentRoundHalf = round <= regulationMR ? 1 : 2;
	} else {
		const roundInOT = ((round - (2 * regulationMR + 1)) % (mr * 2)) + 1;
		currentRoundHalf = roundInOT <= mr ? 1 : 2;
	}
	return currentRoundHalf;
};

/** 0 while teams play their starting sides, 1 while swapped. Sides swap at each halftime, not when an overtime starts. */
const getSideSwap = (round: number, regulationMR: number, mr: number) => {
	const half = getHalfFromRound(round, regulationMR, mr);
	if (round <= 2 * regulationMR) return half - 1;
	const overtime = Math.floor((round - (2 * regulationMR + 1)) / (mr * 2));
	return (overtime + half) % 2;
};

export const didTeamWinThatRound = (
	team: Team,
	round: number,
	wonBy: Side,
	currentRound: number,
	regulationMR: number,
	mr: number
) => {
	// teams were on the same sides in round and currentRound === (team is on the winning side)
	const currentRoundSwap = getSideSwap(currentRound, regulationMR, mr);
	const roundToCheckSwap = getSideSwap(round, regulationMR, mr);

	return (team.side === wonBy) === (currentRoundSwap === roundToCheckSwap);
};

/**
 * Whether a round that leaves these scores decides the map: a team reaches regulationMR + 1, or wins an
 * overtime with its overtimeMR + 1st round and a two-round lead. A tie ends the map as a draw once
 * maxOvertimes overtimes are played (with 0, after regulation). Assumes a decided map is not played out
 * (mp_match_can_clinch 1).
 */
export const isMapOver = (
	winnerScore: number,
	loserScore: number,
	regulationMR: number,
	overtimeMR: number,
	maxOvertimes: number
) => {
	// Each overtime starts tied at regulationMR + n * overtimeMR.
	if (winnerScore === loserScore) return winnerScore === regulationMR + maxOvertimes * overtimeMR;
	if (winnerScore <= regulationMR) return false;
	if (maxOvertimes === 0) return true;
	return (winnerScore - regulationMR - 1) % overtimeMR === 0 && winnerScore - loserScore >= 2;
};

const parseGrenade = (grenade: GrenadeRaw, id: string): Grenade => {
	if (grenade.type === 'inferno') {
		return {
			...grenade,
			id,
			flames: Object.entries(grenade.flames).map(([id, position]) => ({
				id,
				position: position.split(', ').map(parseFloat)
			})),
			lifetime: parseFloat(grenade.lifetime)
		};
	}

	if (grenade.type === 'smoke' || grenade.type === 'decoy') {
		return {
			...grenade,
			id,
			velocity: grenade.velocity.split(', ').map(parseFloat),
			position: grenade.position.split(', ').map(parseFloat),
			lifetime: parseFloat(grenade.lifetime),
			effecttime: parseFloat(grenade.effecttime)
		};
	}
	return {
		type: grenade.type,
		owner: grenade.owner,
		id,
		velocity: grenade.velocity.split(', ').map(parseFloat),
		position: grenade.position.split(', ').map(parseFloat),
		lifetime: parseFloat(grenade.lifetime)
	};
};

export const parseGrenades = (grenades?: { [key: string]: GrenadeRaw }): Grenade[] => {
	if (!grenades) return [];

	return Object.entries(grenades).map(([id, grenade]) => parseGrenade(grenade, id));
};

/**
 * The result of `round` from `map.round_wins`, attributed to one of the current teams; null when the
 * round has no entry. `currentRound` is the round being played (`map.round + 1`, or `map.round` once it
 * is over).
 */
export const getRoundWin = (
	currentRound: number,
	teams: { ct: Team; t: Team },
	roundWins: RoundWins,
	round: number,
	regulationMR: number,
	overtimeMR: number
) => {
	const roundOutcome = roundWins[round];
	if (!roundOutcome) return null;

	const winSide = roundOutcome.substr(0, roundOutcome.indexOf('_')).toUpperCase() as Side;

	const result: RoundResult = {
		team: teams.ct,
		round,
		side: winSide,
		outcome: roundOutcome
	};

	if (didTeamWinThatRound(teams.ct, round, winSide, currentRound, regulationMR, overtimeMR)) {
		return result;
	}

	result.team = teams.t;

	return result;
};
