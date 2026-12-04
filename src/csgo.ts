export type Side = 'CT' | 'T';
export type RoundOutcome = 'ct_win_elimination' | 't_win_elimination' | 'ct_win_time' | 'ct_win_defuse' | 't_win_bomb';

export type WeaponType =
	'Knife' | 'Pistol' | 'Grenade' | 'Rifle' | 'SniperRifle' | 'C4' | 'Submachine Gun' | 'Shotgun' | 'Machine Gun';

export interface WeaponRaw {
	name: string;
	paintkit: string;
	type?: WeaponType;
	ammo_clip?: number;
	ammo_clip_max?: number;
	ammo_reserve?: number;
	state: 'active' | 'holstered' | 'reloading';
}

export interface TeamRaw {
	score: number;
	consecutive_round_losses: number;
	timeouts_remaining: number;
	matches_won_this_series: number;
	name?: string;
	flag?: string;
}

export interface PlayerRaw {
	steamid?: string;
	name: string;
	clan?: string;
	observer_slot?: number;
	team: Side;
	match_stats: {
		kills: number;
		assists: number;
		deaths: number;
		mvps: number;
		score: number;
	};
	weapons: {
		[key: string]: WeaponRaw;
	};
	state: {
		health: number;
		health_c4_preview?: number;
		armor: number;
		helmet: boolean;
		defusekit?: boolean;
		flashed: number;
		smoked?: number;
		burning: number;
		money: number;
		round_kills: number;
		round_killhs: number;
		round_totaldmg: number;
		equip_value: number;
	};
	position: string;
	forward: string;
}

export interface PlayerObservedRaw {
	steamid: string;
	clan?: string;
	name: string;
	observer_slot?: number;
	team?: Side;
	activity: 'playing' | 'textinput' | 'menu';
	state: {
		health: number;
		health_c4_preview?: number;
		armor: number;
		helmet: boolean;
		flashed: number;
		smoked: number;
		burning: number;
		money: number;
		round_kills: number;
		round_killhs: number;
		round_totaldmg: number;
		equip_value: number;
	};
	spectarget: 'free' | string;
	position: string;
	forward: string;
}

export interface PlayersRaw {
	[key: string]: PlayerRaw;
}

export interface Provider {
	name: 'Counter-Strike: Global Offensive';
	appid: 730;
	version: number;
	steamid: string;
	timestamp: number;
}

export interface MapRaw {
	mode: string;
	name: string;
	phase: 'warmup' | 'live' | 'intermission' | 'gameover';
	round: number;
	team_ct: TeamRaw;
	team_t: TeamRaw;
	num_matches_to_win_series: number;
	current_spectators?: number;
	souvenirs_total?: number;
	/** Absent until a round has ended. */
	round_wins?: {
		[key: string]: RoundOutcome;
	};
}

export interface RoundRaw {
	phase: 'freezetime' | 'live' | 'over';
	bomb?: 'planted' | 'exploded' | 'defused';
	win_team?: Side;
}

export interface BombRaw {
	state: 'carried' | 'planted' | 'dropped' | 'defused' | 'defusing' | 'planting' | 'exploded';
	countdown?: string;
	player?: string;
	position: string;
}
export interface PhaseCountdownRaw {
	phase?: 'freezetime' | 'bomb' | 'warmup' | 'live' | 'over' | 'defuse' | 'paused' | 'timeout_ct' | 'timeout_t';
	phase_ends_in: string;
}

export interface GrenadeBaseRaw {
	owner: string;
	lifetime: string;
}

export interface DecoySmokeGrenadeRaw extends GrenadeBaseRaw {
	position: string;
	velocity: string;
	type: 'decoy' | 'smoke';
	effecttime: string;
}

export interface FragOrFireBombOrFlashbangGrenadeRaw extends GrenadeBaseRaw {
	position: string;
	type: 'frag' | 'firebomb' | 'flashbang';
	velocity: string;
}

export interface InfernoGrenadeRaw extends GrenadeBaseRaw {
	type: 'inferno';
	flames: { [key: string]: string };
}

export type GrenadeRaw = DecoySmokeGrenadeRaw | FragOrFireBombOrFlashbangGrenadeRaw | InfernoGrenadeRaw;

export interface GameStateRaw {
	provider: Provider;
	map?: MapRaw;
	round?: RoundRaw;
	player?: PlayerObservedRaw;
	allplayers?: PlayersRaw;
	bomb?: BombRaw;
	grenades?: {
		[key: string]: GrenadeRaw;
		/*{
            owner:number,
            position:string,
            velocity:string,
            lifetime:string,
            type:string,
            effecttime?:string
        }*/
	};
	previously?: any;
	phase_countdowns?: PhaseCountdownRaw;
	auth?: {
		token: string;
	};
}

/** @deprecated Use GameStateRaw instead. */
export type CSGORaw = GameStateRaw;

/** @deprecated Use PhaseCountdownRaw instead. */
export type PhaseRaw = PhaseCountdownRaw;

/** @deprecated Use FragOrFireBombOrFlashbangGrenadeRaw instead. */
export type FragOrFireBombOrFlashbandGrenadeRaw = FragOrFireBombOrFlashbangGrenadeRaw;
