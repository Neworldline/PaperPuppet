import { isKeyframeMap, resolveFrames, evaluateAxis, progressOf, clipDuration, channelsToTransform } from './animation-engine.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = (p) => p * p * (3 - 2 * p);

function cueOf(def, phase) {
	if (!def) return null;
	const raw = def[phase === 'start' ? 'onStart' : 'onStop'];
	const empty = { emotion: undefined, lines: undefined, restore: undefined };
	if (raw == null) return empty;
	if (typeof raw !== 'object' || Array.isArray(raw)) return empty;
	return { emotion: raw.emotion, lines: raw.lines, restore: raw.restore };
}

export class ActionEngine {
	constructor({ actions, clips, play, ctx }) {
		this.clips = clips || {};
		this.ctx = ctx || {};
		this.instances = new Map();
		this.queue = [];
		this.introQueue = []; 
		this.introIndex = 0;
		this.armed = null;
		this._cueStates = new Map();
		this.dragName = null;
		this.dragState = null;

		const rawEmit = typeof this.ctx.emit === 'function' ? this.ctx.emit.bind(this.ctx) : null;
		this.ctx.emit = (phase, name, extra = {}) => {
			if (phase === 'start' || phase === 'end') {
				this._performCue(this.getDef(name), phase, this._cueState(name));
			}
			rawEmit?.(phase, name, extra);
		};
		this.emit = this.ctx.emit;

		
		const defs = Object.create(null);
		for (const [name, raw] of Object.entries(actions || {})) {
			if (!raw || typeof raw !== 'object') continue;
			if (raw.animation != null && !this.clips[raw.animation]) continue;
			if (raw.drag) {
				const ids = Array.isArray(raw.drag.animations) ? raw.drag.animations : [];
				raw.drag.animations = ids.filter((id) => this.clips[id]);
				if (!raw.drag.animations.length) continue;
			} else if (raw.animation == null) {
				continue;
			}
			defs[name] = raw;
		}
		this.defs = defs;

		this._autoplayIds = Array.isArray(play) ? [...play] : [];
	}

	startAutoplay() {
		for (const clipId of this._autoplayIds) {
			const prefix = `autoplay:${clipId}`;
			if (!this.instances.has(prefix)) this._makeInstance(clipId, prefix, 'loop', {});
		}
		return this;
	}

	getDef(name) { return this.defs[name] || null; }
	list() { return Object.entries(this.defs).map(([name, def]) => ({ name, def })); }
	buttons() { return this.list().filter(({ def }) => def.ui?.button); }
	dragDefs() { return this.list().filter(({ def }) => !!def.drag); }

	_cueState(name) {
		return this.instances.get(`action:${name}`)
			|| this._cueStates.get(name)
			|| (this.dragState?.name === name ? this.dragState : null);
	}

	_performCue(def, phase, state) {
		const cue = cueOf(def, phase);
		if (!cue) return;
		const label = phase === 'start' ? 'onStart' : 'onStop';
		if (phase === 'end' && state && state.startExpression != null
				&& (state.forceRestore || cue.restore !== false)) {
			try { this.ctx.setExpression?.(state.startExpression); }
			catch (err) { console.warn(`[SOPP] ${label}.restore 失败：`, err.message); }
		}
		if (cue.emotion != null) {
			try { this.ctx.setExpression?.(cue.emotion); }
			catch (err) { console.warn(`[SOPP] ${label}.emotion 应用失败：`, err.message); }
		}
		if (cue.lines != null) {
			try { this.ctx.say?.(cue.lines, { phase }); }
			catch (err) { console.warn(`[SOPP] ${label}.lines 派发失败：`, err.message); }
		}
	}

	_makeInstance(clipId, prefix, mode, opts = {}) {
		const clip = this.clips[clipId];
		if (!clip || !isKeyframeMap(clip.keyframes)) return null;
		const tracks = [];
		for (const [key, frames] of Object.entries(clip.keyframes)) {
			const target = this.ctx.resolveTarget(key);
			if (!target || !Array.isArray(frames) || !frames.length) continue;
			const [bx, by] = this.ctx.baseOf(target);
			tracks.push({
				target,
				list: resolveFrames(frames, bx, by),
				center: this.ctx.centerOf(target, clip)
			});
		}
		if (!tracks.length) return null;
		const inst = {
			key: prefix, prefix, clipId, clip, mode, tracks,
			kind: opts.kind || mode,
			name: opts.name || null,
			def: opts.def || null,
			startAt: opts.startAt ?? this.ctx.now?.() ?? 0,
			duration: clipDuration(clip),
			input: opts.input || null,
			frozen: null, releaseAt: 0, releaseMs: 0,
			phase: 'running',
			startExpression: opts.startExpression ?? null,
			forceRestore: false,
			endHandled: false,
			lastProgress: 0
		};
		this.instances.set(prefix, inst);
		return inst;
	}

	_writeInstance(inst, progress) {
		inst.lastProgress = progress;
		const easing = inst.clip.timing?.easing;
		for (const tr of inst.tracks) {
			const v = evaluateAxis(tr.list, progress, easing);
			this.ctx.writeSegment(`${inst.prefix}:${tr.target}`, tr.target,
				channelsToTransform(v, tr.center));
		}
		return progress;
	}

