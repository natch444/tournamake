"use strict";

/* ==========================================================
   Tournamake - logique de l'application

   Sommaire :
   1. Constantes
   2. État de l'application et sauvegarde
   3. Outils généraux
   4. Logique du tournoi (tableau, vainqueurs, scores, poules)
   5. Affichage : écrans, poules, tableau, fenêtres
   6. Actions (clics, formulaires)
   7. Export / import
   8. Thème, notifications, démarrage
   ========================================================== */
/* ---------- 1. Constantes ---------- */

const STORAGE_KEY = "tournamake-v1"; // clé conservée pour retrouver les tournois déjà enregistrés
const THEME_KEY = "tournamake-theme";

const MAX_PLAYERS = 32;
const MAX_TOURNAMENT_NAME_LENGTH = 60;
const MAX_PLAYER_NAME_LENGTH = 30;
const MAX_SCORE = 999;
const MAX_IMPORT_FILE_SIZE = 2000000; // octets
const BRACKET_SIZES = [2, 4, 8, 16, 32];

// Poules
const MIN_POOL_SIZE = 3;
const MIN_POOL_PLAYERS = 2 * MIN_POOL_SIZE; // il faut au moins deux poules
const POOL_SIZE_OPTIONS = [3, 4, 5];
const QUALIFIER_OPTIONS = [1, 2];

// Dimensions utilisées pour calculer l'agrandissement du tableau (doivent suivre style.css)
const CARD_WIDTH = 190;
const COLUMN_GAP = 48;

const TOAST_DURATION = 3500; // ms
const CONFETTI_COLORS = ["#f5b301", "#5b5bf0", "#ee5fa7", "#1f9d55", "#ff7a45"];

/* ---------- 2. État de l'application et sauvegarde ----------

   state = {
     phase:   "name" | "players" | "pools" | "bracket"   écran affiché
     name:    nom du tournoi
     players: liste des noms, dans l'ordre saisi
     slots:   places du 1er tour (nom ou null pour "exempt"), deux places consécutives = un match
     choices: choices[tour][match] = "a" | "b" | null   vainqueur désigné ("a" = joueur du haut)
     scores:  scores[tour][match]  = [pointsA, pointsB] | null
     pools:   poules (liste vide si le tournoi se joue en tableau direct), chacune :
              { players, choices, scores, lots }
              choices et scores suivent l'ordre de poolPairings(), lots = tirage au sort
              (un rang par joueur) qui départage les égalités parfaites
     qualifiersPerPool: nombre de qualifiés par poule (1 ou 2)
     live:    match ouvert dans la fenêtre de score : { pool, round, index, draft? } | null
              (pool = numéro de la poule, ou null pour un match du tableau)
   }
*/

let state = loadState();

// Variables d'interface (non sauvegardées)
let openDialog = null; // fenêtre ouverte : "start", "start-bracket", "start-pools", "redraw", "reset",
// "back-to-pools", "edit-players", "import", "import-menu", "import-error", "paste", "export-manual"
let poolSettings = { size: 4, qualifiers: 2 }; // réglages de la fenêtre "start-pools"
let pendingImport = null; // tournoi importé en attente de confirmation
let importMessage = ""; // message d'erreur d'import
let manualExport = { text: "", filename: "", reason: "" };
let focusSelector = null; // élément à refocaliser après un nouvel affichage
let toastTimer = null;

function createEmptyState() {
	return {
		phase: "name",
		name: "",
		players: [],
		slots: [],
		choices: [],
		scores: [],
		pools: [],
		qualifiersPerPool: 2,
		live: null,
	};
}

function loadState() {
	try {
		const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
		if (saved) return migrateState(saved);
	} catch (error) {
		// stockage indisponible ou données illisibles : on repart de zéro
	}
	return createEmptyState();
}

// Les premières versions utilisaient les champs ch, sc et live.{r,m,d}
function migrateState(saved) {
	const migrated = { ...createEmptyState(), ...saved };
	migrated.choices = saved.choices || saved.ch || [];
	migrated.scores = saved.scores || saved.sc || [];
	if (migrated.phase === "bracket" && migrated.scores.length === 0) {
		migrated.scores = migrated.choices.map((round) => round.map(() => null));
	}
	if (saved.live && saved.live.r !== undefined) {
		migrated.live = {
			round: saved.live.r,
			index: saved.live.m,
			draft: saved.live.d,
		};
	}
	delete migrated.ch;
	delete migrated.sc;
	delete migrated.N;
	return migrated;
}

function saveState() {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	} catch (error) {
		// stockage indisponible : l'application fonctionne mais ne mémorise rien
	}
}

function saveAndRender() {
	saveState();
	render();
}

/* ---------- 3. Outils généraux ---------- */

function byId(id) {
	return document.getElementById(id);
}

