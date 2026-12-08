import React, { useEffect, useRef } from 'react';
// Bundled with the app (Google Fonts, through Fontsource): they work offline
import '@fontsource/lilita-one/400.css';
import '@fontsource/fredoka/400.css';
import '@fontsource/fredoka/500.css';
import '@fontsource/fredoka/600.css';
import { sounds, suspendPopcornAudio, togglePopcornMuted } from './popcornSounds';
import { publishPopcornPhase, setPopcornPauseHandler } from './popcornControls';

/**
 * Popcorn Catch: kernels pop out of the machine and fall; move the bucket to catch them.
 * Fluffy popcorn is 1 point, golden buttered popcorn 5. Burnt pieces cost a life, unpopped kernels
 * break the combo. It gets faster the longer it lasts. All drawn on the canvas, no images.
 */

// The game's own units: the canvas is scaled to fit, the game always plays the same
const W = 640;
const H = 420;

// Lilita One for the title, the score and what pops up; Fredoka for the smaller text
const DISPLAY_FONT = '"Lilita One", system-ui, sans-serif';
const TEXT_FONT = '"Fredoka", system-ui, sans-serif';

const BUCKET_W = 84;
const BUCKET_H = 54;
const BUCKET_Y = H - BUCKET_H - 14;
const BUCKET_SPEED = 470;
const MACHINE_X = W / 2;
const MACHINE_TOP = 62;
const MACHINE_W = 136;
const MACHINE_H = 74;
const LIVES = 3;
const BEST_KEY = 'popcornCatchBest';

type Kind = 'popcorn' | 'golden' | 'burnt' | 'kernel';

type Piece = { kind: Kind; x: number; y: number; vx: number; vy: number; r: number; rot: number; vr: number; seed: number };

type Floater = {
    x: number;
    y: number;
    text: string;
    color: string;
    life: number;
    /** Font size; a bigger one pops in (scales up, then settles) */
    size: number;
};

/** A combo lost to an unpopped kernel: its badge cracks in two and the halves fall away */
type ComboBreak = { x: number; y: number; label: string; caption: string; age: number };

// The whole effect: held, cracked, broken and faded out (see drawComboBreak)
const COMBO_BREAK_SECONDS = 1.7;

type Crumb = { x: number; y: number; vx: number; vy: number; life: number; color: string };

type Phase = 'intro' | 'playing' | 'paused' | 'over';

type Game = {
    phase: Phase;
    pieces: Piece[];
    floaters: Floater[];
    breaks: ComboBreak[];
    crumbs: Crumb[];
    bucketX: number;
    /** Where the pointer wants the bucket; null when the keys move it */
    pointerX: number | null;
    left: boolean;
    right: boolean;
    score: number;
    best: number;
    isNewBest: boolean;
    lives: number;
    combo: number;
    elapsed: number;
    spawnIn: number;
    shake: number;
    /** The machine's lid jumps when it pops */
    popKick: number;
    /** The bucket squashes when it catches something, then springs back */
    bucketBounce: number;
    time: number;
};

const readBest = () => {
    const best = Number(localStorage.getItem(BEST_KEY));
    return Number.isFinite(best) && best > 0 ? best : 0;
};

const newGame = (best: number, phase: Phase): Game => ({
    phase,
    pieces: [],
    floaters: [],
    breaks: [],
    crumbs: [],
    bucketX: W / 2,
    pointerX: null,
    left: false,
    right: false,
    score: 0,
    best,
    isNewBest: false,
    lives: LIVES,
    combo: 0,
    elapsed: 0,
    spawnIn: 0.6,
    shake: 0,
    popKick: 0,
    bucketBounce: 0,
    time: 0,
});

const multiplierOf = (combo: number) => Math.min(5, 1 + Math.floor(combo / 8));

/** Over the bucket, but kept far enough from the sides for text this wide to fit */
const insideScreen = (x: number, halfWidth: number) => Math.max(halfWidth, Math.min(W - halfWidth, x));

const random = (min: number, max: number) => min + Math.random() * (max - min);

/** What pops next: burnt pieces get more common as the game goes on */
const nextKind = (elapsed: number): Kind => {
    const roll = Math.random();
    const burnt = 0.08 + Math.min(0.17, elapsed * 0.004);
    if (roll < burnt) return 'burnt';
    if (roll < burnt + 0.1) return 'kernel';
    if (roll < burnt + 0.16) return 'golden';
    return 'popcorn';
};

const spawn = (game: Game) => {
    const kind = nextKind(game.elapsed);
    const x = MACHINE_X + random(-MACHINE_W / 2 + 22, MACHINE_W / 2 - 22);
    // From the kettle, and never higher than the top of the screen
    const y = MACHINE_TOP + 22;
    // Aimed at a spot across the floor, so pieces land anywhere the bucket can reach
    const landX = random(36, W - 36);
    const vy = kind === 'kernel' ? random(-150, -100) : random(-250, -170);
    const gravity = gravityOf(game, kind);
    const fallHeight = BUCKET_Y - y;
    const flightTime = (-vy + Math.sqrt(vy * vy + 2 * gravity * fallHeight)) / gravity;
    game.pieces.push({
        kind,
        x,
        y,
        vx: (landX - x) / flightTime,
        vy,
        r: kind === 'kernel' ? 7 : kind === 'golden' ? 13 : 12,
        rot: random(0, Math.PI * 2),
        vr: random(-3, 3),
        seed: Math.random(),
    });
    game.popKick = 1;
    sounds.pop();
};