	_removeInstance(inst, { keepSegments = false } = {}) {
		if (!keepSegments) this.ctx.removeSegments(inst.prefix);
		this.instances.delete(inst.key);
	}

	update(t) {
		for (const inst of [...this.instances.values()]) {
			if (inst.phase === 'releasing') {
				const p = clamp((t - inst.releaseAt) / (inst.releaseMs || 1), 0, 1);
				this._writeInstance(inst, inst.frozen * (1 - smooth(p)));
				if (p >= 1) this._removeInstance(inst);
				continue;
			}
			let p;
			if (inst.mode === 'frozen') p = inst.frozen ?? 0;
			else if (inst.mode === 'input') {
				p = progressOf({ ...inst.clip.timing, mode: 'input' }, { input: inst.input });
			} else if (inst.mode === 'once') {
				p = progressOf({ ...inst.clip.timing, mode: 'once' }, { t, startAt: inst.startAt });
			} else {
				p = progressOf(inst.clip.timing, { t });
			}
			this._writeInstance(inst, p);

			if (inst.mode === 'once' && t - inst.startAt >= inst.duration) {
				this._finishOneShot(inst, t);
				continue;
			}
		}

		if (this.dragState) {
			const every = this.dragState.def.drag.emitMoveMs ?? 150;
			if (this.dragState.lastMoveEmitAt === undefined
					|| t - this.dragState.lastMoveEmitAt >= every) {
				this.dragState.lastMoveEmitAt = t;
				this.emit('move', this.dragState.name, { input: { ...this.dragState.input } });
			}
		}
		this._drainQueue(t);
		this._drainIntro(t);
	}

	_finishOneShot(inst, t) {
		if (inst.kind === 'action') {
			this._endAction(inst, t, 'complete');
		} else if (inst.kind === 'intro') {
			this._removeInstance(inst);
			this._drainIntro(t);
		} else {
			this._removeInstance(inst);
		}
	}

	_endAction(inst, t, reason) {
		this._cueStates.set(inst.name, inst);
		this._removeInstance(inst);
		this.emit('end', inst.name, { reason });
		this._cueStates.delete(inst.name);
		this._drainQueue(t);
	}

	_hasExclusive() {
		for (const inst of this.instances.values()) {
			if (inst.kind === 'action' && inst.def?.exclusive !== false) return true;
		}
		return false;
	}

	play(name, t) {
		const def = this.getDef(name);
		if (!def || def.drag) return false;
		const at = t ?? this.ctx.now?.() ?? 0;
		if (def.exclusive !== false && this._hasExclusive()) {
			this.queue.push({ name, t: at });
			return true;
		}
		return this._startAction(name, at);
	}

	_startAction(name, t) {
		const def = this.getDef(name);
		if (!def) return false;
		const inst = this._makeInstance(def.animation, `action:${name}`, 'once', {
			kind: 'action', name, def, startAt: t,
			startExpression: this.ctx.getExpression?.()
		});
		if (!inst) return false;
		this._writeInstance(inst, 0);
		this.emit('start', name, { targets: inst.tracks.map((tr) => tr.target) });
		return true;
	}

	_drainQueue(t) {
		while (this.queue.length && !this._hasExclusive()) {
			const next = this.queue.shift();
			if (next && !this._startAction(next.name, t)) continue;
			break;
		}
	}

	playIntro(ids) {
		this.introQueue = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [];
		this._drainIntro(this.ctx.now?.() ?? 0);
		return this.introQueue.length;
	}

	_drainIntro(t) {
		if (this.introQueue.length === 0) return;
		if ([...this.instances.values()].some((i) => i.kind === 'intro')) return;
		const clipId = this.introQueue.shift();
		const inst = this._makeInstance(clipId, `intro:${this.introIndex++}`, 'once', {
			kind: 'intro', startAt: t
		});
		if (inst) this._writeInstance(inst, 0);
		else this._drainIntro(t);
	}

	end(name, opts = {}) {
		if (this.dragName === name) {
			this._endDrag(opts.t ?? this.ctx.now?.() ?? 0, 'release');
			return true;
		}
		const inst = this.instances.get(`action:${name}`);
		const t = opts.t ?? this.ctx.now?.() ?? 0;
		if (inst) {
			this._endAction(inst, t, 'stop');
			return true;
		}
		const i = this.queue.findIndex((q) => q.name === name);
		if (i >= 0) { this.queue.splice(i, 1); return true; }
		return false;
	}

	_matchTrigger(hit, tr) {
		if (!tr) return false;
		if (tr.regions?.length && hit.region && tr.regions.includes(hit.region)) return true;
		if (tr.layers?.length && hit.layerIds?.some((id) => tr.layers.includes(id))) return true;
		if (tr.parts?.length && hit.partHrefs?.some((h) => tr.parts.includes(h))) return true;
		return false;
	}

	resolveDragTarget(hit) {
		return this.dragDefs().find(({ def }) => this._matchTrigger(hit, def.drag.trigger)) || null;
	}