function escapeHtml(text) {
	const replacements = {
		"&": "&amp;",
		"<": "&lt;",
		">": "&gt;",
		'"': "&quot;",
	};
	return String(text).replace(
		/[&<>"]/g,
		(character) => replacements[character],
	);
}

// Mélange une liste sur place (algorithme de Fisher-Yates)
function shuffle(list) {
	for (let i = list.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[list[i], list[j]] = [list[j], list[i]];
	}
}

// Couleur stable pour un nom donné (même nom = même couleur)
function avatarColor(name) {
	let hue = 0;
	for (let i = 0; i < name.length; i++) {
		hue = (hue * 31 + name.charCodeAt(i)) % 360;
	}
	return `hsl(${hue} 65% 42%)`;
}

function avatarHtml(name) {
	const initial = escapeHtml(name.trim().charAt(0).toUpperCase());
	return `<span class="avatar" style="background:${avatarColor(name)}">${initial}</span>`;
}

function otherSide(side) {
	return side === "a" ? "b" : "a";
}

// "Coupe du Vendredi !" -> "coupe-du-vendredi"
function slugify(text) {
	const slug = String(text || "")
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
	return slug || "tournoi";
}

// "2026-10-18_14h32"
function timestamp() {
	const now = new Date();
	const two = (number) => String(number).padStart(2, "0");
	return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}h${two(now.getMinutes())}`;
}

/* ---------- 4. Logique du tournoi ---------- */

function roundCount() {
	return Math.log2(state.slots.length);
}

// Construit les places du premier tour à partir de la liste des joueurs.
// Les joueurs s'affrontent deux par deux dans l'ordre de la liste ; si leur nombre
// n'est pas une puissance de 2, les derniers de la liste sont exemptés du 1er tour.
function createBracket() {
	const playerCount = state.players.length;
	let size = 2;
	while (size < playerCount) size *= 2;

	const pairedPlayers = 2 * (playerCount - size / 2);
	const slots = new Array(size).fill(null);
	state.players.forEach((player, i) => {
		const slotIndex =
			i < pairedPlayers ? i : pairedPlayers + 2 * (i - pairedPlayers);
		slots[slotIndex] = player;
	});
	resetBracket(slots);
}

// Enregistre les places du premier tour et vide tous les résultats du tableau
function resetBracket(slots) {
	const size = slots.length;
	state.slots = slots;
	state.choices = [];
	state.scores = [];
	state.live = null;
	for (let round = 0; round < Math.log2(size); round++) {
		const matchCount = size / 2 ** (round + 1);
		state.choices.push(new Array(matchCount).fill(null));
		state.scores.push(new Array(matchCount).fill(null));
	}
}

// Calcule les matchs de chaque tour : rounds[tour][match] =
//   { playerA, playerB, winner: "a" | "b" | null, isFirstRound }
function computeMatches() {
	const rounds = [];
	for (let round = 0; round < roundCount(); round++) {
		rounds.push([]);
		for (let index = 0; index < state.choices[round].length; index++) {
			let playerA, playerB;
			let winner = null;
			let hasBye = false;

			if (round === 0) {
				playerA = state.slots[2 * index];
				playerB = state.slots[2 * index + 1];
				if (playerA && !playerB) {
					winner = "a";
					hasBye = true;
				}
				if (playerB && !playerA) {
					winner = "b";
					hasBye = true;
				}
			} else {
				playerA = getWinnerName(rounds[round - 1][2 * index]);
				playerB = getWinnerName(rounds[round - 1][2 * index + 1]);
			}

			if (!hasBye && playerA && playerB) winner = state.choices[round][index];
			rounds[round].push({
				playerA,
				playerB,
				winner,
				isFirstRound: round === 0,
			});
		}
	}
	return rounds;
}

function getWinnerName(match) {
	if (!match.winner) return null;
	return match.winner === "a" ? match.playerA : match.playerB;
}

function getChampion() {
	if (state.phase !== "bracket") return null;
	const rounds = computeMatches();
	return getWinnerName(rounds[rounds.length - 1][0]);
}

function hasResults() {
	return state.choices.some((round) => round.some(Boolean));
}

// Quand un résultat change, les tours suivants qui en dépendaient sont remis à zéro
function clearLaterRounds(round, index) {
	if (round + 1 >= state.choices.length) return;
	const nextIndex = Math.floor(index / 2);
	state.choices[round + 1][nextIndex] = null;
	state.scores[round + 1][nextIndex] = null;
	clearLaterRounds(round + 1, nextIndex);
}

// Un score où le vainqueur désigné a moins de points que son adversaire est incohérent : on l'efface
function dropScoreIfContradicting(pool, round, index) {
	const score = scoresOf(pool, round)[index];
	const winner = choicesOf(pool, round)[index];
	if (!score || !winner || score[0] === score[1]) return;
	const winnerPoints = score[winner === "a" ? 0 : 1];
	const loserPoints = score[winner === "a" ? 1 : 0];
	if (winnerPoints < loserPoints) scoresOf(pool, round)[index] = null;
}

// Résultats et scores qui contiennent un match : ceux d'une poule, ou ceux d'un tour du tableau
function choicesOf(pool, round) {
	return pool === null ? state.choices[round] : state.pools[pool].choices;
}

function scoresOf(pool, round) {
	return pool === null ? state.scores[round] : state.pools[pool].scores;
}

// Désigne un vainqueur ou un perdant ; un second clic sur le même bouton annule le choix
function setResult(pool, round, index, side, result) {
	const wantedWinner = result === "win" ? side : otherSide(side);
	const hadChampion = Boolean(getChampion());

	const choices = choicesOf(pool, round);
	const current = choices[index];
	choices[index] = current === wantedWinner ? null : wantedWinner;
	dropScoreIfContradicting(pool, round, index);
	if (pool === null) clearLaterRounds(round, index);

	saveAndRender();
	if (!hadChampion && getChampion()) launchConfetti();
}

// Agrandissement du tableau : plus grand quand il y a peu de joueurs, jamais sous la taille normale
function computeScale() {
	const rounds = roundCount();
	const size = state.slots.length;
	const maxScale = size <= 2 ? 1.5 : size <= 4 ? 1.4 : size <= 8 ? 1.2 : 1;
	const availableWidth = Math.max(
		300,
		document.documentElement.clientWidth - 40,
	);
	const naturalWidth =
		(rounds === 1
			? CARD_WIDTH
			: (2 * rounds - 1) * CARD_WIDTH + (2 * rounds - 2) * COLUMN_GAP) + 48;
	return Math.max(1, Math.min(maxScale, availableWidth / naturalWidth));
}

// Nom d'un tour d'après le nombre de matchs qu'il contient
function roundTitle(matchCount) {
	const titles = {
		2: "Demi-finales",
		4: "Quarts de finale",
		8: "Huitièmes",
		16: "Seizièmes",
	};
	return titles[matchCount] || "Finale";
}

// Nom d'un match, au singulier
function matchTitle(matchCount) {
	const titles = {
		1: "Finale",
		2: "Demi-finale",
		4: "Quart de finale",
		8: "Huitième de finale",
	};
	return titles[matchCount] || "Seizième de finale";
}

/* --- Poules --- */

// Tailles des poules : proches de la taille visée, jamais moins de MIN_POOL_SIZE joueurs,
// et un joueur d'écart au maximum entre deux poules
function poolSizes(playerCount, targetSize) {
	const poolCount = Math.max(
		2,
		Math.min(
			Math.round(playerCount / targetSize),
			Math.floor(playerCount / MIN_POOL_SIZE),
		),
	);
	return splitEvenly(playerCount, poolCount);
}

function splitEvenly(playerCount, poolCount) {
	const base = Math.floor(playerCount / poolCount);
	const extra = playerCount % poolCount;
	return Array.from({ length: poolCount }, (_, i) => base + (i < extra ? 1 : 0));
}

// Matchs d'une poule (chacun rencontre tous les autres), sous forme de paires de numéros de joueurs.
// Méthode du tourniquet : les matchs d'un même joueur sont espacés.
function poolPairings(playerCount) {
	const wheel = Array.from({ length: playerCount }, (_, i) => i);
	if (playerCount % 2 === 1) wheel.push(null); // null = au repos
	const pairings = [];
	for (let day = 0; day < wheel.length - 1; day++) {
		for (let i = 0; i < wheel.length / 2; i++) {
			const a = wheel[i];
			const b = wheel[wheel.length - 1 - i];
			if (a !== null && b !== null) pairings.push([a, b]);
		}
		wheel.splice(1, 0, wheel.pop());
	}
	return pairings;
}

function poolName(poolIndex) {
	return `Poule ${String.fromCharCode(65 + poolIndex)}`;
}

// Répartit les joueurs dans les poules en suivant l'ordre de la liste
function createPools(sizes) {
	let start = 0;
	state.pools = sizes.map((size) => {
		const players = state.players.slice(start, start + size);
		start += size;
		const matchCount = poolPairings(size).length;
		const lots = players.map((_, i) => i);
		shuffle(lots);
		return {
			players,
			choices: new Array(matchCount).fill(null),
			scores: new Array(matchCount).fill(null),
			lots,
		};
	});
	state.slots = [];
	state.choices = [];
	state.scores = [];
	state.live = null;
}

function computePoolMatches(pool) {
	return poolPairings(pool.players.length).map(([a, b], index) => ({
		playerA: pool.players[a],
		playerB: pool.players[b],
		winner: pool.choices[index],
		isFirstRound: false,
	}));
}

function isPoolComplete(pool) {
	return pool.choices.every(Boolean);
}

function hasPoolResults() {
	return state.pools.some((pool) => pool.choices.some(Boolean));
}

// Classement d'une poule : victoires, puis confrontations directes entre joueurs à égalité,
// puis différence de points, puis tirage au sort.
// La différence de points ne compte que si tous les matchs terminés ont un score.
function rankPool(pool) {
	const rows = pool.players.map((name, player) => ({
		name,
		player,
		played: 0,
		wins: 0,
		diff: 0,
	}));
	const results = []; // { winner, loser } en numéros de joueurs
	let hasAllScores = true;

	poolPairings(pool.players.length).forEach(([a, b], index) => {
		const choice = pool.choices[index];
		if (!choice) return;
		const score = pool.scores[index];
		if (score) {
			rows[a].diff += score[0] - score[1];
			rows[b].diff += score[1] - score[0];
		} else {
			hasAllScores = false;
		}
		rows[a].played++;
		rows[b].played++;
		const winner = choice === "a" ? a : b;
		rows[winner].wins++;
		results.push({ winner, loser: choice === "a" ? b : a });
	});

	let usedLots = false;

	// Trie un groupe selon une valeur, puis départage chaque sous-groupe resté à égalité
	const sortBy = (group, valueOf, breakTie) => {
		const values = new Map(group.map((row) => [row, valueOf(row)]));
		const distinct = [...new Set(values.values())].sort((x, y) => y - x);
		return distinct.flatMap((value) => {
			const tied = group.filter((row) => values.get(row) === value);
			return tied.length > 1 ? breakTie(tied, distinct.length > 1) : tied;
		});
	};
	const byLots = (group) => {
		usedLots = true;
		return sortBy(group, (row) => -pool.lots[row.player]);
	};
	const byDiff = (group) =>
		hasAllScores ? sortBy(group, (row) => row.diff, byLots) : byLots(group);
	const byHeadToHead = (group) => {
		const members = new Set(group.map((row) => row.player));
		const winsInGroup = (row) =>
			results.filter(
				(result) => result.winner === row.player && members.has(result.loser),
			).length;
		return sortBy(group, winsInGroup, (tied, wasSplit) =>
			wasSplit ? byHeadToHead(tied) : byDiff(tied),
		);
	};

	return {
		rows: sortBy(rows, (row) => row.wins, byHeadToHead),
		hasAllScores,
		usedLots,
	};
}

// Ordre des têtes de série dans le tableau : la 1 et la 2 ne se croisent qu'en finale.
// seedOrder(8) = [1, 8, 4, 5, 2, 7, 3, 6]
function seedOrder(size) {
	let order = [1];
	while (order.length < size) {
		const total = order.length * 2 + 1;
		order = order.flatMap((seed) => [seed, total - seed]);
	}
	return order;
}

// Construit le tableau final à partir du classement des poules.
// Les premiers de poule sont les têtes de série, donc les exemptés s'il en faut ; chaque deuxième
// est placé dans la moitié opposée à celle du premier de sa poule (ils ne se recroisent qu'en finale).
function createBracketFromPools() {
	const rankings = state.pools.map(rankPool);
	const diffCounts = rankings.every((ranking) => ranking.hasAllScores);

	// Joueurs arrivés à une même place, du meilleur au moins bon. Les poules n'ont pas
	// toutes la même taille : on compare des moyennes par match.
	const finishers = (place) =>
		rankings
			.map((ranking, pool) => ({ ...ranking.rows[place], pool }))
			.sort(
				(x, y) =>
					y.wins / y.played - x.wins / x.played ||
					(diffCounts ? y.diff / y.played - x.diff / x.played : 0),
			);

	const poolCount = state.pools.length;
	const playerCount = poolCount * state.qualifiersPerPool;
	let size = 2;
	while (size < playerCount) size *= 2;

	const order = seedOrder(size);
	const isTopHalf = (seed) => order.indexOf(seed) < size / 2;
	const playerBySeed = {};
	const firstSeedOfPool = {};
	finishers(0).forEach((row, i) => {
		playerBySeed[i + 1] = row.name;
		firstSeedOfPool[row.pool] = i + 1;
	});

	if (state.qualifiersPerPool === 2) {
		const freeSeeds = Array.from(
			{ length: poolCount },
			(_, i) => poolCount + 1 + i,
		);
		finishers(1).forEach((row) => {
			const firstIsTop = isTopHalf(firstSeedOfPool[row.pool]);
			const position = freeSeeds.findIndex(
				(seed) => isTopHalf(seed) !== firstIsTop,
			);
			playerBySeed[freeSeeds.splice(position, 1)[0]] = row.name;
		});
	}
	resetBracket(order.map((seed) => playerBySeed[seed] || null));
}

/* ---------- 5. Affichage ---------- */

function render() {
	const app = byId("app");

	// On retient la position de défilement pour la retrouver après le nouvel affichage
	const previousScrollY = window.scrollY;
	const previousBracketScroll = document.querySelector(".bracket-scroll");
	const previousScrollLeft = previousBracketScroll
		? previousBracketScroll.scrollLeft
		: 0;

	let html;
	if (state.phase === "name") {
		html = renderNameScreen();
	} else if (state.phase === "players") {
		html = renderPlayersScreen();
	} else if (state.phase === "pools") {
		html = renderPoolsScreen() + renderLiveDialog();
	} else {
		const rounds = computeMatches();
		html = renderBracketScreen(rounds) + renderLiveDialog(rounds);
	}
	app.innerHTML = html + renderDialog();

	// Tableau : on garde le défilement, ou on le centre à la première ouverture
	const bracketScroll = document.querySelector(".bracket-scroll");
	if (bracketScroll) {
		bracketScroll.scrollLeft = previousBracketScroll
			? previousScrollLeft
			: Math.max(
					0,
					(bracketScroll.scrollWidth - bracketScroll.clientWidth) / 2,
				);
	}
	if (focusSelector) {
		const element = app.querySelector(focusSelector);
		if (element) element.focus({ preventScroll: true });
	}
	window.scrollTo(0, previousScrollY);

	bindDialog();
	bindActionButtons();
	bindNameScreen();
	bindPlayersScreen();
	bindPoolsScreen();
	bindBracketScreen();
	bindMatches();
}

/* --- Écran 1 : nom du tournoi --- */

function renderNameScreen() {
	return `
    <div class="screen screen--center">
      <h1 class="brand">Tournamake</h1>
      <div class="panel">
        <h2>Pour commencer, donne un nom à ton tournoi</h2>
        <input type="text" id="tournament-name-input" maxlength="${MAX_TOURNAMENT_NAME_LENGTH}" placeholder="Ex. : Coupe du vendredi" value="${escapeHtml(state.name)}">
        <button class="btn btn--full" id="continue-btn">Continuer</button>
      </div>
      <button class="btn btn--ghost btn--spaced" data-action="import-menu">Importer un tournoi</button>
    </div>`;
}

/* --- Écran 2 : liste des joueurs --- */

function renderPlayersScreen() {
	const playerCount = state.players.length;
	const isFull = playerCount >= MAX_PLAYERS;

	const playerItems = state.players
		.map(
			(player, index) => `
    <li>
      <span class="player-label">${avatarHtml(player)}${escapeHtml(player)}</span>
      <button data-remove="${index}" aria-label="Retirer ${escapeHtml(player)}">✕</button>
    </li>`,
		)
		.join("");

	const playerList = playerItems
		? `<ul class="player-list">${playerItems}</ul>`
		: `<div class="empty">Ajoute au moins 2 joueurs pour lancer le tournoi.</div>`;

	const limitNote = isFull
		? `<p class="limit-note" role="status">Limite atteinte : ${MAX_PLAYERS} joueurs maximum. Retire un joueur pour en ajouter un autre.</p>`
		: "";

	return `
    <div class="screen">
      <div class="topbar">
        <h1>${escapeHtml(state.name)}</h1>
        <div class="row">
          <button class="btn btn--ghost" data-action="export">Exporter</button>
          <button class="btn btn--ghost" data-action="import">Importer</button>
          <button class="btn btn--ghost" id="back-to-name-btn">Changer le nom</button>
        </div>
      </div>
      <div class="players-layout">
        <div>
          <div class="list-header"><h3>Joueurs inscrits (${playerCount} / ${MAX_PLAYERS})</h3></div>
          ${playerList}
        </div>
        <div>
          <br>
          <p class="hint">Le tournoi va bientôt commencer ! (${MAX_PLAYERS} joueurs max).<br>
          Au lancement, tu choisiras entre un tableau direct et des poules avant le tableau final, dans l’ordre de cette liste ou par tirage au sort.</p>
          <div class="panel panel--flat">
            <h2>Nom du prochain joueur</h2>
            <div class="row">
              <input type="text" id="player-name-input" maxlength="${MAX_PLAYER_NAME_LENGTH}" placeholder="Nom du joueur"${isFull ? " disabled" : ""}>
              <button class="btn" id="add-player-btn"${isFull ? " disabled" : ""}>Ajouter</button>
            </div>
            ${limitNote}
          </div>
          <button class="btn btn--full" id="start-btn"${playerCount < 2 ? " disabled" : ""}>Lancer le tournoi</button>
        </div>
      </div>
    </div>`;
}

/* --- Écran 3 (facultatif) : poules --- */

function renderPoolsScreen() {
	const choices = state.pools.flatMap((pool) => pool.choices);
	const playedCount = choices.filter(Boolean).length;
	const isComplete = playedCount === choices.length;
	const progress = isComplete
		? "Poules terminées"
		: `${playedCount} / ${choices.length} matchs joués`;
	const qualifiedLabel =
		state.qualifiersPerPool === 1
			? "Le premier de chaque poule est qualifié"
			: "Les deux premiers de chaque poule sont qualifiés";

	return `
    <div class="screen">
      <div class="topbar">
        <h1>${escapeHtml(state.name)}</h1>
        <span class="progress-pill">${progress}</span>
        <div class="row">
          <button class="btn btn--ghost" data-action="export">Exporter</button>
          <button class="btn btn--ghost" data-action="import">Importer</button>
          <button class="btn btn--ghost" id="redraw-btn">Nouveau tirage</button>
          <button class="btn btn--ghost" id="back-to-players-btn">Modifier les joueurs</button>
          <button class="btn btn--ghost" id="new-tournament-btn">Nouveau tournoi</button>
        </div>
      </div>
      <div class="pools">${state.pools.map(renderPool).join("")}</div>
      <div class="pools-footer">
        <p class="hint">${qualifiedLabel}. En cas d’égalité : confrontation directe, puis différence de points si tous les scores sont saisis, puis tirage au sort.</p>
        <button class="btn btn--full" id="to-bracket-btn"${isComplete ? "" : " disabled"}>Passer au tableau final</button>
      </div>
    </div>`;
}

function renderPool(pool, poolIndex) {
	const ranking = rankPool(pool);
	const isComplete = isPoolComplete(pool);

	const rows = ranking.rows
		.map((row, place) => {
			const isQualified = isComplete && place < state.qualifiersPerPool;
			const diff = ranking.hasAllScores
				? `${row.diff > 0 ? "+" : ""}${row.diff}`
				: "–";
			return `
          <tr${isQualified ? ' class="is-qualified"' : ""}>
            <td>${place + 1}</td>
            <th scope="row"><span class="player-label">${avatarHtml(row.name)}<span class="player-name">${escapeHtml(row.name)}</span></span></th>
            <td>${row.wins}</td>
            <td>${row.played - row.wins}</td>
            <td>${diff}</td>
          </tr>`;
		})
		.join("");

	const matches = computePoolMatches(pool)
		.map(
			(match, index) => `
        <div class="match">
          ${renderPlayerRow(match, "a", 0, index, poolIndex)}
          ${renderPlayerRow(match, "b", 0, index, poolIndex)}
          ${renderLiveButton(match, 0, index, poolIndex)}
        </div>`,
		)
		.join("");

	const lotsNote =
		isComplete && ranking.usedLots
			? `<p class="hint hint--top">Égalité parfaite départagée par tirage au sort.</p>`
			: "";

	return `
    <section class="panel panel--flat pool" aria-label="${poolName(poolIndex)}">
      <h2>${poolName(poolIndex)}</h2>
      <table class="standings">
        <thead><tr>
          <th scope="col">#</th><th scope="col">Joueur</th>
          <th scope="col"><abbr title="Victoires">V</abbr></th>
          <th scope="col"><abbr title="Défaites">D</abbr></th>
          <th scope="col"><abbr title="Différence de points">Diff.</abbr></th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
      ${lotsNote}
      <div class="pool-matches">${matches}</div>
    </section>`;
}

/* --- Écran 4 : tableau --- */

function renderBracketScreen(rounds) {
	const lastRound = rounds.length - 1;
	const finalMatch = rounds[lastRound][0];
	const champion = getWinnerName(finalMatch);
	const hasSides = rounds.length > 1; // avec 2 joueurs il n'y a que la finale

	const scale = computeScale();
	const bracketHeight =
		(Math.max(260, (state.slots.length / 4) * 124) + 100) * scale;

	const playedCount = state.choices.reduce(
		(total, round) => total + round.filter(Boolean).length,
		0,
	);
	const totalMatches = state.slots.filter(Boolean).length - 1;
	const hasPools = state.pools.length > 0;
	const progress = champion
		? "Tournoi terminé"
		: `${playedCount} / ${totalMatches} matchs joués`;

	const championBox = champion
		? `<div class="champion champion--crowned">🏆 ${escapeHtml(champion)}<small>Vainqueur du tournoi</small></div>`
		: `<div class="champion">Vainqueur à venir</div>`;
	const finalLinks = hasSides ? " match--final-left match--final-right" : "";

	return `
    <div class="screen">
      <div class="topbar">
        <h1>${escapeHtml(state.name)}</h1>
        <span class="progress-pill">${progress}</span>
        <div class="row">
          <button class="btn btn--ghost" data-action="export">Exporter</button>
          <button class="btn btn--ghost" data-action="import">Importer</button>
          ${
						hasPools
							? `<button class="btn btn--ghost" id="back-to-pools-btn">Retour aux poules</button>`
							: `<button class="btn btn--ghost" id="redraw-btn">Nouveau tirage</button>`
					}
          <button class="btn btn--ghost" id="back-to-players-btn">Modifier les joueurs</button>
          <button class="btn btn--ghost" id="new-tournament-btn">Nouveau tournoi</button>
        </div>
      </div>
      <div class="bracket-scroll">
        <div class="bracket" style="--scale:${scale.toFixed(3)};height:${bracketHeight}px">
          ${hasSides ? renderSide(rounds, "left") : ""}
          <div class="final-column${hasSides ? "" : " final-column--alone"}">
            <div class="match match--final${finalLinks}">
              ${championBox}
              ${renderPlayerRow(finalMatch, "a", lastRound, 0)}
              ${renderPlayerRow(finalMatch, "b", lastRound, 0)}
              ${renderLiveButton(finalMatch, lastRound, 0)}
            </div>
          </div>
          ${hasSides ? renderSide(rounds, "right") : ""}
        </div>
      </div>
    </div>`;
}

// Moitié gauche ou droite du tableau (tous les tours sauf la finale)
function renderSide(rounds, side) {
	let columns = "";
	for (let round = 0; round < rounds.length - 1; round++) {
		const matchCount = rounds[round].length;
		const matchesPerSide = matchCount / 2;
		const firstIndex = side === "left" ? 0 : matchesPerSide;

		let slots = "";
		for (let i = 0; i < matchesPerSide; i++) {
			// Les matchs vont par paires : le premier et le second sont reliés par un trait vertical
			const pairClass =
				matchesPerSide > 1
					? i % 2 === 0
						? " slot--top"
						: " slot--bottom"
					: "";
			const linkClass = "match--out" + (round > 0 ? " match--in" : "");
			slots += `<div class="slot${pairClass}">${renderMatch(rounds, round, firstIndex + i, linkClass)}</div>`;
		}
		columns += `<div class="column"><div class="round-label">${roundTitle(matchCount)}</div>${slots}</div>`;
	}
	return `<div class="side side--${side}">${columns}</div>`;
}

function renderMatch(rounds, round, index, linkClass) {
	const match = rounds[round][index];
	return `
    <div class="match ${linkClass}">
      ${renderPlayerRow(match, "a", round, index)}
      ${renderPlayerRow(match, "b", round, index)}
      ${renderLiveButton(match, round, index)}
    </div>`;
}

// Repère les boutons d'un match de poule (rien pour un match du tableau)
function poolAttribute(pool) {
	return pool === null ? "" : `data-pool="${pool}"`;
}

function renderPlayerRow(match, side, round, index, pool = null) {
	const name = side === "a" ? match.playerA : match.playerB;
	const opponent = side === "a" ? match.playerB : match.playerA;

	if (!name) {
		const modifier = match.isFirstRound ? "bye" : "waiting";
		const label = match.isFirstRound ? "Exempt" : "En attente";
		return `<div class="player player--${modifier}"><span class="player-name">${label}</span></div>`;
	}

	let statusClass = "";
	if (match.winner)
		statusClass = match.winner === side ? " player--win" : " player--lose";

	const score = scoresOf(pool, round)[index];
	const scoreHtml = score
		? `<span class="score">${score[side === "a" ? 0 : 1]}</span>`
		: "";

	// Les boutons ✓ / ✕ n'apparaissent que si l'adversaire est connu
	let buttons = "";
	if (opponent) {
		const position = `${poolAttribute(pool)} data-round="${round}" data-index="${index}" data-side="${side}"`;
		const isWinner = match.winner === side;
		const isLoser = Boolean(match.winner) && match.winner !== side;
		buttons = `
      <button class="result-btn result-btn--win${isWinner ? " is-active" : ""}" ${position} data-result="win" title="Vainqueur" aria-label="Désigner ${escapeHtml(name)} vainqueur">✓</button>
      <button class="result-btn result-btn--lose${isLoser ? " is-active" : ""}" ${position} data-result="lose" title="Perdant" aria-label="Désigner ${escapeHtml(name)} perdant">✕</button>`;
	}

	return `<div class="player${statusClass}">${avatarHtml(name)}<span class="player-name">${escapeHtml(name)}</span>${scoreHtml}${buttons}</div>`;
}

// Bouton sous un match : lancer le direct, reprendre le direct, ajouter ou modifier un score
function renderLiveButton(match, round, index, pool = null) {
	if (!match.playerA || !match.playerB) return "";

	const score = scoresOf(pool, round)[index];
	const isDecided = Boolean(match.winner);

	let label;
	if (isDecided) {
		label = score ? "✎ Modifier le score" : "+ Ajouter un score";
	} else if (score) {
		label = `<i class="live-dot"></i>En direct ${score[0]} – ${score[1]}`;
	} else {
		label = "▶ Lancer en direct";
	}

	const runningClass = score && !isDecided ? " live-btn--running" : "";
	return `<button class="live-btn${runningClass}" data-live-button data-decided="${isDecided ? 1 : 0}" ${poolAttribute(pool)} data-round="${round}" data-index="${index}">${label}</button>`;
}

/* --- Fenêtre de score (match en direct ou modification d'un score) --- */

function renderLiveDialog(rounds) {
	if (!state.live) return "";

	const { round, index } = state.live;
	const pool = state.live.pool ?? null;
	const match =
		pool === null
			? rounds[round] && rounds[round][index]
			: computePoolMatches(state.pools[pool])[index];
	if (!match || !match.playerA || !match.playerB) {
		state.live = null;
		return "";
	}

	const savedScore = scoresOf(pool, round)[index];

	// Match déjà terminé : on modifie un brouillon, enregistré seulement avec "Enregistrer"
	const isEditing = Boolean(match.winner);
	if (isEditing && !state.live.draft) {
		state.live.draft = [...(savedScore || [0, 0])];
	}
	const score = isEditing ? state.live.draft : savedScore || [0, 0];

	const isTie = score[0] === score[1];
	const winnerLeads =
		match.winner === "a" ? score[0] > score[1] : score[1] > score[0];
	const canSave = isEditing && (isTie || winnerLeads);

	const title = `${isEditing ? "Score du match" : `<i class="live-dot"></i>Match en direct`} – ${pool === null ? matchTitle(rounds[round].length) : poolName(pool)}`;

	let actions;
	if (isEditing) {
		actions = `<button class="btn" id="live-save-btn"${canSave ? "" : " disabled"}>Enregistrer</button>`;
		if (savedScore) {
			actions += `<button class="btn btn--ghost" id="live-clear-btn">Supprimer le score</button>`;
		}
	} else {
		actions = `<button class="btn" id="live-end-btn"${isTie ? " disabled" : ""}>Terminer le match</button>`;
	}

	let note;
	if (isEditing) {
		const winnerName = match.winner === "a" ? match.playerA : match.playerB;
		note = canSave
			? "Le vainqueur désigné ne change pas."
			: `Le score doit être cohérent avec le vainqueur désigné (${escapeHtml(winnerName)}) : il ne peut pas avoir moins de points que son adversaire.`;
	} else {
		note = isTie
			? "Égalité : il faut un vainqueur pour terminer le match."
			: pool === null
				? "Le joueur avec le plus de points passe au tour suivant."
				: "Le joueur avec le plus de points remporte le match.";
	}

	return `
    <div class="overlay" id="live-overlay" role="dialog" aria-modal="true" aria-label="Match en direct">
      <div class="panel dialog-panel">
        <h2>${title}</h2>
        <div class="live-grid">
          ${renderLivePlayer("a", match.playerA, score[0])}
          <span class="vs">vs</span>
          ${renderLivePlayer("b", match.playerB, score[1])}
        </div>
        <div class="dialog-actions">
          ${actions}
          <button class="btn btn--ghost" id="live-close-btn">Fermer</button>
        </div>
        <p class="hint hint--top">${note}</p>
      </div>
    </div>`;
}

function renderLivePlayer(side, name, points) {
	const safeName = escapeHtml(name);
	return `
    <div class="live-player">
      ${avatarHtml(name)}
      <b>${safeName}</b>
      <div class="live-score" aria-live="polite">${points}</div>
      <div class="counter">
        <button data-score-side="${side}" data-delta="-1" aria-label="Retirer un point à ${safeName}">−</button>
        <button class="counter-plus" data-score-side="${side}" data-delta="1" aria-label="Ajouter un point à ${safeName}">+</button>
      </div>
    </div>`;
}

/* --- Fenêtres de confirmation et d'information --- */

function getDialogContent() {
	switch (openDialog) {
		case "start": {
			const canUsePools = state.players.length >= MIN_POOL_PLAYERS;
			return {
				title: "Comment se joue le tournoi ?",
				message: `Tableau direct : élimination dès le premier match. Poules puis tableau final : chacun affronte tous les joueurs de sa poule, et les meilleurs passent au tableau.${
					canUsePools
						? ""
						: ` Il faut au moins ${MIN_POOL_PLAYERS} joueurs pour faire des poules.`
				}`,
				buttons: `<button class="btn" data-dialog-action="format-bracket">Tableau direct</button>
                  <button class="btn" data-dialog-action="format-pools"${canUsePools ? "" : " disabled"}>Poules puis tableau final</button>`,
			};
		}
		case "start-pools":
			return {
				title: "Comment former les poules ?",
				message:
					"Suivre l’ordre de la liste : les premiers forment la poule A, les suivants la poule B, etc. Sinon, les poules sont tirées au sort.",
				field: renderPoolSettings(),
				buttons: `<button class="btn" data-dialog-action="order">Suivre l’ordre de la liste</button>
                  <button class="btn" data-dialog-action="shuffle">Tirer au sort</button>`,
			};
		case "back-to-pools":
			return {
				title: "Revenir aux poules ?",
				message:
					"Les résultats du tableau final seront effacés. Ceux des poules sont conservés.",
				buttons: `<button class="btn" data-dialog-action="confirm">Revenir aux poules</button>`,
			};
		case "edit-players":
			return {
				title: "Modifier les joueurs ?",
				message:
					"Les poules seront à refaire : tous les résultats déjà saisis seront effacés.",
				buttons: `<button class="btn" data-dialog-action="confirm">Effacer et modifier</button>`,
			};
		case "start-bracket":
			return {
				title: "Comment former le tableau ?",
				message:
					"Suivre l’ordre de la liste : les joueurs s’affrontent deux par deux (1 contre 2, 3 contre 4, etc.). Si le nombre est impair ou n’est pas une puissance de 2, les derniers de la liste sont exemptés du premier tour. Sinon, les places sont tirées au sort.",
				buttons: `<button class="btn" data-dialog-action="order">Suivre l’ordre de la liste</button>
                  <button class="btn" data-dialog-action="shuffle">Tirer au sort</button>`,
			};
		case "import-menu":
			return {
				title: "Importer un tournoi",
				message: "Choisis d’où vient l’export.",
				buttons: `<button class="btn" data-dialog-action="file">Depuis un fichier</button>
                  <button class="btn" data-dialog-action="text">Depuis du texte</button>`,
			};
		case "paste":
			return {
				title: "Importer depuis du texte",
				message: "Colle ici le contenu d’un fichier exporté depuis Tournamake.",
				field: `<textarea id="paste-textarea" class="textarea" aria-label="Contenu à importer"></textarea>`,
				buttons: `<button class="btn" data-dialog-action="import-text">Importer</button>`,
			};
		case "export-manual":
			return {
				title: "Export manuel",
				message: `Le téléchargement direct n’a pas abouti (${escapeHtml(manualExport.reason)}). Copie le contenu ci-dessous et enregistre-le dans un fichier nommé <b>${escapeHtml(manualExport.filename)}</b>. La personne qui le reçoit pourra le coller via « Importer », puis « Depuis du texte ».`,
				field: `<textarea id="export-textarea" class="textarea" readonly>${escapeHtml(manualExport.text)}</textarea>`,
				buttons: `<button class="btn" data-dialog-action="copy">Copier le contenu</button>`,
			};
		case "import":
			return {
				title: "Remplacer le tournoi en cours ?",
				message: `Le tournoi « ${escapeHtml(pendingImport.name)} » va remplacer celui qui est ouvert. Exporte d’abord l’actuel si tu veux le garder.`,
				buttons: `<button class="btn" data-dialog-action="confirm">Importer et remplacer</button>`,
			};
		case "import-error":
			return {
				title: "Import impossible",
				message: escapeHtml(importMessage),
				buttons: "",
			};
		case "redraw":
			return {
				title: "Refaire un tirage ?",
				message:
					"Les places seront tirées au sort et les résultats déjà saisis seront effacés.",
				buttons: `<button class="btn" data-dialog-action="confirm">Refaire le tirage</button>`,
			};
		default: // "reset"
			return {
				title: "Nouveau tournoi ?",
				message: "Le tournoi en cours et tous ses résultats seront effacés.",
				buttons: `<button class="btn" data-dialog-action="confirm">Effacer et recommencer</button>`,
			};
	}
}

// Réglages de la fenêtre "start-pools" : taille des poules, qualifiés, et aperçu du résultat
function renderPoolSettings() {
	const options = (setting, label, values) => `
        <div class="setting" role="group" aria-label="${label}">
          <span>${label}</span>
          <div class="setting-options">${values
						.map(
							(value) =>
								`<button class="setting-btn" data-setting="${setting}" data-value="${value}" aria-pressed="${poolSettings[setting] === value}">${value}</button>`,
						)
						.join("")}</div>
        </div>`;

	const playerCount = state.players.length;
	const sizes = poolSizes(playerCount, poolSettings.size);
	const matchCount = sizes.reduce(
		(total, size) => total + (size * (size - 1)) / 2,
		0,
	);
	return `
        ${options("size", "Joueurs par poule (environ)", POOL_SIZE_OPTIONS)}
        ${options("qualifiers", "Qualifiés par poule", QUALIFIER_OPTIONS)}
        <p class="setting-preview" role="status">${playerCount} joueurs : ${sizes.length} poules (${sizes.join(", ")}), ${matchCount} matchs de poule, ${sizes.length * poolSettings.qualifiers} qualifiés.</p>`;
}

function renderDialog() {
	if (!openDialog) return "";
	const content = getDialogContent();
	const closeLabel =
		openDialog === "import-error" || openDialog === "export-manual"
			? "Fermer"
			: "Annuler";
	return `
    <div class="overlay" id="dialog-overlay" role="dialog" aria-modal="true" aria-label="${content.title}">
      <div class="panel dialog-panel">
        <h2>${content.title}</h2>
        <p class="hint">${content.message}</p>
        ${content.field || ""}
        <div class="dialog-actions dialog-actions--column">
          ${content.buttons}
          <button class="btn btn--ghost" data-dialog-action="cancel">${closeLabel}</button>
        </div>
      </div>
    </div>`;
}

/* ---------- 6. Actions ---------- */

/* --- Fenêtres de confirmation --- */

function bindDialog() {
	document.querySelectorAll("[data-dialog-action]").forEach((button) => {
		button.onclick = () => handleDialogAction(button.dataset.dialogAction);
	});

	document.querySelectorAll("[data-setting]").forEach((button) => {
		button.onclick = () => {
			const { setting, value } = button.dataset;
			poolSettings[setting] = Number(value);
			render();
			document
				.querySelector(`[data-setting="${setting}"][data-value="${value}"]`)
				.focus({ preventScroll: true });
		};
	});

	const overlay = byId("dialog-overlay");
	if (!overlay) return;
	overlay.onclick = (event) => {
		if (event.target === overlay) closeDialog();
	};
	const firstButton = overlay.querySelector(".btn");
	if (firstButton) firstButton.focus({ preventScroll: true });
}

function closeDialog() {
	openDialog = null;
	render();
}

function handleDialogAction(action) {
	// Actions qui gardent ou changent de fenêtre
	if (action === "file") {
		openDialog = null;
		render();
		byId("file-input").click();
		return;
	}
	if (action === "text") {
		openDialog = "paste";
		render();
		return;
	}
	if (action === "format-bracket" || action === "format-pools") {
		openDialog = action === "format-pools" ? "start-pools" : "start-bracket";
		render();
		return;
	}
	if (action === "copy") {
		copyManualExport();
		return;
	}
	if (action === "import-text") {
		importFromText(byId("paste-textarea").value);
		return;
	}

	// Actions qui ferment la fenêtre
	const dialog = openDialog;
	openDialog = null;
	if (action === "cancel") {
		render();
		return;
	}

	if (dialog === "start-bracket") {
		if (action === "shuffle") shuffle(state.players);
		state.pools = [];
		createBracket();
		state.phase = "bracket";
	} else if (dialog === "start-pools") {
		if (action === "shuffle") shuffle(state.players);
		state.qualifiersPerPool = poolSettings.qualifiers;
		createPools(poolSizes(state.players.length, poolSettings.size));
		state.phase = "pools";
		window.scrollTo(0, 0);
	} else if (dialog === "redraw") {
		redraw();
	} else if (dialog === "back-to-pools") {
		returnToPools();
	} else if (dialog === "edit-players") {
		returnToPlayers();
	} else if (dialog === "reset") {
		state = createEmptyState();
	} else if (dialog === "import" && pendingImport) {
		state = pendingImport;
		pendingImport = null;
		toast("Tournoi importé");
	}
	saveAndRender();
}

/* --- Boutons d'export / import présents sur plusieurs écrans --- */

function bindActionButtons() {
	document.querySelectorAll("[data-action]").forEach((button) => {
		button.onclick = () => {
			const action = button.dataset.action;
			if (action === "export") {
				exportTournament();
			} else if (action === "import-menu") {
				openDialog = "import-menu";
				render();
			} else {
				byId("file-input").click(); // action "import" : directement la sélection de fichier
			}
		};
	});
}

/* --- Écran 1 : nom du tournoi --- */

function bindNameScreen() {
	const input = byId("tournament-name-input");
	if (!input) return;

	input.focus();
	input.onkeydown = (event) => {
		if (event.key === "Enter") byId("continue-btn").click();
	};
	byId("continue-btn").onclick = () => {
		const name = input.value.trim();
		if (!name) {
			input.focus();
			return;
		}
		state.name = name;
		state.phase = "players";
		saveAndRender();
	};
}

/* --- Écran 2 : liste des joueurs --- */

function bindPlayersScreen() {
	const input = byId("player-name-input");
	if (!input) return;

	const addPlayer = () => {
		const name = input.value.trim();
		if (!name || state.players.length >= MAX_PLAYERS) return;
		state.players.push(name);
		saveAndRender();
	};
	byId("add-player-btn").onclick = addPlayer;
	input.onkeydown = (event) => {
		if (event.key === "Enter") addPlayer();
	};
	input.focus();

	byId("back-to-name-btn").onclick = () => {
		state.phase = "name";
		saveAndRender();
	};
	byId("start-btn").onclick = () => {
		openDialog = "start";
		render();
	};
	document.querySelectorAll("[data-remove]").forEach((button) => {
		button.onclick = () => {
			state.players.splice(Number(button.dataset.remove), 1);
			saveAndRender();
		};
	});
}

/* --- Écrans 3 et 4 : poules et tableau --- */

function redraw() {
	shuffle(state.players);
	if (state.phase === "pools") {
		createPools(splitEvenly(state.players.length, state.pools.length));
	} else {
		createBracket();
	}
}

function returnToPools() {
	state.phase = "pools";
	resetBracket([]);
	window.scrollTo(0, 0);
}

function returnToPlayers() {
	state.phase = "players";
	state.pools = [];
	state.live = null;
}

// Boutons de la barre du haut communs aux poules et au tableau
function bindTournamentButtons() {
	byId("new-tournament-btn").onclick = () => {
		openDialog = "reset";
		render();
	};
	byId("back-to-players-btn").onclick = () => {
		if (hasPoolResults()) {
			openDialog = "edit-players"; // on demande confirmation car les poules seraient perdues
			render();
			return;
		}
		returnToPlayers();
		saveAndRender();
	};

	const redrawButton = byId("redraw-btn");
	if (!redrawButton) return;
	redrawButton.onclick = () => {
		if (state.phase === "pools" ? hasPoolResults() : hasResults()) {
			openDialog = "redraw"; // on demande confirmation car les résultats seraient effacés
		} else {
			redraw();
			saveState();
		}
		render();
	};
}

function bindPoolsScreen() {
	if (state.phase !== "pools") return;
	bindTournamentButtons();
	byId("to-bracket-btn").onclick = () => {
		createBracketFromPools();
		state.phase = "bracket";
		window.scrollTo(0, 0);
		saveAndRender();
	};
}

function bindBracketScreen() {
	if (state.phase !== "bracket") return;
	bindTournamentButtons();

	const backToPoolsButton = byId("back-to-pools-btn");
	if (!backToPoolsButton) return;
	backToPoolsButton.onclick = () => {
		if (hasResults()) {
			openDialog = "back-to-pools";
			render();
			return;
		}
		returnToPools();
		saveAndRender();
	};
}

// Lit la position d'un match sur l'un de ses boutons
function matchPosition(button) {
	const { pool, round, index } = button.dataset;
	return {
		pool: pool === undefined ? null : Number(pool),
		round: Number(round),
		index: Number(index),
	};
}

// Boutons des matchs, identiques dans les poules et dans le tableau
function bindMatches() {
	// Boutons ✓ / ✕ à côté des noms
	document.querySelectorAll(".result-btn").forEach((button) => {
		button.onclick = () => {
			const { pool, round, index } = matchPosition(button);
			const { side, result } = button.dataset;
			setResult(pool, round, index, side, result);
		};
	});

	// Bouton sous un match : ouvre la fenêtre de score
	document.querySelectorAll("[data-live-button]").forEach((button) => {
		button.onclick = () => {
			const { pool, round, index } = matchPosition(button);
			const isDecided = button.dataset.decided === "1";
			const scores = scoresOf(pool, round);
			if (!isDecided) scores[index] = scores[index] || [0, 0];
			state.live = { pool, round, index };
			focusSelector = '[data-score-side="a"][data-delta="1"]';
			saveAndRender();
		};
	});

	bindLiveDialog();
}

function bindLiveDialog() {
	document.querySelectorAll("[data-score-side]").forEach((button) => {
		button.onclick = () =>
			changeLiveScore(button.dataset.scoreSide, Number(button.dataset.delta));
	});

	const overlay = byId("live-overlay");
	if (!overlay) return;
	overlay.onclick = (event) => {
		if (event.target === overlay) closeLiveDialog();
	};
	byId("live-close-btn").onclick = closeLiveDialog;

	const endButton = byId("live-end-btn");
	if (endButton) endButton.onclick = finishLiveMatch;

	const saveButton = byId("live-save-btn");
	if (saveButton) {
		saveButton.onclick = () => {
			const { pool = null, round, index, draft } = state.live;
			scoresOf(pool, round)[index] = [...draft];
			closeLiveDialog();
		};
	}

	const clearButton = byId("live-clear-btn");
	if (clearButton) {
		clearButton.onclick = () => {
			const { pool = null, round, index } = state.live;
			scoresOf(pool, round)[index] = null;
			closeLiveDialog();
		};
	}
}

function closeLiveDialog() {
	state.live = null;
	focusSelector = null;
	saveAndRender();
}

// Ajoute ou retire un point (en direct : score du match ; en modification : brouillon)
function changeLiveScore(side, delta) {
	const { pool = null, round, index, draft } = state.live;
	const score = draft || scoresOf(pool, round)[index];
	const position = side === "a" ? 0 : 1;
	score[position] = Math.max(0, score[position] + delta);
	focusSelector = `[data-score-side="${side}"][data-delta="${delta}"]`;
	saveAndRender();
}

// "Terminer le match" : le joueur avec le plus de points est désigné vainqueur
function finishLiveMatch() {
	const { pool = null, round, index } = state.live;
	const score = scoresOf(pool, round)[index];
	const hadChampion = Boolean(getChampion());

	choicesOf(pool, round)[index] = score[0] > score[1] ? "a" : "b";
	if (pool === null) clearLaterRounds(round, index);
	state.live = null;
	focusSelector = null;

	saveAndRender();
	if (!hadChampion && getChampion()) launchConfetti();
}

/* ---------- 7. Export / import ---------- */

function exportTournament() {
	const data = {
		app: "tournamake",
		version: 3,
		exportedAt: new Date().toISOString(),
		tournament: {
			name: state.name,
			phase: state.phase,
			players: state.players,
			slots: state.slots,
			choices: state.choices,
			scores: state.scores,
			pools: state.pools,
			qualifiersPerPool: state.qualifiersPerPool,
		},
	};
	const text = JSON.stringify(data, null, 2);
	const filename = `tournamake_${slugify(state.name)}_${timestamp()}.json`;

	try {
		downloadFile(filename, text);
		toast(`Tournoi exporté : ${filename}`);
	} catch (error) {
		// Solution de secours : afficher le contenu pour le copier à la main
		manualExport = { text, filename, reason: "erreur" };
		openDialog = "export-manual";
		render();
	}
}

function downloadFile(filename, text) {
	const url = URL.createObjectURL(
		new Blob([text], { type: "application/json" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.style.display = "none";
	document.body.appendChild(link);
	link.click();
	setTimeout(() => {
		URL.revokeObjectURL(url);
		link.remove();
	}, 1000);
}

function copyManualExport() {
	const textarea = byId("export-textarea");
	let copied = false;
	try {
		textarea.focus();
		textarea.select();
		copied = document.execCommand("copy");
	} catch (error) {
		copied = false;
	}
	if (copied) {
		toast("Contenu copié");
		return;
	}

	const failureMessage = "Copie impossible : sélectionne le texte à la main.";
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(manualExport.text).then(
			() => toast("Contenu copié"),
			() => toast(failureMessage),
		);
	} else {
		toast(failureMessage);
	}
}

// Vérifie le contenu d'un export et renvoie un état prêt à l'emploi.
// Lève une erreur avec un message lisible si le contenu n'est pas valide.
// Accepte aussi les exports des versions 1 (champs ch, sc) et 2 (sans poules).
function parseImport(text) {
	let data;
	try {
		data = JSON.parse(text);
	} catch (error) {
		throw new Error("Ce fichier n’est pas un JSON valide.");
	}

	const tournament = data && data.app === "tournamake" && data.tournament;
	if (!tournament)
		throw new Error("Ce fichier n’est pas un export Tournamake.");

	const name =
		typeof tournament.name === "string"
			? tournament.name.trim().slice(0, MAX_TOURNAMENT_NAME_LENGTH)
			: "";
	if (!name) throw new Error("Le nom du tournoi est manquant.");

	const rawPlayers = tournament.players;
	const playersAreValid =
		Array.isArray(rawPlayers) &&
		rawPlayers.length <= MAX_PLAYERS &&
		rawPlayers.every((player) => typeof player === "string" && player.trim());
	if (!playersAreValid)
		throw new Error(
			`La liste des joueurs est invalide (${MAX_PLAYERS} maximum).`,
		);
	const players = rawPlayers.map((player) =>
		player.trim().slice(0, MAX_PLAYER_NAME_LENGTH),
	);

	const phase =
		["players", "pools", "bracket"].includes(tournament.phase)
			? tournament.phase
			: "name";
	const imported = { ...createEmptyState(), phase, name, players };
	if (phase === "name" || phase === "players") return imported;

	const hasPools =
		Array.isArray(tournament.pools) && tournament.pools.length > 0;
	if (hasPools || phase === "pools") {
		imported.pools = parsePools(tournament.pools, players);
		imported.qualifiersPerPool = tournament.qualifiersPerPool;
		if (!QUALIFIER_OPTIONS.includes(imported.qualifiersPerPool))
			throw new Error("Le nombre de qualifiés par poule est invalide.");
	}
	if (phase === "pools") return imported;
	if (hasPools && !imported.pools.every(isPoolComplete))
		throw new Error("Les poules ne sont pas terminées.");
	const entrantCount = hasPools
		? imported.pools.length * imported.qualifiersPerPool
		: players.length;

	// Tableau : on vérifie que les places, résultats et scores ont la bonne forme
	const rawSlots = tournament.slots;
	const size = Array.isArray(rawSlots) ? rawSlots.length : 0;
	const sizeIsValid =
		BRACKET_SIZES.includes(size) &&
		entrantCount >= 2 &&
		entrantCount <= size &&
		entrantCount > size / 2;
	if (!sizeIsValid) throw new Error("Le tableau est invalide.");

	const slots = rawSlots.map((slot) =>
		slot === null
			? null
			: typeof slot === "string"
				? slot.trim().slice(0, MAX_PLAYER_NAME_LENGTH)
				: undefined,
	);
	const slotsAreValid =
		slots.every(
			(slot) => slot === null || (slot !== undefined && players.includes(slot)),
		) && slots.filter(Boolean).length === entrantCount;
	if (!slotsAreValid)
		throw new Error("Les places du tableau ne correspondent pas aux joueurs.");

	const rawChoices = tournament.choices || tournament.ch;
	const rawScores = tournament.scores || tournament.sc;
	const roundTotal = Math.log2(size);
	if (!Array.isArray(rawChoices) || rawChoices.length !== roundTotal)
		throw new Error("Les résultats sont invalides.");

	imported.slots = slots;
	for (let round = 0; round < roundTotal; round++) {
		const matchCount = size / 2 ** (round + 1);
		const roundChoices = rawChoices[round];
		const choicesAreValid =
			Array.isArray(roundChoices) &&
			roundChoices.length === matchCount &&
			roundChoices.every(
				(choice) => choice === null || choice === "a" || choice === "b",
			);
		if (!choicesAreValid) throw new Error("Les résultats sont invalides.");

		const roundScores =
			Array.isArray(rawScores) &&
			Array.isArray(rawScores[round]) &&
			rawScores[round].length === matchCount
				? rawScores[round]
				: new Array(matchCount).fill(null);

		imported.choices.push([...roundChoices]);
		imported.scores.push(roundScores.map(sanitizeScore));
	}
	return imported;
}

// Vérifie les poules d'un export : chaque joueur doit être dans une poule, et une seule
function parsePools(rawPools, players) {
	const invalid = new Error("Les poules sont invalides.");
	if (!Array.isArray(rawPools) || rawPools.length < 2) throw invalid;

	const pools = rawPools.map((raw) => {
		const isValid =
			raw &&
			Array.isArray(raw.players) &&
			raw.players.length >= MIN_POOL_SIZE &&
			raw.players.length <= MAX_PLAYERS &&
			raw.players.every((player) => typeof player === "string");
		if (!isValid) throw invalid;

		const size = raw.players.length;
		const matchCount = poolPairings(size).length;
		const choicesAreValid =
			Array.isArray(raw.choices) &&
			raw.choices.length === matchCount &&
			raw.choices.every(
				(choice) => choice === null || choice === "a" || choice === "b",
			);
		const lotsAreValid =
			Array.isArray(raw.lots) &&
			raw.lots.length === size &&
			raw.players.every((_, i) => raw.lots.includes(i));
		if (!choicesAreValid || !lotsAreValid) throw invalid;

		const hasScores =
			Array.isArray(raw.scores) && raw.scores.length === matchCount;
		return {
			players: raw.players.map((player) =>
				player.trim().slice(0, MAX_PLAYER_NAME_LENGTH),
			),
			choices: [...raw.choices],
			scores: hasScores
				? raw.scores.map(sanitizeScore)
				: new Array(matchCount).fill(null),
			lots: [...raw.lots],
		};
	});

	const sorted = (names) => JSON.stringify([...names].sort());
	if (sorted(pools.flatMap((pool) => pool.players)) !== sorted(players))
		throw invalid;
	return pools;
}

// Un score valide est une paire d'entiers entre 0 et MAX_SCORE ; sinon on l'ignore
function sanitizeScore(score) {
	const isValid =
		Array.isArray(score) &&
		score.length === 2 &&
		score.every(
			(points) =>
				Number.isInteger(points) && points >= 0 && points <= MAX_SCORE,
		);
	return isValid ? [...score] : null;
}

function importFromText(text) {
	let imported;
	try {
		imported = parseImport(text.trim());
	} catch (error) {
		showImportError(error.message);
		return;
	}

	const hasCurrentTournament = state.name || state.players.length > 0;
	if (hasCurrentTournament) {
		pendingImport = imported; // on demande confirmation avant de remplacer
		openDialog = "import";
		render();
	} else {
		state = imported;
		saveAndRender();
		toast(`Tournoi importé : ${state.name}`);
	}
}

function showImportError(message) {
	importMessage = message;
	openDialog = "import-error";
	render();
}

function importFromFile(file) {
	if (file.size > MAX_IMPORT_FILE_SIZE) {
		showImportError("Ce fichier est trop volumineux.");
		return;
	}
	const reader = new FileReader();
	reader.onload = () => importFromText(String(reader.result));
	reader.onerror = () => showImportError("Impossible de lire ce fichier.");
	reader.readAsText(file);
}

/* ---------- 8. Thème, notifications, démarrage ---------- */

function toast(message) {
	const element = byId("toast");
	element.textContent = message;
	element.classList.add("toast--visible");
	clearTimeout(toastTimer);
	toastTimer = setTimeout(
		() => element.classList.remove("toast--visible"),
		TOAST_DURATION,
	);
}

// Pluie de confettis à l'arrivée d'un vainqueur (désactivée si l'appareil réduit les animations)
function launchConfetti() {
	if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

	const container = document.createElement("div");
	container.style.cssText =
		"position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:30";
	for (let i = 0; i < 60; i++) {
		const piece = document.createElement("i");
		const duration = 1.8 + Math.random() * 1.6;
		const delay = Math.random() * 0.6;
		piece.style.cssText =
			`position:absolute;top:-16px;left:${Math.random() * 100}%;width:8px;height:14px;` +
			`border-radius:2px;background:${CONFETTI_COLORS[i % CONFETTI_COLORS.length]};` +
			`transform:rotate(${Math.random() * 360}deg);animation:confetti-fall ${duration}s ease-in ${delay}s forwards`;
		container.appendChild(piece);
	}
	document.body.appendChild(container);
	setTimeout(() => container.remove(), 4200);
}

/* --- Thème clair / sombre : suit l'appareil tant que l'utilisateur n'a pas choisi --- */

const systemDarkMode = window.matchMedia("(prefers-color-scheme: dark)");

function getSavedTheme() {
	try {
		return localStorage.getItem(THEME_KEY);
	} catch (error) {
		return null;
	}
}

function applyTheme(theme) {
	const isDark = theme === "dark";
	const button = byId("theme-toggle");
	document.documentElement.dataset.theme = theme;
	button.textContent = isDark ? "☀" : "🌙";
	button.title = isDark ? "Passer au thème clair" : "Passer au thème sombre";
	button.setAttribute("aria-label", button.title);
}

function initTheme() {
	applyTheme(getSavedTheme() || (systemDarkMode.matches ? "dark" : "light"));

	byId("theme-toggle").onclick = () => {
		const newTheme =
			document.documentElement.dataset.theme === "dark" ? "light" : "dark";
		try {
			localStorage.setItem(THEME_KEY, newTheme);
		} catch (error) {
			// le choix ne sera pas mémorisé
		}
		applyTheme(newTheme);
	};

	systemDarkMode.addEventListener("change", () => {
		if (!getSavedTheme()) applyTheme(systemDarkMode.matches ? "dark" : "light");
	});
}

/* --- Démarrage --- */

byId("file-input").onchange = (event) => {
	const input = event.target;
	const file = input.files && input.files[0];
	input.value = ""; // permet de choisir plusieurs fois le même fichier
	if (file) importFromFile(file);
};

// Échap ferme la fenêtre ouverte
document.addEventListener("keydown", (event) => {
	if (event.key !== "Escape") return;
	if (openDialog) closeDialog();
	else if (state.live) closeLiveDialog();
});

// Le tableau est recalculé quand la largeur de l'écran change (rotation du téléphone, redimensionnement)
let lastWidth = window.innerWidth;
let resizeTimer = null;
window.addEventListener("resize", () => {
	clearTimeout(resizeTimer);
	resizeTimer = setTimeout(() => {
		if (window.innerWidth === lastWidth) return;
		lastWidth = window.innerWidth;
		if (state.phase === "bracket" && !openDialog && !state.live) render();
	}, 150);
});

render();
initTheme();