const gravityOf = (game: Game, kind: Kind) => {
    const speedUp = 1 + Math.min(0.85, game.elapsed * 0.011);
    return 430 * speedUp * (kind === 'kernel' ? 1.7 : 1);
};

const burst = (game: Game, x: number, y: number, color: string, count = 8) => {
    for (let i = 0; i < count; i++) {
        const angle = random(-Math.PI, 0);
        const speed = random(60, 180);
        game.crumbs.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: random(0.35, 0.6), color });
    }
};

const float = (game: Game, x: number, y: number, text: string, color: string, size = 16) => {
    game.floaters.push({ x, y, text, color, life: 1, size });
};

/** A catch that reached the next multiplier says so, above the bucket */
const comboUp = (game: Game, before: number) => {
    const after = multiplierOf(game.combo);
    if (after <= before) return;
    float(game, insideScreen(game.bucketX, 80), BUCKET_Y - 46, `x${after} Combo!`, '#fbbf24', 24);
    sounds.comboUp(after);
};

const endGame = (game: Game) => {
    game.phase = 'over';
    if (game.score > game.best) {
        game.best = game.score;
        game.isNewBest = true;
        localStorage.setItem(BEST_KEY, String(game.score));
    }
    sounds.gameOver(game.isNewBest);
};

const catchPiece = (game: Game, piece: Piece) => {
    game.bucketBounce = 1;
    const top = BUCKET_Y + 6;
    switch (piece.kind) {
        case 'popcorn': {
            const before = multiplierOf(game.combo);
            game.combo += 1;
            const points = multiplierOf(game.combo);
            game.score += points;
            burst(game, piece.x, top, '#fff3d6', 5);
            sounds.catch(game.combo);
            if (points > 1) float(game, piece.x, top - 10, `+${points}`, '#fde68a');
            comboUp(game, before);
            break;
        }
        case 'golden': {
            const before = multiplierOf(game.combo);
            game.combo += 1;
            const points = 5 * multiplierOf(game.combo);
            game.score += points;
            burst(game, piece.x, top, '#fbbf24', 12);
            sounds.golden();
            float(game, piece.x, top - 10, `+${points}`, '#fbbf24');
            comboUp(game, before);
            break;
        }
        case 'burnt':
            game.lives -= 1;
            game.combo = 0;
            game.shake = 0.3;
            burst(game, piece.x, top, '#57534e', 10);
            sounds.burnt();
            float(game, piece.x, top - 10, 'Burnt!', '#f87171');
            if (game.lives <= 0) endGame(game);
            break;
        case 'kernel': {
            // The combo's badge breaks: what was lost, or just the kernel's thud with nothing to lose
            const lost = game.combo;
            game.combo = 0;
            burst(game, piece.x, top, '#f59e0b', 6);
            sounds.kernel(lost > 0, BREAK_HOLD_SECONDS);
            game.breaks.push({
                x: insideScreen(game.bucketX, 60),
                y: BUCKET_Y - 74,
                label: lost >= 8 ? `x${multiplierOf(lost)}` : lost > 0 ? String(lost) : 'Oops',
                caption: lost > 0 ? 'Combo broken' : 'Unpopped',
                age: 0,
            });
            game.shake = Math.max(game.shake, 0.12);
            break;
        }
    }
};

const update = (game: Game, dt: number) => {
    game.time += dt;
    game.popKick = Math.max(0, game.popKick - dt * 5);
    game.bucketBounce = Math.max(0, game.bucketBounce - dt * 6);
    game.shake = Math.max(0, game.shake - dt);

    // Floaters and crumbs keep moving after the game ends, so the last catch finishes
    game.floaters = game.floaters.filter((floater) => {
        floater.life -= dt * 1.2;
        floater.y -= dt * 40;
        return floater.life > 0;
    });
    game.breaks = game.breaks.filter((item) => {
        item.age += dt;
        return item.age < COMBO_BREAK_SECONDS;
    });
    game.crumbs = game.crumbs.filter((crumb) => {
        crumb.life -= dt;
        crumb.vy += 600 * dt;
        crumb.x += crumb.vx * dt;
        crumb.y += crumb.vy * dt;
        return crumb.life > 0;
    });

    if (game.phase !== 'playing') return;

    game.elapsed += dt;

    // The bucket: keys move it at a set speed, the pointer pulls it to where it is
    const half = BUCKET_W / 2;
    if (game.left || game.right) {
        game.pointerX = null;
        game.bucketX += ((game.right ? 1 : 0) - (game.left ? 1 : 0)) * BUCKET_SPEED * dt;
    } else if (game.pointerX !== null) {
        game.bucketX += (game.pointerX - game.bucketX) * Math.min(1, dt * 18);
    }
    game.bucketX = Math.max(half, Math.min(W - half, game.bucketX));

    game.spawnIn -= dt;
    if (game.spawnIn <= 0) {
        spawn(game);
        game.spawnIn = Math.max(0.3, 0.85 - game.elapsed * 0.011) * random(0.75, 1.25);
    }

    const rimY = BUCKET_Y + 4;
    game.pieces = game.pieces.filter((piece) => {
        const prevY = piece.y;
        piece.vy += gravityOf(game, piece.kind) * dt;
        piece.x += piece.vx * dt;
        piece.y += piece.vy * dt;
        piece.rot += piece.vr * dt;

        // Bounce off the side walls
        if (piece.x < piece.r) {
            piece.x = piece.r;
            piece.vx = Math.abs(piece.vx) * 0.6;
        } else if (piece.x > W - piece.r) {
            piece.x = W - piece.r;
            piece.vx = -Math.abs(piece.vx) * 0.6;
        }

        // Caught: it crossed the bucket's rim, within its mouth
        if (piece.vy > 0 && prevY + piece.r <= rimY + 8 && piece.y + piece.r >= rimY
            && Math.abs(piece.x - game.bucketX) <= half - 2) {
            catchPiece(game, piece);
            return false;
        }

        if (piece.y - piece.r > H) {
            // Dropped popcorn breaks the combo; dodging the bad ones is the point
            if (piece.kind === 'popcorn' || piece.kind === 'golden') game.combo = 0;
            return false;
        }
        return true;
    });
};