	resolveOneShot(hit) {
		return this.list().find(({ def }) =>
			!def.drag && this._matchTrigger(hit, def.trigger)) || null;
	}

	pointerDown(hit, point, t) {
		const found = this.resolveDragTarget(hit);
		if (!found) return false;
		this.armed = { ...found, start: { ...point }, last: { ...point }, path: 0, t };
		return true;
	}

	pointerMove(point, t) {
		if (this.armed) {
			const tr = this.armed.def.drag.trigger || {};
			const dist = Math.hypot(point.x - this.armed.start.x, point.y - this.armed.start.y);
			this.armed.path += Math.hypot(point.x - this.armed.last.x, point.y - this.armed.last.y);
			this.armed.last = { ...point };
			if (dist >= (tr.startThresholdPx ?? 6)) {
				const { name, def, start, path } = this.armed;
				this.armed = null;
				this._beginDrag(name, def, { t, startX: start.x, startY: start.y, path });
				this._updateDragInput(point, t);
				return 'started';
			}
			return 'armed';
		}
		if (this.dragName) {
			this._updateDragInput(point, t);
			return 'moving';
		}
		return null;
	}

	pointerUp(t) {
		if (this.dragName) { this._endDrag(t, 'release'); return 'ended'; }
		if (this.armed) { this.armed = null; return 'tap'; }
		return null;
	}

	pointerCancel(t) {
		if (this.dragName) { this._endDrag(t, 'cancel'); return 'ended'; }
		this.armed = null;
		return null;
	}

	_beginDrag(name, def, { t, startX, startY, path }) {
		const input = { press: 0, dx: 0, dy: 0, travel: 0, wave: 0, t };
		this.dragState = {
			name, def, input, startX, startY, lastX: startX, lastY: startY, path, t,
			startExpression: this.ctx.getExpression?.() ?? null,
			forceRestore: false, endHandled: false
		};
		this.dragName = name;
		for (const clipId of def.drag.animations) {
			this._makeInstance(clipId, `input:${name}:${clipId}`, 'input', {
				kind: 'input', name, input
			});
		}
		this._updateDragInput({ x: startX, y: startY }, t);
		this.emit('start', name, { targets: this._dragInsts().flatMap((i) => i.tracks.map((tr) => tr.target)) });
	}

	_dragInsts() {
		return [...this.instances.values()].filter((i) => i.kind === 'input' && i.name === this.dragName);
	}

	_updateDragInput(point, t) {
		const st = this.dragState;
		if (!st) return;
		const rect = this.ctx.rect?.() || { left: 0, top: 0, width: 400, height: 600 };
		const cfg = st.def.drag.input || {};
		const refW = cfg.referencePx || rect.width || 400;
		const refH = cfg.referencePx || rect.height || 600;
		const travelPx = cfg.travelPx || 160;
		const period = cfg.wavePeriodMs || 900;
		st.path += Math.hypot(point.x - st.lastX, point.y - st.lastY);
		st.lastX = point.x;
		st.lastY = point.y;
		Object.assign(st.input, {
			press: 1,
			dx: clamp((point.x - st.startX) / (refW || 400), -1, 1),
			dy: clamp((point.y - st.startY) / (refH || 600), -1, 1),
			travel: clamp(st.path / travelPx, 0, 1),
			wave: Math.sin(2 * Math.PI * (t / period)),
			t
		});
	}

	_endDrag(t, reason) {
		const st = this.dragState;
		if (!st) return;
		st.endHandled = true;
		if (reason === 'cancel') st.forceRestore = true;
		const hold = reason === 'release' && st.def.drag.holdOnRelease === true;
		const releaseMs = Number(st.def.drag.releaseMs) || 0;
		const insts = this._dragInsts();
		for (const inst of insts) {
			const from = inst.prefix;
			if (hold || (reason === 'release' && releaseMs > 0)) {
				const to = from.replace(/^input:/, hold ? 'hold:' : 'release:');
				this.ctx.renameSegments(from, to);
				inst.prefix = to;
				inst.key = to;
				this.instances.delete(from);
				this.instances.set(to, inst);
				inst.frozen = inst.lastProgress;
				if (hold) {
					inst.mode = 'frozen';
					this.instances.delete(to);
				} else {
					inst.phase = 'releasing';
					inst.releaseAt = t;
					inst.releaseMs = releaseMs;
				}
			} else {
				this._removeInstance(inst);
			}
		}
		this.emit('end', st.name, { reason });
		this.dragName = null;
		this.dragState = null;
		this._drainQueue(t);
	}

	cancelAll() {
		this.queue.length = 0;
		this.introQueue.length = 0;
		for (const inst of [...this.instances.values()]) {
			if (inst.kind === 'loop') continue; 
			this._removeInstance(inst);
		}
		this.armed = null;
		this._cueStates.clear();
		this.dragName = null;
		this.dragState = null;
	}

	isPlaying(name) {
		return this.instances.has(`action:${name}`) || this.dragName === name;
	}
	isActive(name) { return this.isPlaying(name); }
	activeNames() { return [...this.instances.keys()]; }
	queuedNames() { return this.queue.map((q) => q.name); }
}