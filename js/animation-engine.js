const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const f = (v) => Number(v || 0).toFixed(3);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = (p) => p * p * (3 - 2 * p);

export function isKeyframeMap(v) {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function axisEnd(frames) {
	if (!Array.isArray(frames)) return 0;
	let last = 0;
	for (const fr of frames) {
		if (fr && typeof fr === 'object' && Number.isFinite(Number(fr.at))) {
			last = Math.max(last, Number(fr.at));
		}
	}
	return last;
}

export function resolveFrames(frames, baseX = 0, baseY = 0) {
	if (!Array.isArray(frames) || !frames.length) return [];
	const list = frames
		.filter((fr) => fr && typeof fr === 'object' && Number.isFinite(Number(fr.at)))
		.map((fr) => ({ at: Number(fr.at), fr }))
		.sort((a, b) => a.at - b.at);
	let ax = baseX, ay = baseY;
	return list.map(({ at, fr }) => {
		const pair = (v) => Array.isArray(v) && v.length >= 2;
		if (pair(fr.location)) {
			ax = Number(fr.location[0]) || 0;
			ay = Number(fr.location[1]) || 0;
		} else if (pair(fr.relative_position)) {
			ax = baseX + (Number(fr.relative_position[0]) || 0);
			ay = baseY + (Number(fr.relative_position[1]) || 0);
		} else if (pair(fr.move)) {
			ax += Number(fr.move[0]) || 0;
			ay += Number(fr.move[1]) || 0;
		}
		let sx = 1, sy = 1;
		const sc = fr.scale;
		if (Array.isArray(sc) && sc.length >= 2) { sx = Number(sc[0]) || 0; sy = Number(sc[1]) || 0; }
		else if (sc !== undefined && sc !== null && Number.isFinite(Number(sc))) { sx = sy = Number(sc); }
		if (fr.scaleX !== undefined) sx = Number(fr.scaleX) || 0;
		if (fr.scaleY !== undefined) sy = Number(fr.scaleY) || 0;
		const flip = fr.flip;
		let fx = 0, fy = 0;
		if (flip === 'x' || flip === 'X') fx = 1;
		else if (flip === 'y' || flip === 'Y') fy = 1;
		else if (flip === 'xy' || flip === 'yx' || flip === 'both' || flip === true) { fx = 1; fy = 1; }
		else if (Array.isArray(flip) && flip.length >= 2) { fx = Number(flip[0]) || 0; fy = Number(flip[1]) || 0; }
		if (fr.flipX !== undefined) fx = Number(fr.flipX) || 0;
		if (fr.flipY !== undefined) fy = Number(fr.flipY) || 0;
		return { at, v: {
			translationX: ax - baseX, translationY: ay - baseY,
			rotation: Number(fr.rotation) || 0,
			scaleX: sx, scaleY: sy, flipX: fx, flipY: fy
		} };
	});
}

export function evaluateAxis(list, progress, easing) {
	if (!Array.isArray(list) || !list.length) return null;
	const first = list[0], last = list[list.length - 1];
	if (progress <= first.at) return { ...first.v };
	if (progress >= last.at) return { ...last.v };
	for (let i = 1; i < list.length; i++) {
		const a = list[i - 1], b = list[i];
		if (progress > b.at) continue;
		const span = b.at - a.at;
		let k = span > 0 ? (progress - a.at) / span : 1;
		if (easing === 'smooth') k = smooth(k);
		const out = {};
		for (const ch of Object.keys(a.v)) out[ch] = a.v[ch] + (b.v[ch] - a.v[ch]) * k;
		return out;
	}
	return { ...last.v };
}

export function progressOf(timing = {}, src = {}) {
	const t = num(src.t);
	const mode = timing.mode || 'loop';
	if (mode === 'frozen') return num(src.frozen);
	if (mode === 'input') {
		let p = num(src.input?.[timing.from || 'dx']) * num(timing.scale, 1);
		if (Array.isArray(timing.clamp) && timing.clamp.length >= 2) {
			p = clamp(p, num(timing.clamp[0], -1), num(timing.clamp[1], 1));
		}
		return p;
	}
	if (mode === 'once') {
		const dur = num(timing.durationMs, 1000) || 1000;
		const elapsed = t - num(src.startAt);
		return clamp(elapsed / dur, 0, 1);
	}
	const period = num(timing.periodMs, 1000) || 1000;
	const cycle = t / period + num(timing.phase);
	const saw = ((cycle % 1) + 1) % 1;
	switch (timing.wave) {
		case 'triangle': return 1 - Math.abs(2 * saw - 1);
		case 'saw':
		case 'linear': return saw;
		case 'cosine':
		default: return 0.5 - 0.5 * Math.cos(2 * Math.PI * cycle);
	}
}

export function clipDuration(clip) {
	const tm = clip?.timing || {};
	if (tm.mode === 'once') return num(tm.durationMs, 1000) || 1000;
	return num(tm.periodMs, 1000) || 1000;
}

export function channelsToTransform(v, center = [0, 0]) {
	if (!v) return '';
	const tx = num(v.translationX), ty = num(v.translationY);
	const rot = num(v.rotation);
	const sx = num(v.scaleX, 1) * (num(v.flipX) >= 0.5 ? -1 : 1);
	const sy = num(v.scaleY, 1) * (num(v.flipY) >= 0.5 ? -1 : 1);
	const [px, py] = Array.isArray(center) ? center : [0, 0];
	const parts = [];
	if (tx || ty) parts.push(`translate(${f(tx)}, ${f(ty)})`);
	if (rot || sx !== 1 || sy !== 1) {
		if (px || py) parts.push(`translate(${f(px)}, ${f(py)})`);
		if (rot) parts.push(`rotate(${f(rot)})`);
		if (sx !== 1 || sy !== 1) parts.push(`scale(${f(sx)}, ${f(sy)})`);
		if (px || py) parts.push(`translate(${f(-px)}, ${f(-py)})`);
	}
	return parts.join(' ');
}