// --- Drawing ---

const drawPopcorn = (ctx: CanvasRenderingContext2D, piece: Piece, time: number, { smoke = true } = {}) => {
    const { x, y, r, rot, kind, seed } = piece;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);

    if (kind === 'kernel') {
        // A teardrop seed
        ctx.fillStyle = '#d97706';
        ctx.beginPath();
        ctx.moveTo(0, -r * 1.2);
        ctx.quadraticCurveTo(r, -r * 0.2, r * 0.7, r * 0.6);
        ctx.quadraticCurveTo(0, r * 1.3, -r * 0.7, r * 0.6);
        ctx.quadraticCurveTo(-r, -r * 0.2, 0, -r * 1.2);
        ctx.fill();
        ctx.fillStyle = '#fcd34d';
        ctx.beginPath();
        ctx.ellipse(-r * 0.15, -r * 0.1, r * 0.25, r * 0.45, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        return;
    }

    const palette = kind === 'golden'
        ? { fill: '#fcd34d', edge: '#d97706', heart: '#f59e0b' }
        : kind === 'burnt'
            ? { fill: '#44342a', edge: '#1c1410', heart: '#0c0a09' }
            : { fill: '#fff8e7', edge: '#e7cf9a', heart: '#f2c46b' };

    if (kind === 'golden') {
        ctx.shadowColor = 'rgba(251, 191, 36, 0.8)';
        ctx.shadowBlur = 14 + Math.sin(time * 6 + seed * 10) * 4;
    }

    // A cluster of puffs around a small center: each piece a little different
    const puffs = 5;
    ctx.fillStyle = palette.fill;
    ctx.strokeStyle = palette.edge;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < puffs; i++) {
        const angle = (i / puffs) * Math.PI * 2 + seed * 3;
        const distance = r * (0.42 + ((seed * (i + 3)) % 0.18));
        const puff = r * (0.5 + ((seed * (i + 7)) % 0.14));
        ctx.beginPath();
        ctx.arc(Math.cos(angle) * distance, Math.sin(angle) * distance, puff, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
    }
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.heart;
    ctx.beginPath();
    ctx.arc(r * 0.12, r * 0.08, r * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Burnt pieces smoke
    if (kind === 'burnt' && smoke) {
        ctx.save();
        ctx.strokeStyle = 'rgba(168, 162, 158, 0.45)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        const wobble = Math.sin(time * 8 + seed * 20) * 3;
        ctx.moveTo(x - 2, y - r);
        ctx.quadraticCurveTo(x + 4 + wobble, y - r - 8, x - 1, y - r - 16);
        ctx.stroke();
        ctx.restore();
    }
};

const drawMachine = (ctx: CanvasRenderingContext2D, game: Game) => {
    const left = MACHINE_X - MACHINE_W / 2;
    const kick = game.popKick * 3;

    // Cart roof
    ctx.fillStyle = '#b91c1c';
    ctx.beginPath();
    ctx.moveTo(left - 8, MACHINE_TOP - kick);
    ctx.lineTo(left + MACHINE_W + 8, MACHINE_TOP - kick);
    ctx.lineTo(left + MACHINE_W - 6, MACHINE_TOP - 14 - kick);
    ctx.lineTo(left + 6, MACHINE_TOP - 14 - kick);
    ctx.closePath();
    ctx.fill();

    // Glass case with a pile of popcorn
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.fillRect(left, MACHINE_TOP, MACHINE_W, MACHINE_H);
    // Rows of puffs, fewer on each row up: a heap
    const floor = MACHINE_TOP + MACHINE_H - 5;
    [10, 7, 4].forEach((count, row) => {
        const spacing = 12;
        const start = MACHINE_X - ((count - 1) * spacing) / 2;
        for (let i = 0; i < count; i++) {
            const px = start + i * spacing + ((i * 7 + row * 3) % 5) - 2;
            const py = floor - row * 8 - ((i * 5) % 3);
            ctx.fillStyle = (i + row) % 3 === 0 ? '#fde68a' : '#fef3c7';
            ctx.beginPath();
            ctx.arc(px, py, 6.5, 0, Math.PI * 2);
            ctx.fill();
        }
    });

    // The kettle, hanging in the case
    ctx.fillStyle = '#a8a29e';
    ctx.fillRect(MACHINE_X - 22, MACHINE_TOP + 10, 44, 16);
    ctx.fillStyle = '#78716c';
    ctx.fillRect(MACHINE_X - 2, MACHINE_TOP, 4, 10);

    // Frame
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 4;
    ctx.strokeRect(left, MACHINE_TOP, MACHINE_W, MACHINE_H);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(left - 4, MACHINE_TOP + MACHINE_H, MACHINE_W + 8, 10);

    ctx.fillStyle = '#fef2f2';
    ctx.font = `10px ${DISPLAY_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('POPCORN', MACHINE_X, MACHINE_TOP + MACHINE_H + 5);
};

const drawBucket = (ctx: CanvasRenderingContext2D, game: Game) => {
    const x = game.bucketX;
    const top = BUCKET_Y;
    const half = BUCKET_W / 2;
    const bottomHalf = half - 11;
    const bottom = top + BUCKET_H;
    const rimRy = 6;

    ctx.save();
    // A little squash on each catch, from the bottom
    const squash = game.bucketBounce;
    ctx.translate(x, bottom);
    ctx.scale(1 + squash * 0.07, 1 - squash * 0.09);
    ctx.translate(-x, -bottom);

    // Shadow on the floor
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.ellipse(x, bottom + 2, bottomHalf + 6, 4, 0, 0, Math.PI * 2);
    ctx.fill();

    // The body: tapered, with a rounded bottom like a paper tub
    const body = new Path2D();
    body.moveTo(x - half, top);
    body.lineTo(x - bottomHalf, bottom - 4);
    body.quadraticCurveTo(x, bottom + 4, x + bottomHalf, bottom - 4);
    body.lineTo(x + half, top);
    body.closePath();

    ctx.save();
    ctx.clip(body);
    ctx.fillStyle = '#fafaf9';
    ctx.fillRect(x - half, top, BUCKET_W, BUCKET_H + 6);
    // Stripes that narrow with the tub
    const stripes = 8;
    const ratio = bottomHalf / half;
    ctx.fillStyle = '#dc2626';
    for (let i = 0; i < stripes; i += 2) {
        const from = x - half + (i / stripes) * BUCKET_W;
        const to = x - half + ((i + 1) / stripes) * BUCKET_W;
        ctx.beginPath();
        ctx.moveTo(from, top);
        ctx.lineTo(to, top);
        ctx.lineTo(x + (to - x) * ratio, bottom + 6);
        ctx.lineTo(x + (from - x) * ratio, bottom + 6);
        ctx.closePath();
        ctx.fill();
    }
    // Round: light from the left, dark at the edges
    const shade = ctx.createLinearGradient(x - half, 0, x + half, 0);
    shade.addColorStop(0, 'rgba(0, 0, 0, 0.38)');
    shade.addColorStop(0.28, 'rgba(255, 255, 255, 0.16)');
    shade.addColorStop(0.42, 'rgba(255, 255, 255, 0)');
    shade.addColorStop(0.78, 'rgba(0, 0, 0, 0.12)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.45)');
    ctx.fillStyle = shade;
    ctx.fillRect(x - half, top, BUCKET_W, BUCKET_H + 6);
    // Under the rim, in its shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.fillRect(x - half, top, BUCKET_W, 9);
    ctx.restore();

    // The badge on the front
    const badgeY = top + BUCKET_H * 0.56;
    ctx.fillStyle = '#facc15';
    ctx.strokeStyle = '#991b1b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
        // A starburst
        const angle = (i / 16) * Math.PI * 2 - Math.PI / 2;
        const radius = i % 2 === 0 ? 14 : 11;
        const px = x + Math.cos(angle) * radius;
        const py = badgeY + Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#991b1b';
    ctx.font = `10px ${DISPLAY_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('POP', x, badgeY + 0.5);

    // The rim's far side and the opening, behind the popcorn
    ctx.fillStyle = '#7f1d1d';
    ctx.beginPath();
    ctx.ellipse(x, top, half + 2, rimRy, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#292524';
    ctx.beginPath();
    ctx.ellipse(x, top, half - 2, rimRy - 2, 0, 0, Math.PI * 2);
    ctx.fill();

    // Popcorn heaped in the opening: higher with the combo
    const heap = Math.min(6, game.combo / 3);
    const puffs: [number, number, number][] = [
        [-30, 0, 8], [-18, -3, 9], [-5, -5, 9], [8, -4, 9], [21, -2, 9], [31, 1, 7],
        [-24, -9, 8], [-11, -12 - heap * 0.6, 9], [3, -13 - heap, 9], [16, -10 - heap * 0.6, 8],
        [-4, -19 - heap, 7], [9, -18 - heap, 6],
    ];
    // The same pieces as the ones falling, each turned its own way. Kept inside the opening: the
    // heap goes no lower than the rim's near edge, nor wider than the rim, so it sits in the tub
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x - half - 2, top - 60);
    ctx.lineTo(x + half + 2, top - 60);
    ctx.lineTo(x + half + 2, top);
    ctx.ellipse(x, top, half + 2, rimRy, 0, 0, Math.PI);
    ctx.closePath();
    ctx.clip();
    puffs.forEach(([dx, dy, r], i) => {
        drawPopcorn(ctx, { kind: 'popcorn', x: x + dx, y: top + dy, r: r * 1.1, rot: i * 1.3, vr: 0, vx: 0, vy: 0, seed: (i * 0.37 + 0.11) % 1 }, 0);
    });
    ctx.restore();

    // The rim's near side, in front of the popcorn
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.ellipse(x, top, half, rimRy - 1, 0, 0.05 * Math.PI, 0.95 * Math.PI);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(x, top - 1, half - 1, rimRy - 2, 0, 0.6 * Math.PI, 0.9 * Math.PI);
    ctx.stroke();

    ctx.restore();
};

const drawFloater = (ctx: CanvasRenderingContext2D, floater: Floater) => {
    ctx.save();
    ctx.globalAlpha = Math.max(0, floater.life);
    ctx.translate(floater.x, floater.y);
    // The big ones (a new combo) pop in: overshoot, then settle
    if (floater.size > 16) {
        const t = 1 - floater.life;
        const scale = t < 0.12 ? 0.5 + (t / 0.12) * 0.75 : t < 0.22 ? 1.25 - ((t - 0.12) / 0.1) * 0.25 : 1;
        ctx.scale(scale, scale);
        ctx.shadowColor = 'rgba(251, 191, 36, 0.7)';
        ctx.shadowBlur = 12;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${floater.size}px ${DISPLAY_FONT}`;
    if (floater.size > 16) {
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(28, 25, 23, 0.9)';
        ctx.strokeText(floater.text, 0, 0);
    }
    ctx.fillStyle = floater.color;
    ctx.fillText(floater.text, 0, 0);
    ctx.restore();
};

const BREAK_BADGE_W = 58;
const BREAK_BADGE_H = 30;
// Where the badge cracks: a zigzag from top to bottom
const BREAK_CRACK: [number, number][] = [[2, -BREAK_BADGE_H / 2 - 2], [-4, -7], [3, -1], [-3, 5], [2, BREAK_BADGE_H / 2 + 2]];
// Shown whole for this long, so what was lost can be read, then it cracks and breaks
const BREAK_HOLD_SECONDS = 0.6;
const BREAK_CRACK_SECONDS = 0.18;

const drawBreakBadge = (ctx: CanvasRenderingContext2D, label: string) => {
    ctx.beginPath();
    ctx.roundRect(-BREAK_BADGE_W / 2, -BREAK_BADGE_H / 2, BREAK_BADGE_W, BREAK_BADGE_H, 8);
    ctx.fillStyle = '#7f1d1d';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#f87171';
    ctx.stroke();
    ctx.fillStyle = '#fecaca';
    ctx.font = `18px ${DISPLAY_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, 1);
};

/** The combo's badge shakes, cracks, and its two halves tumble away; the caption fades under it */
const drawComboBreak = (ctx: CanvasRenderingContext2D, item: ComboBreak) => {
    const fadeFrom = BREAK_HOLD_SECONDS + BREAK_CRACK_SECONDS + 0.3;
    const fade = Math.max(0, 1 - Math.max(0, item.age - fadeFrom) / (COMBO_BREAK_SECONDS - fadeFrom));

    ctx.save();
    ctx.globalAlpha = fade;
    if (item.age < BREAK_HOLD_SECONDS) {
        // Whole first, long enough to read: it pops in, then holds
        const t = item.age;
        const scale = t < 0.1 ? 0.6 + (t / 0.1) * 0.55 : t < 0.18 ? 1.15 - ((t - 0.1) / 0.08) * 0.15 : 1;
        ctx.translate(item.x, item.y);
        ctx.scale(scale, scale);
        drawBreakBadge(ctx, item.label);
    } else if (item.age < BREAK_HOLD_SECONDS + BREAK_CRACK_SECONDS) {
        // Then it shakes, the crack running down it
        const t = item.age - BREAK_HOLD_SECONDS;
        ctx.translate(item.x + Math.sin(t * 140) * 2.5, item.y);
        drawBreakBadge(ctx, item.label);
        const progress = t / BREAK_CRACK_SECONDS;
        const points = BREAK_CRACK.slice(0, Math.max(2, Math.ceil(progress * BREAK_CRACK.length)));
        ctx.strokeStyle = '#1c1917';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.stroke();
    } else {
        const p = item.age - BREAK_HOLD_SECONDS - BREAK_CRACK_SECONDS;
        [-1, 1].forEach((side) => {
            ctx.save();
            ctx.translate(item.x + side * p * 70, item.y + p * p * 300 - p * 40);
            ctx.rotate(side * p * 2.4);
            // This side of the crack only
            const edge = side * (BREAK_BADGE_W / 2 + 6);
            ctx.beginPath();
            ctx.moveTo(edge, -BREAK_BADGE_H / 2 - 4);
            BREAK_CRACK.forEach(([px, py]) => ctx.lineTo(px, py));
            ctx.lineTo(edge, BREAK_BADGE_H / 2 + 4);
            ctx.closePath();
            ctx.clip();
            drawBreakBadge(ctx, item.label);
            ctx.restore();
        });
    }
    ctx.restore();

    // The caption, staying where the badge was
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.font = `600 14px ${TEXT_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(28, 25, 23, 0.9)';
    const captionY = item.y + BREAK_BADGE_H / 2 + 14 + Math.min(item.age, 0.3) * 10;
    ctx.strokeText(item.caption, item.x, captionY);
    ctx.fillStyle = '#f87171';
    ctx.fillText(item.caption, item.x, captionY);
    ctx.restore();
};

const drawHeart = (ctx: CanvasRenderingContext2D, x: number, y: number, size: number, filled: boolean) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(0, size * 0.3);
    ctx.bezierCurveTo(-size, -size * 0.4, -size * 0.45, -size * 1.05, 0, -size * 0.45);
    ctx.bezierCurveTo(size * 0.45, -size * 1.05, size, -size * 0.4, 0, size * 0.3);
    ctx.closePath();
    if (filled) {
        ctx.fillStyle = '#ef4444';
        ctx.fill();
    } else {
        ctx.strokeStyle = '#57534e';
        ctx.lineWidth = 1.5;
        ctx.stroke();
    }
    ctx.restore();
};

type TextLine = { text: string; size: number; color: string; weight?: 'bold'; display?: boolean };

// In a line of text, a key is written in brackets: "[Space]", "[P]" ([Left] and [Right] are
// arrows); a piece of the game in braces: "{golden}", drawn as it looks in the game
const INLINE_PATTERN = /\[([^\]]+)\]|\{(popcorn|golden|burnt|kernel)\}/g;

const keyHeightOf = (size: number) => Math.round(size * 1.5);
const hasInline = (line: TextLine) => !line.display && /[[{]/.test(line.text);
const lineHeightOf = (line: TextLine) => {
    const hasKeys = !line.display && line.text.includes('[');
    return Math.max(line.size * 1.6, hasKeys ? keyHeightOf(line.size) + 8 : 0);
};

type LinePart = { text?: string; key?: string; piece?: Kind };

/** A line's text, keys and pieces, in order */
const partsOf = (text: string) => {
    const parts: LinePart[] = [];
    let last = 0;
    for (const match of text.matchAll(INLINE_PATTERN)) {
        if (match.index > last) parts.push({ text: text.slice(last, match.index) });
        parts.push(match[1] ? { key: match[1] } : { piece: match[2] as Kind });
        last = match.index + match[0].length;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
};

// A piece in the text: about as tall as the letters, without the burnt one's smoke (it would reach
// the line above). The kernel stands in for an "o", so it's smaller.
const pieceRadiusOf = (kind: Kind, size: number) => (kind === 'kernel' ? size * 0.4 : size * 0.6);
const pieceWidthOf = (kind: Kind, size: number) => (kind === 'kernel' ? size * 0.62 : size * 1.4);

const drawInlinePiece = (ctx: CanvasRenderingContext2D, kind: Kind, x: number, y: number, size: number) => {
    const width = pieceWidthOf(kind, size);
    ctx.save();
    drawPopcorn(ctx, {
        kind,
        x: x + width / 2,
        // The kernel sits on the line like a letter; the others are centered on it
        y: kind === 'kernel' ? y + size * 0.08 : y,
        r: pieceRadiusOf(kind, size),
        rot: kind === 'kernel' ? 0 : 0.4,
        vr: 0,
        vx: 0,
        vy: 0,
        seed: 0.42,
    }, performance.now() / 1000, { smoke: false });
    ctx.restore();
};

const isArrowKey = (key: string) => key === 'Left' || key === 'Right';

const keyWidthOf = (ctx: CanvasRenderingContext2D, key: string, size: number) => {
    const height = keyHeightOf(size);
    if (isArrowKey(key)) return height;
    ctx.font = `600 ${Math.round(size * 0.8)}px ${TEXT_FONT}`;
    return Math.max(height, ctx.measureText(key).width + size * 0.9);
};

/** A keycap: its face over a darker edge, so it looks pressed into a keyboard */
const drawKey = (ctx: CanvasRenderingContext2D, key: string, x: number, y: number, size: number) => {
    const height = keyHeightOf(size);
    const width = keyWidthOf(ctx, key, size);
    const top = y - height / 2;
    const edge = 3;

    ctx.fillStyle = '#0c0a09';
    ctx.beginPath();
    ctx.roundRect(x, top + edge, width, height - edge, 5);
    ctx.fill();

    const face = ctx.createLinearGradient(0, top, 0, top + height - edge);
    face.addColorStop(0, '#57534e');
    face.addColorStop(1, '#3f3a36');
    ctx.fillStyle = face;
    ctx.beginPath();
    ctx.roundRect(x, top, width, height - edge, 5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const centerX = x + width / 2;
    const centerY = top + (height - edge) / 2;
    ctx.fillStyle = '#fafaf9';
    if (isArrowKey(key)) {
        // An arrow: a shaft and a head, pointing its way
        const direction = key === 'Left' ? -1 : 1;
        const reach = size * 0.38;
        ctx.strokeStyle = '#fafaf9';
        ctx.lineWidth = Math.max(1.5, size * 0.13);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(centerX - reach * direction, centerY);
        ctx.lineTo(centerX + reach * direction, centerY);
        ctx.moveTo(centerX + reach * direction - size * 0.26 * direction, centerY - size * 0.26);
        ctx.lineTo(centerX + reach * direction, centerY);
        ctx.lineTo(centerX + reach * direction - size * 0.26 * direction, centerY + size * 0.26);
        ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        return;
    }
    ctx.font = `600 ${Math.round(size * 0.8)}px ${TEXT_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(key, centerX, centerY + 0.5);
};

/** A line of text with keycaps in it, centered on `centerX` */
const drawLineWithKeys = (ctx: CanvasRenderingContext2D, line: TextLine, centerX: number, y: number) => {
    const font = `${line.weight === 'bold' ? 600 : 400} ${line.size}px ${TEXT_FONT}`;
    const parts = partsOf(line.text);
    const keyGap = 4;
    const widths = parts.map((part, i) => {
        if (part.text !== undefined) {
            ctx.font = font;
            return ctx.measureText(part.text).width;
        }
        if (part.piece) return pieceWidthOf(part.piece, line.size);
        // Keys side by side ([Left][Right]) keep a little space between them
        const nextIsKey = parts[i + 1]?.key !== undefined;
        return keyWidthOf(ctx, part.key!, line.size) + (nextIsKey ? keyGap : 0);
    });
    let x = centerX - widths.reduce((sum, width) => sum + width, 0) / 2;
    parts.forEach((part, i) => {
        if (part.text !== undefined) {
            ctx.font = font;
            ctx.fillStyle = line.color;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(part.text, x, y);
        } else if (part.piece) {
            drawInlinePiece(ctx, part.piece, x, y, line.size);
        } else {
            drawKey(ctx, part.key!, x, y, line.size);
        }
        x += widths[i];
    });
};

/** `display`: in the title font; otherwise the text font, `bold` for its semibold. Keys in brackets. */
const drawCenteredText = (ctx: CanvasRenderingContext2D, lines: TextLine[]) => {
    ctx.fillStyle = 'rgba(12, 10, 9, 0.72)';
    ctx.fillRect(0, 0, W, H);
    const total = lines.reduce((sum, line) => sum + lineHeightOf(line), 0);
    // Under the machine, above the bucket
    let y = H / 2 - total / 2 + 42;
    lines.forEach((line) => {
        const height = lineHeightOf(line);
        const middle = y + height / 2 - line.size * 0.8;
        if (hasInline(line)) {
            drawLineWithKeys(ctx, line, W / 2, middle);
        } else {
            ctx.font = line.display ? `${line.size}px ${DISPLAY_FONT}` : `${line.weight === 'bold' ? 600 : 400} ${line.size}px ${TEXT_FONT}`;
            ctx.fillStyle = line.color;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(line.text, W / 2, middle);
        }
        y += height;
    });
};

const draw = (ctx: CanvasRenderingContext2D, game: Game) => {
    ctx.save();
    if (game.shake > 0) ctx.translate(random(-4, 4) * game.shake * 3, random(-4, 4) * game.shake * 3);

    const background = ctx.createLinearGradient(0, 0, 0, H);
    background.addColorStop(0, '#292524');
    background.addColorStop(1, '#0c0a09');
    ctx.fillStyle = background;
    ctx.fillRect(-10, -10, W + 20, H + 20);

    // Floor
    ctx.fillStyle = '#1c1917';
    ctx.fillRect(0, H - 12, W, 12);

    drawMachine(ctx, game);
    game.pieces.forEach((piece) => drawPopcorn(ctx, piece, game.time));
    drawBucket(ctx, game);

    game.crumbs.forEach((crumb) => {
        ctx.globalAlpha = Math.max(0, crumb.life * 2);
        ctx.fillStyle = crumb.color;
        ctx.fillRect(crumb.x - 2, crumb.y - 2, 4, 4);
    });
    ctx.globalAlpha = 1;

    game.floaters.forEach((floater) => drawFloater(ctx, floater));
    game.breaks.forEach((item) => drawComboBreak(ctx, item));
    ctx.globalAlpha = 1;
    ctx.restore();

    // Score, best and lives
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `24px ${DISPLAY_FONT}`;
    ctx.fillStyle = '#fafaf9';
    ctx.fillText(String(game.score), 16, 14);
    ctx.font = `500 13px ${TEXT_FONT}`;
    ctx.fillStyle = '#a8a29e';
    ctx.fillText(`Best: ${Math.max(game.best, game.score)}`, 16, 44);
    const multiplier = multiplierOf(game.combo);
    if (game.phase === 'playing' && multiplier > 1) {
        ctx.font = `600 14px ${TEXT_FONT}`;
        ctx.fillStyle = '#fbbf24';
        ctx.fillText(`x${multiplier} combo`, 16, 62);
    }
    for (let i = 0; i < LIVES; i++) drawHeart(ctx, W - 22 - i * 24, 26, 10, i < game.lives);

    if (game.phase === 'intro') {
        drawCenteredText(ctx, [
            { text: 'Popcorn Catch', size: 44, color: '#fde68a', display: true },
            { text: 'Catch the popcorn {popcorn}  Golden pieces {golden} are worth 5.', size: 15, color: '#e7e5e4' },
            { text: 'Burnt pieces {burnt} cost a life, unp{kernel}pped kernels break your combo.', size: 15, color: '#e7e5e4' },
            { text: '[Left] [Right] or the mouse to move  ·  [P] to pause  ·  [M] for sound', size: 13, color: '#a8a29e' },
            { text: 'Press [Space] or click to start', size: 17, color: '#fafaf9', weight: 'bold' },
        ]);
    } else if (game.phase === 'paused') {
        drawCenteredText(ctx, [
            { text: 'Paused', size: 38, color: '#fafaf9', display: true },
            { text: 'Press [Space] or click to keep playing', size: 15, color: '#d6d3d1' },
        ]);
    } else if (game.phase === 'over') {
        drawCenteredText(ctx, [
            { text: 'Game over', size: 42, color: '#fca5a5', display: true },
            { text: `Score: ${game.score}`, size: 24, color: '#fafaf9', display: true },
            { text: game.isNewBest ? 'New best score!' : `Best: ${game.best}`, size: 15, color: game.isNewBest ? '#fbbf24' : '#a8a29e' },
            { text: 'Press [Space] or click to play again', size: 16, color: '#fafaf9' },
        ]);
    }
};

interface PopcornCatchProps {
    /** Paused from outside (the movie is ready): the game waits under that message */
    paused?: boolean;
}

// The game in progress when it was closed: opened again (the movie buffers again), it goes on
let savedGame: Game | null = null;
const PopcornCatch = ({ paused = false }: PopcornCatchProps) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const gameRef = useRef<Game>(savedGame ?? newGame(readBest(), 'intro'));

    useEffect(() => () => {
        const game = gameRef.current;
        game.left = false;
        game.right = false;
        game.pointerX = null;
        if (game.phase === 'playing') game.phase = 'paused';
        savedGame = game.phase === 'over' ? null : game;
        suspendPopcornAudio();
    }, []);

    const pausedRef = useRef(paused);
    pausedRef.current = paused;
    useEffect(() => {
        if (paused && gameRef.current.phase === 'playing') gameRef.current.phase = 'paused';
    }, [paused]);

    // Start, keep playing after a pause, or play again
    const advanceRef = useRef(() => {});
    advanceRef.current = () => {
        if (pausedRef.current) return;
        const game = gameRef.current;
        if (game.phase === 'intro' || game.phase === 'paused') {
            game.phase = 'playing';
            sounds.start();
        } else if (game.phase === 'over') {
            gameRef.current = newGame(game.best, 'playing');
            gameRef.current.bucketX = game.bucketX;
            sounds.start();
        }
    };

    // The dialog's pause button: the same as P while playing, the same as Space otherwise
    useEffect(() => {
        publishPopcornPhase(gameRef.current.phase);
        setPopcornPauseHandler(() => {
            const game = gameRef.current;
            if (game.phase === 'playing') game.phase = 'paused';
            else advanceRef.current();
            publishPopcornPhase(gameRef.current.phase);
        });
        return () => setPopcornPauseHandler(null);
    }, []);

    // Drawing on a canvas doesn't load a font: asked for here, they show from the next frame on
    useEffect(() => {
        [`24px ${DISPLAY_FONT}`, `400 15px ${TEXT_FONT}`, `500 13px ${TEXT_FONT}`, `600 15px ${TEXT_FONT}`]
            .forEach((font) => document.fonts.load(font).catch(() => {}));
    }, []);

    // The loop: drawn at the screen's rate, sized for its pixel density
    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;

        let frame = 0;
        let last = performance.now();
        const tick = (now: number) => {
            const dt = Math.min(0.05, (now - last) / 1000);
            last = now;
            const ratio = window.devicePixelRatio || 1;
            const width = Math.round(canvas.clientWidth * ratio);
            const height = Math.round(canvas.clientHeight * ratio);
            if (canvas.width !== width || canvas.height !== height) {
                canvas.width = width;
                canvas.height = height;
            }
            ctx.setTransform(width / W, 0, 0, height / H, 0, 0);
            update(gameRef.current, dt);
            draw(ctx, gameRef.current);
            publishPopcornPhase(gameRef.current.phase);
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, []);

    // Keys. Taken before the page sees them: the player's own shortcuts (space, arrows) stay quiet
    useEffect(() => {
        const handleKey = (event: KeyboardEvent) => {
            // Under the "movie is ready" message, the keys are for its buttons
            if (pausedRef.current) return;
            const game = gameRef.current;
            const down = event.type === 'keydown';
            let handled = true;
            switch (event.key) {
                case 'ArrowLeft':
                case 'a':
                case 'A':
                    game.left = down;
                    break;
                case 'ArrowRight':
                case 'd':
                case 'D':
                    game.right = down;
                    break;
                case ' ':
                case 'Enter':
                    if (down && !event.repeat) advanceRef.current();
                    break;
                case 'p':
                case 'P':
                    if (down && !event.repeat) {
                        if (game.phase === 'playing') game.phase = 'paused';
                        else if (game.phase === 'paused') advanceRef.current();
                    }
                    break;
                case 'm':
                case 'M':
                    if (down && !event.repeat) togglePopcornMuted();
                    break;
                case 'ArrowUp':
                case 'ArrowDown':
                    break;
                default:
                    handled = false;
            }
            if (handled) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        };
        window.addEventListener('keydown', handleKey, true);
        window.addEventListener('keyup', handleKey, true);
        return () => {
            window.removeEventListener('keydown', handleKey, true);
            window.removeEventListener('keyup', handleKey, true);
        };
    }, []);

    // Paused when the window loses focus
    useEffect(() => {
        const pause = () => {
            const game = gameRef.current;
            game.left = false;
            game.right = false;
            if (game.phase === 'playing') game.phase = 'paused';
        };
        const handleVisibility = () => {
            if (document.hidden) pause();
        };
        window.addEventListener('blur', pause);
        document.addEventListener('visibilitychange', handleVisibility);
        return () => {
            window.removeEventListener('blur', pause);
            document.removeEventListener('visibilitychange', handleVisibility);
        };
    }, []);

    const pointerToGame = (clientX: number) => {
        const canvas = canvasRef.current;
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        return ((clientX - rect.left) / rect.width) * W;
    };

    // The mouse is followed anywhere in the window, not only over the game: past an edge, the
    // bucket stays at that edge instead of stopping where the pointer left the game
    useEffect(() => {
        const handleMove = (event: PointerEvent) => {
            gameRef.current.pointerX = pointerToGame(event.clientX);
        };
        window.addEventListener('pointermove', handleMove);
        return () => window.removeEventListener('pointermove', handleMove);
    }, []);

    return (
        <canvas
            ref={canvasRef}
            role='img'
            aria-label='Popcorn Catch. Move the bucket with the arrow keys or the mouse to catch popcorn. Press Space to start, P to pause.'
            onPointerDown={(event) => {
                gameRef.current.pointerX = pointerToGame(event.clientX);
                advanceRef.current();
            }}
            className='block aspect-[640/420] w-full touch-none select-none rounded-md'
        />
    );
};

export default PopcornCatch;
