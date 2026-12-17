import { createAssetSource } from './asset-source.js';
import { ActionEngine } from './action-engine.js';
import { Skeleton } from './skeleton.js';
import { SegmentStore } from './segment-store.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

//-- “sopp_”前缀用于避免 DOM 撞车
export const SOPP_DOM = Object.freeze({
	stage: 'sopp_stage',
	app: 'sopp_app',
	actionButtons: 'sopp_action_buttons',
	scheduleOverlay: 'sopp_schedule_overlay',
	stylesheet: 'sopp_styles',
	clipPath: 'sopp_paper_clip',
	layer: 'sopp_layer',
	figure: 'sopp_figure',
	actionButton: 'sopp_action_btn',
	tooltipError: 'sopp_tooltip_error'
});

function pickGazeNumbers(cfg) {
	const out = {};
	for (const k of ['maxX', 'maxY', 'ease', 'deadzonePx', 'eyeCenterY']) {
		if (typeof cfg?.[k] === 'number' && Number.isFinite(cfg[k])) out[k] = cfg[k];
	}
	return out;
}

const EXPRESSION_META_KEYS = new Set(['$label', '$comment']);

//-- 请留下，用于接招（非 boolean 输入转换）
function expressionBool(v) {
	if (v === true || v === false) return v;
	if (v === null) return false;
	if (typeof v === 'string') {
		const s = v.toLowerCase();
		if (['show', 'on', 'visible', 'true', '1'].includes(s)) return true;
		if (['hide', 'off', 'hidden', 'false', '0'].includes(s)) return false;
	}
	return undefined;
}

function expressionLayerIndex(image, layout) {
	const bindings = layout?.bindings || {};
	const list = (image?.layers || []).map((l) => {
		const b = bindings[l.id] || {};
		const variants = (b.variants && typeof b.variants === 'object') ? b.variants : null;
		const def = b.default || (variants ? Object.keys(variants)[0] : null);
		return {
			id: l.id,
			label: l.label || l.id,
			part: l.part || (variants && def ? variants[def] : null),
			variants: variants && typeof variants === 'object' ? Object.keys(variants) : [],
			visible: l.visible !== false && b.visible !== false
		};
	});
	return { list };
}

function expressionResolveKey(idx, key) {
	const byId = idx.list.find((l) => l.id === key);
	if (byId) return byId;
	if (typeof key === 'string' && key.startsWith('#')) {
		const byPart = idx.list.find((l) => l.part === key);
		if (byPart) return byPart;
	}
	return idx.list.find((l) => l.label === key) || null;
}

function expressionPut(store, layer, patch) {
	const cur = store.get(layer.id) || {};
	if (patch.visible !== undefined) cur.visible = patch.visible;
	if (patch.variant !== undefined) {
		if (layer.variants.includes(patch.variant)) {
			cur.variant = patch.variant;
			delete cur.href;
		}
	}
	if (patch.href !== undefined) {
		cur.href = patch.href;
		delete cur.variant;
	}
	store.set(layer.id, cur);
}

function expressionSerialize(store) {
	const out = {};
	for (const [id, c] of store) {
		const hasMain = c.variant !== undefined || c.href !== undefined;
		if (hasMain && c.visible !== undefined) {
			out[id] = {
				...(c.variant !== undefined ? { variant: c.variant } : { href: c.href }),
				visible: c.visible
			};
		} else if (c.variant !== undefined) out[id] = c.variant;
		else if (c.href !== undefined) out[id] = c.href;
		else if (c.visible !== undefined) out[id] = c.visible;
	}
	return out;
}

function validateExpressionMap(raw, idx) {
	const store = new Map();
	let modeValue;
	for (const [key, value] of Object.entries(raw || {})) {
		if (key === 'mode') { modeValue = value; continue; }
		const layer = expressionResolveKey(idx, key);
		if (!layer) continue;
		let main = value;
		let visible;
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			main = 'value' in value ? value.value
				: ('variant' in value ? value.variant : ('href' in value ? value.href : value.visible));
			if ('visible' in value && (('value' in value) || ('variant' in value) || ('href' in value))) {
				visible = expressionBool(value.visible);
			}
			if ('keep' in value || 'release' in value) {
				expressionPut(store, layer, { visible });
				store.set(layer.id, { ...(store.get(layer.id) || {}), passthrough: value });
				continue;
			}
		}
		const bool = expressionBool(main);
		if (bool !== undefined) { expressionPut(store, layer, { visible: visible ?? bool }); continue; }
		if (typeof main === 'string' && main.startsWith('#')) {
			expressionPut(store, layer, { href: main, visible });
			continue;
		}
		if (typeof main === 'string') { expressionPut(store, layer, { variant: main, visible }); continue; }
	}
	const out = expressionSerialize(store);
	for (const [id, c] of store) if (c.passthrough) out[id] = c.passthrough;
	if (modeValue !== undefined) out.mode = modeValue;
	return out;
}

export function normalizeExpressionSpecs(animations, image, layout) {
	const idx = expressionLayerIndex(image, layout);
	const specs = animations?.expressions || {};
	const presets = Object.create(null);
	for (const [name, spec] of Object.entries(specs)) {
		let label = name, comment = null, raw = {};
		if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
			label = spec.$label || name;
			comment = spec.$comment || null;
			for (const [k, v] of Object.entries(spec)) {
				if (EXPRESSION_META_KEYS.has(k)) continue;
				raw[k] = v;
			}
		}
		presets[name] = { label, comment: comment || null, map: validateExpressionMap(raw, idx) };
	}
	return { presets, warnings: [] };
}

export function normalizeHitRegions(layout, canvas) {
	const list = Array.isArray(layout?.hitRegions) ? layout.hitRegions : [];
	const W = Number(canvas?.width) || 400;
	const H = Number(canvas?.height) || 600;
	return list.filter((h) => h && h.id && h.region).map((h) => {
		const place = Array.isArray(h.place) && h.place.length === 4
			? h.place.map(Number)
			: [0, 0, W, H];
		return {
			id: String(h.id),
			label: h.label || `点击区（${h.region}）`,
			part: h.part || `#${h.id}`,
			hit: String(h.region),
			anchor: Array.isArray(h.anchor) ? [...h.anchor]
				: [place[0] + place[2] / 2, place[1] + place[3] / 2],
			transform: h.transform || '',
			place,
			virtualHit: true,
			hitLayers: Array.isArray(h.layers) ? h.layers.map(String) : [],
			hitParts: Array.isArray(h.parts) ? h.parts.map(String) : []
		};
	});
}

export function normalizeBlinkSpec(animations, image, layout) {
	const spec = animations?.blink || {};
	const warnings = [];
	const layers = image?.layers || [];
	const bindings = layout?.bindings || {};
	const resolve = (key) => {
		if (typeof key !== 'string') return null;
		const byId = layers.find((l) => l.id === key);
		if (byId) return byId.id;
		const hit = layers.find((l) => l.label === key || l.part === key
			|| bindings[l.id]?.part === key
			|| (l.variants && Object.values(l.variants).includes(key))
			|| (bindings[l.id]?.variants && Object.values(bindings[l.id].variants).includes(key)));
		return hit ? hit.id : null;
	};

	const DEFAULTS = {
		intervalMs: 3000, closeMs: 130, doubleBlinkChance: 0,
		doubleBlinkGapMs: 190, phaseMs: 0
	};
	const mergeTiming = (extra) => ({ ...DEFAULTS, ...(spec.timing || {}), ...(extra || {}) });

	const eyes = new Map();
	for (const [id, cfg] of Object.entries(spec.eyes || {})) {
		eyes.set(id, {
			id, label: cfg?.$label || id,
			open: new Set(), closed: new Set(),
			timing: mergeTiming(cfg?.timing)
		});
	}

	const elements = [];
	const owned = new Map();
	for (const raw of (Array.isArray(spec.elements) ? spec.elements : [])) {
		const id = resolve(raw?.id);
		if (!id) { warnings.push(`眨眼花名册：找不到元素「${raw?.id}」。已跳过。`); continue; }
		const eye = raw?.eye ?? (eyes.size === 1 ? [...eyes.keys()][0] : undefined);
		if (!eye || !eyes.has(eye)) {
			warnings.push(`眨眼花名册：元素「${id}」的眼别「${eye}」不在 eyes 表里，已跳过。`);
			continue;
		}
		if (owned.has(id)) {
			warnings.push(`眨眼花名册：元素「${id}」重复，以先出现的「${owned.get(id)}」为准。`);
			continue;
		}
		owned.set(id, eye);
		elements.push({ id, eye });
	}

	for (const [eyeId, g] of eyes) {
		for (const state of ['open', 'closed']) {
			const list = spec.eyes[eyeId]?.[state];
			if (!Array.isArray(list)) { warnings.push(`眨眼组「${eyeId}」的 ${state} 名单应当为数组。`); continue; }
			for (const key of list) {
				const id = resolve(key);
				if (!id) { warnings.push(`眨眼组「${eyeId}」的 ${state} 名单：找不到元素「${key}」。已忽略。`); continue; }
				if (owned.get(id) !== eyeId) {
					warnings.push(`眨眼组「${eyeId}」的 ${state} 名单：元素「${id}」不属本组。已忽略。`);
					continue;
				}
				g[state].add(id);
			}
		}
	}

	let pattern = null;
	const p = spec.pattern;
	if (p && Number(p.loopMs) > 0 && Array.isArray(p.steps)) {
		pattern = {
			loopMs: Number(p.loopMs),
			steps: p.steps.filter((x) => Number.isFinite(Number(x?.at)) && x?.states)
				.map((x) => ({ at: Number(x.at), states: x.states }))
				.sort((a, b) => a.at - b.at)
		};
		if (!pattern.steps.length) { warnings.push('眨眼 pattern.steps 为空。已忽略。'); pattern = null; }
	}

	return {
		enabled: spec.enabled !== false && eyes.size > 0,
		timing: mergeTiming(),
		elements, eyes, pattern, warnings
	};
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class CharacterModel {
	constructor({ stage, svgText, flatText, layout, assetBase, image, animations, gazeSpec, gazeConfig, actionsSpec, skeletonSpec, appConfig }) {
		this.stage = stage;
		this.svgText = svgText;
		this.flatText = flatText;
		this.layout = layout;
		this.assetBase = assetBase;
		this.image = image;
		this.animations = animations;
		this.appConfig = appConfig || {};
		this._ignoreMouse = !!this.appConfig.ignore_mouse;
		const rawCanvas = image.canvas || {};
		const cw = Number(rawCanvas.width) || 400;
		const ch = Number(rawCanvas.height) || 600;
		this.canvas = { ...rawCanvas, width: cw, height: ch, viewBox: rawCanvas.viewBox || `0 0 ${cw} ${ch}` };
		image.canvas = this.canvas;
		this.gazeSpec = gazeSpec || null;
		this.gazeConfig = gazeConfig || {};
		this.actionsSpec = actionsSpec || { $schema: 'SOPP/actions@1', actions: {} };
		this.tapExpression = this.actionsSpec?.tapExpression || null;

		this._hitRegionDefs = new Map();
		{
			const virtual = normalizeHitRegions(this.layout, this.canvas);
			for (const l of virtual) this._hitRegionDefs.set(l.id, l);
			if (virtual.length) {
				this.image = { ...this.image, layers: [...(this.image.layers || []), ...virtual] };
			}
		}

		const imageIds = (this.image.layers || []).map((l) => l.id);
		const order = Array.isArray(this.layout.order) ? [...this.layout.order] : [];
		const virtualIds = [...this._hitRegionDefs.keys()];
		this._layoutOrder = [...order, ...virtualIds.filter((id) => !order.includes(id))];
		this.skeleton = new Skeleton(skeletonSpec, {
			layerIds: [...imageIds],
			canvas: this.canvas
		});

		this.layerMap = new Map();
		this.layerEls = new Map();
		this._mergeLayoutVariants();
		this.segments = new SegmentStore((targets) => {
			for (const target of targets) this._composeTarget(target);
		});
		this.figureEl = null;

		this.expression = animations.initialExpression || 'normal';
		this._listeners = new Map();

		this._blink = normalizeBlinkSpec(this.animations, this.image, this.layout);
		for (const w of this._blink.warnings) console.warn('[SOPP] ' + w);
		/** @type {Map<string,{id,state,closedAt,gapAt,lastAt,pendingExtra,timing}>} */
		this._blinkMachines = new Map();
		for (const [id, g] of this._blink.eyes) {
			this._blinkMachines.set(id, {
				id, state: 'open', closedAt: 0, gapAt: 0,
				lastAt: Number(g.timing.phaseMs) || 0,
				pendingExtra: false, timing: g.timing
			});
		}
		this._blinkForced = new Set();

		this._layerIds = new Set((this.image.layers || []).map((l) => l.id));
		this._gazeExtras = new Map();
		this._lastFrameT = 0;
		this._pendingTap = null;
		this.actions = new ActionEngine({
			actions: this.actionsSpec?.actions || {},
			clips: this.animations?.clips || {},
			play: this.animations?.play || [],
			ctx: this._buildActionCtx()
		});

		this._gazeMode = this._resolveGazeMode();
		this._gazeModeSpec = this._gazeSpecFor(this._gazeMode);
		this._gazeGroups = this._buildGazeGroups();
		const primary = this._gazeGroups[0] || this._makeGazeGroup({}, new Map(), {});
		this._gazePupil = primary.config;
		this._gazePupilLayers = this._allGazeLayers();
		this._gazeTarget = primary.target;
		this._pointer = { x: 0, y: 0, seen: false };
		this._gazePoint = null;
		this._pupilOffset = primary.offset;

		this._emotion = new Map();
		this._emotionTouched = new Set();
		this._emotionDefaults = new Map();

		const norm = normalizeExpressionSpecs(this.animations, this.image, this.layout);
		this._expressionPresets = norm.presets;

		this._running = false;
		this._rafId = 0;
		this._t0 = 0;
		this._onPointerDown = this._onPointerDown.bind(this);
		this._onPointerMove = this._onPointerMove.bind(this);
		this._onPointerUp = this._onPointerUp.bind(this);
		this._onPointerCancel = this._onPointerCancel.bind(this);
	}

	_buildActionCtx() {
		const W = this.canvas.width;
		const H = this.canvas.height;
		return {
			now: () => this._nowT(),
			rect: () => this.stage?.getBoundingClientRect?.()
				|| { left: 0, top: 0, width: W, height: H },
			resolveTarget: (key) => this._resolveTarget(key),
			baseOf: (id) => this._baseOf(id),
			centerOf: (id, clip) => this._centerOf(id, clip?.center),
			writeSegment: (id, target, str) => this.segments.write(id, target, str),
			removeSegments: (prefix) => this.segments.removePrefix(prefix),
			renameSegments: (from, to) => this.segments.renamePrefix(from, to),
			getExpression: () => this.getExpression(),
			setExpression: (v) => (v && typeof v === 'object' && !Array.isArray(v)
				? this.setEmotion(v)
				: this.setExpression(v)),
			say: (entry, meta) => this._emit('say', { entry, ...meta }),
			emit: (phase, name, extra) => this._emitAction(phase, name, extra)
		};
	}

	_emitAction(phase, name, extra = {}) {
		const payload = { name, phase, ...extra };
		this._emit('action', payload);
		if (phase === 'end') this._emit('actionend', { name, ...extra });
	}

	_renderLayer(id) {
		const g = this.layerEls.get(id);
		if (!g) return;
		const bone = this.skeleton.matrixOfLayer(id) || '';
		const base = this.layerMap.get(id)?.transform || '';
		const gaze = this._gazeExtras.get(id) || '';
		const parts = this.segments.compose(id);
		g.setAttribute('transform', `${bone} ${base} ${gaze} ${parts}`.trim());
	}

	_renderAllLayers() {
		for (const id of this.layerEls.keys()) this._renderLayer(id);
	}

	_composeTarget(target) {
		const str = this.segments.compose(target);
		if (target === 'figure') {
			this.figureEl?.setAttribute('transform', str);
			return;
		}
		if (this.skeleton.hasNode(target)) {
			this.skeleton.setAction(target, str);
			this._renderAllLayers();
			return;
		}
		this._renderLayer(target);
	}

	_resolveTarget(key) {
		if (key === 'figure') return key;
		if (typeof key !== 'string') return null;
		if (this.skeleton.hasNode(key)) return key;
		if (this._layerIds.has(key)) return key;
		const found = (this.image.layers || []).find((l) => l.label === key
			|| l.part === key
			|| (l.variants && Object.values(l.variants).includes(key)));
		return found ? found.id : null;
	}

	_centerOf(id, center) {
		if (Array.isArray(center) && center.length >= 2) {
			return [Number(center[0]) || 0, Number(center[1]) || 0];
		}
		const local = id === 'figure' || this.skeleton.hasNode(id);
		if (center === 'pivot' || center === 'local') return [0, 0];
		const layer = local ? null : this.layerMap.get(id);
		if (center === 'place' || center === 'anchor') {
			return layer ? this._pivotOf(layer, center) : [0, 0];
		}
		return layer ? this._pivotOf(layer, 'anchor') : [0, 0];
	}

	_baseOf(id) {
		if (id === 'figure' || this.skeleton.hasNode(id)) return [0, 0];
		const layer = this.layerMap.get(id);
		return layer ? this._basePositionOf(layer) : [0, 0];
	}

	_nowT() {
		return this._running ? (performance.now() - this._t0) : this._lastFrameT;
	}

	_resolveGazeMode() {
		if (this.gazeConfig.enabled === false) return 'off';
		const wanted = this.gazeConfig.mode || 'mouse';
		if (wanted === 'click') return 'click';
		if (!this.gazeSpec?.modes) return 'off';
		if (!this.gazeSpec.modes[wanted]) {
			console.warn(`[SOPP] 角色未提供视线模式「${wanted}」，已回退为 off`);
			return 'off';
		}
		return wanted;
	}

	_gazeSpecFor(mode) {
		const modes = this.gazeSpec?.modes || {};
		if (mode === 'click') return modes.click || modes.mouse || { showPupil: true };
		return modes[mode] || null;
	}

	getGazeMode() {
		return this._gazeMode;
	}

	_buildGazeGroups() {
		const spec = this.gazeSpec || {};
		const byId = new Map((this.image.layers || []).map((l) => [l.id, l]));
		const overlay = pickGazeNumbers(this.gazeConfig);
		const rawGroups = Array.isArray(spec.groups) ? spec.groups : [];
		return rawGroups.map((g) => this._makeGazeGroup(g, byId, overlay));
	}

	_makeGazeGroup(raw, byId, overlay) {
		const DEFAULTS = {
			layers: [], single: false,
			framePart: null, offset: { x: 0, y: 0 }, bounds: null,
			maxX: 5, maxY: 3.5, ease: 0.16, deadzonePx: 12, eyeCenterY: 0.32, followScale: 1
		};
		const config = Object.assign({}, DEFAULTS, raw, overlay);
		config.offset = { x: Number(config.offset?.x) || 0, y: Number(config.offset?.y) || 0 };
		config.followScale = Number.isFinite(config.followScale) ? config.followScale : 1;
		const layers = [];
		for (const id of config.layers || []) {
			const l = byId.get(id);
			if (l && !layers.includes(l)) layers.push(l);
		}
		return {
			id: config.id || 'pupil',
			config,
			layers,
			offset: { x: 0, y: 0 },
			target: { x: 0, y: 0 }
		};
	}

	_gazeGroup(id) {
		if (!this._gazeGroups.length) return null;
		return this._gazeGroups.find((g) => g.id === id) || this._gazeGroups[0];
	}

	_allGazeLayers() {
		const out = [];
		for (const g of this._gazeGroups) for (const l of g.layers) if (!out.includes(l)) out.push(l);
		return out;
	}

	_isSinglePupil(group) {
		const g = group || this._gazeGroup(null);
		if (!g) return true;
		return g.config.single === true || g.layers.length <= 1;
	}

	_gazeBounds(group) {
		const g = group || this._gazeGroup(null);
		const p = g ? g.config : (this._gazePupil || {});
		const layer = g && g.layers[0];
		const b = p.bounds || {};
		const out = {
			mode: b.mode || 'rect',
			minX: -p.maxX, maxX: p.maxX, minY: -p.maxY, maxY: p.maxY,
			ellipse: b.mode === 'ellipse',
			framePart: b.framePart || p.framePart || null
		};
		for (const k of ['minX', 'maxX', 'minY', 'maxY']) {
			if (Number.isFinite(b[k])) out[k] = b[k];
		}
		if (b.mode === 'part' || b.clampToPart) {
			const frameHref = out.framePart || '#eye-white'; //-- 留下兜底。
			const frame = this.layout?.parts?.[frameHref]?.place;
			const href = layer ? (layer.variants ? layer.variants[layer.default] : layer.part) : null;
			const part = href ? this.layout?.parts?.[href]?.place : null;
			if (frame && part) {
				const pad = Number(b.padding || 0);
				out.minX = Math.max(out.minX, frame[0] - part[0] + pad);
				out.maxX = Math.min(out.maxX, (frame[0] + frame[2]) - (part[0] + part[2]) - pad);
				out.minY = Math.max(out.minY, frame[1] - part[1] + pad);
				out.maxY = Math.min(out.maxY, (frame[1] + frame[3]) - (part[1] + part[3]) - pad);
				out.frameRect = frame.slice();
				out.partRect = part.slice();
			}
		}
		out.minX = Math.min(out.minX, 0); out.maxX = Math.max(out.maxX, 0);
		out.minY = Math.min(out.minY, 0); out.maxY = Math.max(out.maxY, 0);
		return out;
	}

	setGazeMode(mode) {
		if (mode !== 'off' && mode !== 'click' && !this.gazeSpec?.modes?.[mode]) return false;
		this._gazeMode = mode;
		this._gazeModeSpec = this._gazeSpecFor(mode);
		if (mode === 'click') this._pointer.seen = false;
		this._applyVariants();
		return true;
	}
	
	setGazeParams(patchObj = {}, groupId = 'primary') {
		const targets = groupId === 'all'
			? this._gazeGroups
			: [this._gazeGroup(groupId === 'primary' ? null : groupId)].filter(Boolean);
		for (const g of targets) {
			const p = g.config;
			for (const k of ['maxX', 'maxY', 'ease', 'deadzonePx', 'eyeCenterY', 'followScale']) {
				if (Number.isFinite(patchObj[k])) p[k] = patchObj[k];
			}
			if (patchObj.bounds) {
				p.bounds = { ...(p.bounds || {}), ...patchObj.bounds };
			}
			if (patchObj.offset && typeof patchObj.offset === 'object') {
				for (const k of ['x', 'y']) {
					if (Number.isFinite(patchObj.offset[k])) p.offset[k] = patchObj.offset[k];
				}
			}
		}
		return this.getGazeState();
	}

	setPointer(x, y) {
		this._pointer = { x: Number(x) || 0, y: Number(y) || 0, seen: true };
		return this.getGazeState();
	}
	clearPointer() { this._pointer.seen = false; return this.getGazeState(); }

	lookAt(x, y) {
		this._gazePoint = { x: Number(x) || 0, y: Number(y) || 0 };
		this._applyStaticGaze();
		this._renderAllLayers();
		return this.getGazeState();
	}
	clearLookAt() {
		this._gazePoint = null;
		this._applyStaticGaze();
		this._renderAllLayers();
		return this.getGazeState();
	}

	setIgnoreMouse(on) {
		this._ignoreMouse = !!on;
		if (this.appConfig) this.appConfig.ignore_mouse = this._ignoreMouse;
		if (this._ignoreMouse) {
			this._pendingTap = null;
			if (this.actions?.dragActiveName) {
				this.actions.end(this.actions.dragActiveName, { t: this._nowT() });
			}
		}
		return this._ignoreMouse;
	}
	getIgnoreMouse() { return this._ignoreMouse; }

	applyGazeConfig(cfg = {}) {
		if (cfg.enabled === false) this.setGazeMode('off');
		else if (typeof cfg.mode === 'string') this.setGazeMode(cfg.mode);
		this.setGazeParams(pickGazeNumbers(cfg), 'all');
		return this.getGazeState();
	}

	setCanvasSize(width, height) {
		const w = Number(width) || 400;
		const h = Number(height) || 600;
		this.canvas = { ...this.canvas, width: w, height: h, viewBox: `0 0 ${w} ${h}` };
		this.image.canvas = this.canvas;
		this.stage.setAttribute('viewBox', this.canvas.viewBox);
		this.stage.setAttribute('width', String(w));
		this.stage.setAttribute('height', String(h));
		const rect = this.stage.querySelector(`#${SOPP_DOM.clipPath} rect`);
		if (rect) { rect.setAttribute('width', String(w)); rect.setAttribute('height', String(h)); }
		this.skeleton.setCanvas(w, h);
		this._renderAllLayers();
		return this.canvas;
	}

	getGazeState() {
		const p = this._gazePupil;
		const groups = this._gazeGroups.map((g) => ({
			id: g.id,
			single: this._isSinglePupil(g),
			layers: g.layers.map((l) => l.id),
			target: { ...g.target },
			offset: { ...g.offset },
			bounds: this._gazeBounds(g),
			params: {
				maxX: g.config.maxX, maxY: g.config.maxY, ease: g.config.ease,
				deadzonePx: g.config.deadzonePx, eyeCenterY: g.config.eyeCenterY,
				followScale: g.config.followScale
			},
			baseOffset: { ...g.config.offset }
		}));
		return {
			mode: this._gazeMode,
			single: this._isSinglePupil(),
			layers: this._gazePupilLayers.map((l) => l.id),
			pointer: { ...this._pointer },
			lookAt: this._gazePoint ? { ...this._gazePoint } : null,
			ignoreMouse: this._ignoreMouse,
			canvas: { ...this.canvas },
			target: { ...this._gazeTarget },
			offset: { ...this._pupilOffset },
			bounds: this._gazeBounds(),
			params: {
				maxX: p.maxX, maxY: p.maxY, ease: p.ease,
				deadzonePx: p.deadzonePx, eyeCenterY: p.eyeCenterY,
				followScale: p.followScale
			},
			baseOffset: { ...this._gazePupil.offset },
			groups,
			visibility: this._gazePupilLayers.map((l) => ({
				id: l.id,
				visibility: this.layerEls.get(l.id)?.getAttribute('visibility') || 'visible',
				transform: this.layerEls.get(l.id)?.getAttribute('transform') || ''
			})),
			expression: this.expression,
			blink: Object.fromEntries([...this._blinkMachines].map(([id, m]) => [id, m.state])),
			lock: (this._gazeMode === 'click' && this._pointer.seen) ? { ...this._pointer } : null
		};
	}
	on(name, fn) {
		if (!this._listeners.has(name)) this._listeners.set(name, new Set());
		this._listeners.get(name).add(fn);
		return this;
	}

	off(name, fn) {
		this._listeners.get(name)?.delete(fn);
		return this;
	}

	_emit(name, payload) {
		for (const fn of this._listeners.get(name) || []) fn(payload);
	}

	_tapPoolFor(payload) {
		const cfg = this.tapExpression;
		if (!cfg) return null;
		const candidates = [];
		const add = (entry, key) => {
			if (entry == null) return;
			const spec = Array.isArray(entry) ? { pool: entry }
				: (typeof entry === 'string' ? { expression: entry }
				: (typeof entry === 'object' ? entry : null));
			if (spec) candidates.push({ ...spec, _key: key });
		};
		for (const h of payload.partHrefs || []) {
			if (cfg.byPart && Object.prototype.hasOwnProperty.call(cfg.byPart, h)) add(cfg.byPart[h], `素材 ${h}`);
		}
		for (const id of payload.layerIds || []) {
			if (cfg.byLayer && Object.prototype.hasOwnProperty.call(cfg.byLayer, id)) add(cfg.byLayer[id], `层 ${id}`);
		}
		if (payload.region && cfg.byRegion
				&& Object.prototype.hasOwnProperty.call(cfg.byRegion, payload.region)) {
			add(cfg.byRegion[payload.region], `区域 ${payload.region}`);
		}
		add(cfg, '默认');
		for (const c of candidates) {
			if ((Array.isArray(c.pool) && c.pool.length) || c.expression) return c;
		}
		return null;
	}

	_emitTap(payload) {
		this._emit('tap', payload);
		if (payload.expressionHandled) return;
		if (!this.tapExpression || this.actions.dragActiveName) return;
		const spec = this._tapPoolFor(payload);
		if (!spec) return;
		const known = this._expressionPresets || {};
		const hasPool = Array.isArray(spec.pool) && spec.pool.length;
		const pool = (hasPool ? spec.pool : Object.keys(known)).filter((n) => known[n]);
		const mode = spec.mode || this.tapExpression.mode || 'random';
		let next = null;

		if (spec.expression && known[spec.expression] && (!hasPool || mode === 'fixed')) {
			next = spec.expression;
		} else if (mode === 'random' && pool.length) {
			const choices = pool.filter((n) => n !== this.expression);
			const list = choices.length ? choices : pool;
			next = list[Math.floor(Math.random() * list.length)];
		} else if (mode === 'cycle' && pool.length) {
			const i = pool.indexOf(this.expression);
			next = pool[(i + 1 + pool.length) % pool.length];
		} else if (spec.expression && known[spec.expression]) {
			next = spec.expression;
		}
		if (!next || next === this.expression) return;
		this.setExpression(next);

		this._emit('expression', {
			name: next, source: 'tap', region: payload.region || null,
			poolKey: spec._key || '默认', pool: pool.slice()
		});
	}

	mount() {
		const canvas = this.canvas;
		const beforeMount = new Set(this.stage.childNodes);
		this.stage.setAttribute('viewBox', canvas.viewBox);
		this.stage.setAttribute('width', String(canvas.width));
		this.stage.setAttribute('height', String(canvas.height));
		this.stage.setAttribute('preserveAspectRatio', 'xMidYMid meet');

		this.source = createAssetSource({
			image: this.image,
			layout: this.layout,
			svgText: this.svgText,
			flatText: this.flatText,
			assetBase: this.assetBase,
			canvas: this.canvas
		});
		this.source.mount(this.stage);
		this._snapshotEmotionDefaults();

		const clipDefs = document.createElementNS(SVG_NS, 'defs');
		const clip = document.createElementNS(SVG_NS, 'clipPath');
		clip.setAttribute('id', SOPP_DOM.clipPath);
		const clipRect = document.createElementNS(SVG_NS, 'rect');
		clipRect.setAttribute('x', '0');
		clipRect.setAttribute('y', '0');
		clipRect.setAttribute('width', String(canvas.width));
		clipRect.setAttribute('height', String(canvas.height));
		clip.appendChild(clipRect);
		clipDefs.appendChild(clip);
		this.stage.appendChild(clipDefs);

		this.paperEl = document.createElementNS(SVG_NS, 'g');
		this.paperEl.setAttribute('data-paper', 'root');
		this.paperEl.setAttribute('clip-path', `url(#${SOPP_DOM.clipPath})`);
		this.stage.appendChild(this.paperEl);

		this.figureEl = document.createElementNS(SVG_NS, 'g');
		this.figureEl.setAttribute('class', SOPP_DOM.figure);
		this.figureEl.setAttribute('data-figure', 'root');
		this.figureEl.setAttribute('transform', '');
		this.paperEl.appendChild(this.figureEl);

		for (const layer of this._layersInDrawOrder()) {
			const bind = this.layout?.bindings?.[layer.id];
			if (layer.visible === false || bind?.visible === false) continue;
			const ov = this.skeleton.layerOverrides.get(layer.id);
			if (ov) {
				if (ov.transform !== undefined) layer.transform = ov.transform;
				if (Array.isArray(ov.anchor)) layer.anchor = [...ov.anchor];
			}
			this._validateLayer(layer);
			this.layerMap.set(layer.id, layer);

			const g = document.createElementNS(SVG_NS, 'g');
			g.setAttribute('class', SOPP_DOM.layer);
			g.setAttribute('data-layer', layer.id);
			if (layer.hit) g.setAttribute('data-hit', layer.hit);

			if (layer.virtualHit) {
				const rect = document.createElementNS(SVG_NS, 'rect');
				const [x, y, w, h] = layer.place;
				rect.setAttribute('x', String(x));
				rect.setAttribute('y', String(y));
				rect.setAttribute('width', String(Math.max(1, w)));
				rect.setAttribute('height', String(Math.max(1, h)));
				rect.setAttribute('fill', '#000000');
				rect.setAttribute('fill-opacity', '0');
				rect.setAttribute('pointer-events', 'all');
				rect.setAttribute('data-part-href', layer.part);
				g.appendChild(rect);
			} else {
				const href = this._hrefOf(layer, this._resolveVariant(layer));
				g.appendChild(this.source.createNode(layer, href));
			}
			this.figureEl.appendChild(g);
			this.layerEls.set(layer.id, g);
			this._renderLayer(layer.id);

		}

		this.actions.startAutoplay();

		this._applyInitialExpression();
		this._applyBlinkVisibility();
		this._gazeTick();
		this.actions.update(0);
		this._renderAllLayers();

		this._pointerHost = document.querySelector('body') || this.stage;
		this._pointerHost.addEventListener('pointerdown', this._onPointerDown);
		const win = globalThis.window || globalThis.document;
		win.addEventListener?.('pointermove', this._onPointerMove, { passive: true });
		win.addEventListener?.('pointerup', this._onPointerUp);
		win.addEventListener?.('pointercancel', this._onPointerCancel);

		this._mountedNodes = [...this.stage.childNodes].filter((n) => !beforeMount.has(n));
		return this;
	}

	_validateLayer(layer) {
		if (layer.virtualHit) return this;
		if (!layer.id) throw new Error('存在缺少 id 的层');
		const targets = layer.variants
			? Object.values(layer.variants)
			: [layer.part];
		for (const t of targets) {
			if (typeof t !== 'string' || !t.startsWith('#')) {
				throw new Error(`层 ${layer.id} 的素材引用必须形如 "#id"，实际为 ${t}`);
			}
			if (!this.source.has(t)) {
				throw new Error(`层 ${layer.id} 引用了素材源中不存在的素材 ${t}（source.kind=${this.source.kind}）`);
			}
		}
		if (layer.variants && !layer.variants[layer.default]) {
			throw new Error(`层 ${layer.id} 的 default 变体 ${layer.default} 不存在`);
		}
	}

	_hitInfo(event) {
		const t = event.target;
		const hitEl = t.closest?.('[data-hit]');
		const layerEl = t.closest?.('[data-layer]');
		const partEl = t.closest?.('[data-part-href]') || t.closest?.('[data-part]');
		const layerIds = new Set();
		const partHrefs = new Set();
		const lid = layerEl?.getAttribute('data-layer');
		if (lid) layerIds.add(lid);
		for (const a of ['data-part', 'data-part-href']) {
			const v = partEl?.getAttribute(a);
			if (v) partHrefs.add(v);
		}
		const mergeHitProxy = (node) => {
			const id = node?.getAttribute?.('data-layer');
			const hr = id ? this._hitRegionDefs.get(id) : null;
			if (!hr) return;
			for (const x of hr.hitLayers || []) layerIds.add(x);
			for (const h of hr.hitParts || []) partHrefs.add(h);
		};
		mergeHitProxy(hitEl);
		if (typeof document.elementsFromPoint === 'function'
				&& Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
			for (const el of document.elementsFromPoint(event.clientX, event.clientY)) {
				let n = el;
				while (n && n !== this.stage.parentNode) {
					const l = n.getAttribute?.('data-layer');
					if (l) layerIds.add(l);
					const p = n.getAttribute?.('data-part') || n.getAttribute?.('data-part-href');
					if (p) partHrefs.add(p);
					if (n.getAttribute?.('data-hit')) mergeHitProxy(n);
					n = n.parentNode;
				}
			}
		}
		return {
			region: hitEl?.getAttribute('data-hit') || null,
			layerIds: [...layerIds],
			partHrefs: [...partHrefs]
		};
	}

	_pointOf(event) {
		return { x: event.clientX ?? 0, y: event.clientY ?? 0 };
	}

	_onPointerDown(event) {
		if (this._ignoreMouse) return;
		const info = this._hitInfo(event);
		const point = this._pointOf(event);
		const t = this._nowT();
		this._emit('hit', {
			...info, point, t, expression: this.expression,
			outside: !info.region && !info.layerIds.length
		});
		if (this._gazeMode === 'click') this._setGazeFromEvent(event);
		if (!info.region && !info.layerIds.length) return;

		this._pendingTap = { ...info, event };
		if (this.actions.pointerDown(info, point, t)) return;
		this._pendingTap = null;

		const oneShot = this.actions.resolveOneShot(info);
		if (oneShot) this.actions.play(oneShot.name, t);

		if (info.region) this._emitTap({ ...info, event });
	}

	_onPointerMove(event) { this._onPointerMoveImpl(event); }
	_onPointerUp(event) { this._onPointerUpImpl(event); }
	_onPointerCancel(event) { this._onPointerCancelImpl(event); }

	_hrefOf(layer, variant) {
		return layer.variants ? layer.variants[variant] : layer.part;
	}

	_resolveVariant(layer) {
		if (!layer.variants) return null;
		const ov = this._emotion?.get(layer.id);
		if (ov?.keep) {
			return (ov.variant && layer.variants[ov.variant]) ? ov.variant : layer.default;
		}
		const forced = ov?.variant;
		if (forced && layer.variants[forced]) return forced;

		return layer.default;
	}

	_parseKeepMode(mode) {
		const res = { all: false, releaseAll: false, keepKeys: new Set(), releaseKeys: new Set() };
		if (mode === true || mode === 'keep') { res.all = true; return res; }
		if (mode === 'release' || mode === 'unkeep') { res.releaseAll = true; return res; }
		if (Array.isArray(mode)) {
			for (const k of mode) res.keepKeys.add(String(k));
			return res;
		}
		if (mode && typeof mode === 'object') {
			for (const [k, v] of Object.entries(mode)) {
				if (v === true || v === 'keep') res.keepKeys.add(String(k));
				else if (v === 'release' || v === 'unkeep') res.releaseKeys.add(String(k));
			}
		}
		return res;
	}

	_isModeKey(map) {
		if (!Object.prototype.hasOwnProperty.call(map, 'mode')) return false;
		const v = map.mode;
		if (typeof v !== 'string') return true;
		return ['keep', 'release', 'unkeep', 'normal', 'once', 'default', 'none', 'off']
			.includes(v.toLowerCase());
	}

	_keepHit(keys, key, layer) {
		return keys.has(key) || keys.has(layer.id) || (!!layer.label && keys.has(layer.label));
	}

	_unwrapEmotionValue(value) {
		if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
		const keys = ['value', 'variant', 'href', 'visible', 'keep', 'release'];
		if (!keys.some((k) => k in value)) return null;
		const hasMain = ('value' in value) || ('variant' in value) || ('href' in value);
		return {
			value: hasMain
				? ('value' in value ? value.value : ('variant' in value ? value.variant : value.href))
				: value.visible,
			visible: hasMain && ('visible' in value) ? this._parseEmotionBool(value.visible) : undefined,
			keep: value.keep === true || value.keep === 'keep',
			release: value.release === true || value.release === 'release' || value.release === 'unkeep'
		};
	}

	setEmotion(map = {}, opts = {}) {
		if (!map || typeof map !== 'object' || Array.isArray(map)) {
			throw new Error('setEmotion 参数应为对象');
		}
		const modeSpec = this._isModeKey(map) ? this._parseKeepMode(map.mode) : null;
		const fromPreset = !!opts?.preset;
		const raw = modeSpec ? { ...map } : map;
		if (modeSpec) delete raw.mode;

		for (const [key, rawValue] of Object.entries(raw)) {
			const one = this._unwrapEmotionValue(rawValue);
			const value = one ? one.value : rawValue;
			const layer = this._resolveEmotionLayer(key);
			if (!layer) {
				throw new Error(`setEmotion：找不到层「${key}」`);
			}
			const keep = !!((modeSpec && (modeSpec.all || this._keepHit(modeSpec.keepKeys, key, layer))) || one?.keep);
			const release = !!((modeSpec && (modeSpec.releaseAll || this._keepHit(modeSpec.releaseKeys, key, layer))) || one?.release);
			const prev = this._emotion.get(layer.id);

			if (prev?.keep && !keep && !release) continue;

			if (release && value === undefined) {
				this.clearEmotion({ only: [layer.id], all: true });
				continue;
			}

			const frozenVariant = keep && layer.variants ? this._resolveVariant(layer) : null;
			const entry = prev ? { ...prev } : {};
			const bool = this._parseEmotionBool(value);
			if (bool !== undefined) {
				entry.visible = bool;
			} else if (typeof value === 'string' && value.startsWith('#')) {
				if (!this.source.has(value)) {
					throw new Error(`setEmotion：素材 ${value} 不在 image.elements 里`);
				}
				entry.href = value;
				entry.visible = true;
				delete entry.variant;
			} else if (typeof value === 'string') {
				if (!layer.variants) {
					throw new Error(`setEmotion：层「${layer.id}」没有变体`);
				}
				if (!layer.variants[value]) {
					throw new Error(`setEmotion：层「${layer.id}」没有变体「${value}」`);
				}
				entry.variant = value;
				delete entry.href;
			} else {
				throw new Error(`setEmotion：层「${layer.id}」的值类型不支持：${typeof value}`);
			}
			if (one?.visible !== undefined) entry.visible = one.visible;

			if (keep) {
				entry.keep = true;
				if (layer.variants && !entry.variant && frozenVariant && layer.variants[frozenVariant]) {
					entry.variant = frozenVariant;
				}
			} else {
				delete entry.keep;
			}
			if (fromPreset) entry.preset = true;
			else delete entry.preset;
			this._emotion.set(layer.id, entry);
		}
		this._applyEmotion();
		return this.getEmotion();
	}

	clearEmotion(opts = {}) {
		const all = opts === true || opts === 'all'
			|| (opts && typeof opts === 'object' && opts.all === true);
		const only = Array.isArray(opts) ? new Set(opts.map(String))
			: (opts && typeof opts === 'object' && Array.isArray(opts.only)
				? new Set(opts.only.map(String)) : null);
		const inScope = (id) => !only || only.has(id);

		const keepIds = new Set();
		if (!all) {
			for (const [id, ov] of this._emotion) if (ov.keep) keepIds.add(id);
		}
		const protectedHrefs = new Set();
		for (const id of keepIds) {
			const layer = (this.image.layers || []).find((l) => l.id === id);
			if (!layer) continue;
			const href = this._emotionHrefOf(layer);
			if (href) protectedHrefs.add(href);
			if (layer.part) protectedHrefs.add(layer.part);
			for (const h of Object.values(layer.variants || {})) protectedHrefs.add(h);
		}

		const touched = [...this._emotionTouched];
		const removedIds = [];
		const removedEntries = new Map();

		for (const id of [...this._emotion.keys()]) {
			if (keepIds.has(id) || !inScope(id)) continue;
			removedEntries.set(id, this._emotion.get(id));
			this._emotion.delete(id);
			removedIds.push(id);
		}
		const removedSet = new Set(removedIds);
		this._emotionTouched = new Set(
			touched.filter((id) => keepIds.has(id) || !inScope(id))
		);

		const clearedHrefs = new Set();
		for (const id of removedIds) {
			const layer = (this.image.layers || []).find((l) => l.id === id);
			if (!layer) continue;
			if (layer.part) clearedHrefs.add(layer.part);
			for (const h of Object.values(layer.variants || {})) clearedHrefs.add(h);
			const ov = removedEntries.get(id);
			if (ov?.href) clearedHrefs.add(ov.href);
			if (ov?.variant && layer.variants?.[ov.variant]) clearedHrefs.add(layer.variants[ov.variant]);
		}
		for (const [href, snap] of this._emotionDefaults) {
			if (!href.startsWith('#') || protectedHrefs.has(href)) continue;
			if (only && !clearedHrefs.has(href)) continue;
			const p = this.image?.elements?.[href];
			if (!p) continue;
			if (snap.box) p.box = snap.box.slice();
			if (snap.visibleBox) p.visibleBox = snap.visibleBox.slice();
			else delete p.visibleBox;
		}

		for (const layer of this.image.layers || []) {
			if (keepIds.has(layer.id)) continue;
			if (only && !removedSet.has(layer.id)) continue;
			const snap = this._emotionDefaults.get('layer:' + layer.id);
			if (!snap) continue;
			if (snap.visible === undefined) delete layer.visible;
			else layer.visible = snap.visible;
			const bind = this.layout?.bindings?.[layer.id];
			if (bind) {
				if (snap.bindingVisible === undefined) delete bind.visible;
				else bind.visible = snap.bindingVisible;
			}
		}

		for (const id of removedIds) {
			const layer = (this.image.layers || []).find((l) => l.id === id);
			const node = this.layerEls.get(id)?.querySelector?.('[data-part-href]');
			if (layer && node && !layer.variants) {
				const href = this._emotionHrefOf(layer);
				if (href) this.source.apply(node, href);
			}
		}

		if (keepIds.size) {
			this._applyEmotionVisibility();
			this._refreshEmotionNodes();
		}

		for (const id of removedIds) {
			const g = this.layerEls.get(id);
			if (!g) continue;
			const layer = (this.image.layers || []).find((l) => l.id === id);
			const bind = this.layout?.bindings?.[id];
			if (layer?.visible === false || bind?.visible === false) g.setAttribute('visibility', 'hidden');
			else g.removeAttribute('visibility');
		}
		this._applyVariants();
		this._emitEmotion();
		return this.getEmotion();
	}

	getEmotion() {
		const layers = (this.image.layers || []).map((l) => ({
			id: l.id,
			label: l.label || l.id,
			part: l.part || null,
			variants: l.variants ? Object.keys(l.variants) : [],
			defaultVariant: l.default || null,
			visible: l.visible !== false && this.layout?.bindings?.[l.id]?.visible !== false,
			hasDom: this.layerEls.has(l.id)
		}));
		return {
			overrides: Object.fromEntries([...this._emotion].map(([id, ov]) => [id, { ...ov }])),
			keeps: [...this._emotion].filter(([, ov]) => ov.keep).map(([id]) => id),
			presets: this.listExpressions(),
			expressionMap: { ...(this._expressionPresets?.[this.expression]?.map || {}) },
			expression: this.expression,
			gazeMode: this._gazeMode,
			layers
		};
	}
	//-- 请留下，用于接招（非 boolean 输入转换）
	_parseEmotionBool(v) {
		if (v === true) return true;
		if (v === false || v === null) return false;
		if (typeof v === 'string') {
			const s = v.toLowerCase();
			if (['show', 'on', 'visible', 'true', '1'].includes(s)) return true;
			if (['hide', 'off', 'hidden', 'false', '0'].includes(s)) return false;
		}
		return undefined;
	}

	_resolveEmotionLayer(key) {
		const list = this.image.layers || [];
		const byId = list.find((l) => l.id === key);
		if (byId) return byId;
		if (typeof key === 'string' && key.startsWith('#')) {
			const byPart = list.find((l) => l.part === key
				|| (l.variants && Object.values(l.variants).includes(key)));
			if (byPart) return byPart;
		}
		return list.find((l) => l.label === key) || null;
	}

	_emotionHrefOf(layer) {
		const ov = this._emotion.get(layer.id);
		if (ov?.href) return ov.href;
		if (ov?.variant && layer.variants?.[ov.variant]) return layer.variants[ov.variant];
		if (layer.variants) return layer.variants[layer.default];
		return layer.part || null;
	}

	_snapshotEmotionDefaults() {
		this._emotionDefaults.clear();
		for (const [href, p] of Object.entries(this.image?.elements || {})) {
			this._emotionDefaults.set(href, {
				box: Array.isArray(p.box) ? p.box.slice() : null,
				visibleBox: Array.isArray(p.visibleBox) ? p.visibleBox.slice() : null,
				hadBox: Array.isArray(p.box)
			});
		}
		for (const layer of this.image.layers || []) {
			this._emotionDefaults.set('layer:' + layer.id, {
				visible: layer.visible,
				bindingVisible: this.layout?.bindings?.[layer.id]?.visible
			});
		}
	}

	_transparentBox() {
		const blank = this.image?.elements?.['#blank']?.box;
		return (Array.isArray(blank) && blank.length === 4) ? blank.slice() : [0, 0, 1, 1];
	}

	_restorePartBox(href) {
		const p = this.image?.elements?.[href];
		if (!p) return false;
		const snap = this._emotionDefaults.get(href);
		if (snap && snap.hadBox === false) { delete p.box; return true; }
		if (!Array.isArray(p.visibleBox)) return false;
		const cur = p.box;
		if (cur && cur[2] <= 1 && cur[3] <= 1) p.box = p.visibleBox.slice();
		return true;
	}

	_transparentPartBox(href) {
		const p = this.image?.elements?.[href];
		if (!p) return;
		const cur = p.box;
		if (Array.isArray(cur) && cur[2] > 1 && cur[3] > 1) p.visibleBox = cur.slice();
		else if (!Array.isArray(cur)) p.visibleBox = null;
		p.box = this._transparentBox();
	}

	_materializeLayer(layer, href) {
		if (this.layerEls.has(layer.id)) return this.layerEls.get(layer.id);
		this._validateLayer(layer);
		this.layerMap.set(layer.id, layer);
		const g = document.createElementNS(SVG_NS, 'g');
		g.setAttribute('class', SOPP_DOM.layer);
		g.setAttribute('data-layer', layer.id);
		if (layer.hit) g.setAttribute('data-hit', layer.hit);
		g.appendChild(this.source.createNode(layer, href));

		const order = this._layoutOrder || [];
		const idx = order.indexOf(layer.id);
		let ref = null;
		for (let i = idx + 1; i < order.length; i++) {
			const el = this.layerEls.get(order[i]);
			if (el && el.parentNode === this.figureEl) { ref = el; break; }
		}
		if (ref) this.figureEl.insertBefore(g, ref);
		else this.figureEl.appendChild(g);
		this.layerEls.set(layer.id, g);
		this._renderLayer(layer.id);

		return g;
	}

	_applyEmotionVisibility() {
		for (const [id, ov] of this._emotion) {
			const layer = (this.image.layers || []).find((l) => l.id === id);
			if (!layer) continue;
			this._emotionTouched.add(id);
			if (ov.visible === true || (ov.href && ov.visible !== false)) {
				this._setLayerShown(layer, true);
			} else if (ov.visible === false) {
				this._setLayerShown(layer, false);
			}
		}
	}

	_hrefRefCount(href) {
		let n = 0;
		for (const l of this.image.layers || []) {
			if (l.part === href || (l.variants && Object.values(l.variants).includes(href))) n++;
		}
		return n;
	}

	_setLayerShown(layer, shown) {
		const href = this._emotionHrefOf(layer);
		const bind = this.layout?.bindings?.[layer.id];
		const g = this.layerEls.get(layer.id);
		const shared = href ? this._hrefRefCount(href) > 1 : false;
		if (shown) {
			if (!shared && href) this._restorePartBox(href);
			if (bind) bind.visible = true;
			layer.visible = true;
			if (g) g.removeAttribute('visibility');
			if (href) this._materializeLayer(layer, href);
		} else {
			if (!shared && href) this._transparentPartBox(href);
			if (bind) bind.visible = false;
			layer.visible = false;
			if (shared && g) g.setAttribute('visibility', 'hidden');
		}
		const node = this.layerEls.get(layer.id)?.querySelector?.('[data-part-href]');
		if (node && href) this.source.apply(node, href);
	}

	_refreshEmotionNodes() {
		for (const [id] of this._emotion) {
			const layer = (this.image.layers || []).find((l) => l.id === id);
			const node = this.layerEls.get(id)?.querySelector?.('[data-part-href]');
			if (!layer || !node) continue;
			const href = this._emotionHrefOf(layer);
			if (href) this.source.apply(node, href);
		}
	}

	_applyEmotion() {
		this._applyEmotionVisibility();
		this._refreshEmotionNodes();
		this._applyVariants();
		this._emitEmotion();
	}

	_emitEmotion() {
		if (this._listeners?.has('emotion')) this._emit('emotion', this.getEmotion());
	}

	_applyVariants() {
		for (const layer of this.image.layers) {
			const ov = this._emotion?.get(layer.id);
			if (!layer.variants && !ov?.href) continue;
			this._applyOneVariant(layer, this._resolveVariant(layer));
		}
		this._applyBlinkVisibility();
	}

	_applyOneVariant(layer, variant) {
		const g = this.layerEls.get(layer.id);
		const node = g?.querySelector('[data-part-href]');
		if (!node) return;
		const ov = this._emotion?.get(layer.id);
		const href = ov?.href
			|| (layer.variants ? (layer.variants[variant] || layer.variants[layer.default]) : layer.part);
		if (!href) return;
		const runtimeHidden = layer.visible === false
			|| this.layout?.bindings?.[layer.id]?.visible === false;
		if (!runtimeHidden) this._restorePartBox(href);
		this.source.apply(node, href);
	}

	_applyBlinkVisibility() {
		const b = this._blink;
		const forced = new Set();
		const jobs = [];
		if (b?.enabled) {
			for (const e of b.elements) {
				const m = this._blinkMachines.get(e.eye);
				if (!m || m.state !== 'closed') continue;
				const ov = this._emotion?.get(e.id);
				if (ov?.keep || (ov && !ov.preset)) continue;
				jobs.push({ e, show: b.eyes.get(e.eye).closed.has(e.id) });
				forced.add(e.id);
			}
		}
		const released = new Set([...this._blinkForced, ...(b?.elements || []).map((e) => e.id)]);
		for (const id of released) {
			if (forced.has(id)) continue;
			const ov = this._emotion?.get(id);
			if (ov?.keep || (ov && !ov.preset)) continue;
			this._blinkRelease(id);
		}
		this._applyEmotionVisibility();

		for (const { e, show } of jobs) {
			const layer = this.image.layers.find((l) => l.id === e.id);
			if (!layer) continue;
			const g = this.layerEls.get(e.id);
			if (show) {
				const href = this._emotionHrefOf(layer);
				this._restorePartBox(href);
				if (!g) this._materializeLayer(layer, href);
				else {
					const node = this.layerEls.get(e.id)?.querySelector('[data-part-href]');
					if (node) this.source.apply(node, href);
				}
				this.layerEls.get(e.id)?.removeAttribute('visibility');
			} else {
				g?.setAttribute('visibility', 'hidden');
				this._setGazeTransform(layer, this._gazeBaseTransform(layer));
			}
		}
		this._blinkForced = forced;
		this._applyStaticGaze();
	}

	_blinkRelease(id) {
		const g = this.layerEls.get(id);
		if (!g) return;
		g.removeAttribute('visibility');
		const layer = this.image.layers.find((l) => l.id === id);
		const bind = this.layout?.bindings?.[id];
		if (layer?.visible === false || bind?.visible === false) g.setAttribute('visibility', 'hidden');
	}

	setExpression(name) {
		const preset = this._expressionPresets?.[name];
		if (!preset) return this;
		this.expression = name;
		this.clearEmotion();
		const map = preset.map || {};
		try {
			if (Object.keys(map).length) this.setEmotion(map, { preset: true });
		} catch (err) {
			console.warn(`[SOPP] 表情「${name}」的层覆盖应用失败：`, err.message);
		}
		return this;
	}

	_applyInitialExpression() {
		const preset = this._expressionPresets?.[this.expression];
		if (!preset) {
			console.warn(`[SOPP] 初始表情「${this.expression}」不在预设表里。`);
			return;
		}
		const map = preset.map || {};
		if (!Object.keys(map).length) { this._applyVariants(); return; }
		try {
			this.setEmotion(map, { preset: true });
		} catch (err) {
			console.warn(`[SOPP] 初始表情应用失败，已回退到素材默认脸：`, err.message);
			this._applyVariants();
		}
	}

	nextExpression() {
		const cycle = this.listExpressions();
		if (!cycle.length) return this.expression;
		const i = cycle.indexOf(this.expression);
		const next = cycle[(i + 1 + cycle.length) % cycle.length];
		this.setExpression(next);
		return next;
	}

	getExpression() {
		return this.expression;
	}

	getExpressionLabel() {
		return this._expressionPresets?.[this.expression]?.label || this.expression;
	}

	listExpressions() {
		return Object.keys(this._expressionPresets || {});
	}

	hasExpression(name) {
		return !!this._expressionPresets?.[name];
	}

	getExpressionMap(name) {
		return { ...(this._expressionPresets?.[name || this.expression]?.map || {}) };
	}

	applyEmotion(emotion) {
		if (emotion == null) return this.expression;

		if (typeof emotion === 'object' && !Array.isArray(emotion)) {
			const { $expression: named, ...overrides } = emotion;
			let base = named;
			const pool = this.listExpressions();
			if (base === '--cycle' || base === '--random') {
				if (base === '--cycle') {
					const i = pool.indexOf(this.expression);
					base = pool.length ? pool[(i + 1 + pool.length) % pool.length] : this.expression;
				} else {
					const choices = pool.filter((n) => n !== this.expression);
					const list = choices.length ? choices : pool;
					base = list.length ? list[Math.floor(Math.random() * list.length)] : this.expression;
				}
			}
			this.setExpression(base && this.hasExpression(base) ? base : this.expression);
			const entries = Object.entries(overrides);
			if (entries.length) this.setEmotion(Object.fromEntries(entries));
			return this.expression;
		}

		const name = String(emotion);
		if (name === '--cycle') return this.nextExpression();
		if (name === '--random') {
			const pool = this.listExpressions();
			const choices = pool.filter((n) => n !== this.expression);
			const list = choices.length ? choices : pool;
			if (list.length) this.setExpression(list[Math.floor(Math.random() * list.length)]);
			return this.expression;
		}
		if (this.hasExpression(name)) this.setExpression(name);
		return this.expression;
	}

	_onGazeMove(event) {
		this._pointer.x = event.clientX ?? 0;
		this._pointer.y = event.clientY ?? 0;
		this._pointer.seen = true;
	}

	_setGazeFromEvent(event) {
		const p = this._pointOf(event);
		this._pointer = { x: p.x, y: p.y, seen: true };
	}

	_onPointerMoveImpl(event) {
		if (this._ignoreMouse) return;
		if (this._gazeMode === 'mouse' && this._gazeModeSpec?.showPupil) this._onGazeMove(event);
		this.actions.pointerMove(this._pointOf(event), this._nowT());
	}

	_onPointerUpImpl() {
		if (this._ignoreMouse) return;
		const result = this.actions.pointerUp(this._nowT());
		if (result === 'tap' && this._pendingTap) {
			this._emitTap(this._pendingTap);
		}
		this._pendingTap = null;
	}

	_onPointerCancelImpl() {
		if (this._ignoreMouse) return;
		this.actions.pointerCancel(this._nowT());
		this._pendingTap = null;
	}

	_gazeBaseTransform(layer, group) {
		const g = group || this._gazeGroupForLayer(layer.id);
		const o = (g ? g.config : (this._gazePupil || {})).offset || {};
		if (!o.x && !o.y) return '';
		return `translate(${o.x}, ${o.y})`;
	}

	_setGazeTransform(layer, str) {
		if (str) this._gazeExtras.set(layer.id, str);
		else this._gazeExtras.delete(layer.id);
		this._renderLayer(layer.id);
	}

	_gazeGroupForLayer(layerId) {
		for (const g of this._gazeGroups) {
			if (g.layers.some((l) => l.id === layerId)) return g;
		}
		return this._gazeGroup(null);
	}

	_applyStaticGaze() {
		if (this._gazeMode !== 'user') return;
		const so = this._gazeModeSpec?.pupilOffset || { x: 0, y: 0 };
		const point = this._gazePoint;
		const rect = point ? this.stage.getBoundingClientRect?.() : null;
		for (const group of this._gazeGroups) {
			if (!this._isSinglePupil(group)) continue;
			for (const layer of group.layers) {
				const g = this.layerEls.get(layer.id);
				if (!g || this._emotion?.get(layer.id)?.keep || g.getAttribute('visibility') === 'hidden') { if (g) this._setGazeTransform(layer, this._gazeBaseTransform(layer, group)); continue; }
				const base = this._gazeBaseTransform(layer, group);
				let extra = `translate(${Number(so.x) || 0}, ${Number(so.y) || 0})`;
				if (point && rect && rect.width > 0 && rect.height > 0) {
					const p = group.config;
					const bnd = this._gazeBounds(group);
					const nx = clamp((point.x - (rect.left + rect.width / 2)) / (rect.width / 2), -1, 1);
					const ny = clamp((point.y - (rect.top + rect.height * p.eyeCenterY)) / (rect.height / 2), -1, 1);
					const tx = clamp((nx >= 0 ? nx * bnd.maxX : nx * -bnd.minX) * p.followScale, bnd.minX, bnd.maxX);
					const ty = clamp((ny >= 0 ? ny * bnd.maxY : ny * -bnd.minY) * p.followScale, bnd.minY, bnd.maxY);
					extra = `translate(${tx.toFixed(3)}, ${ty.toFixed(3)})`;
				}
				this._setGazeTransform(layer, `${base} ${extra}`.trim());
			}
		}
	}

	_gazeTick() {
		const tracking = this._gazeMode === 'mouse' || this._gazeMode === 'click';
		if (!tracking || !this._gazeModeSpec?.showPupil) return;
		const rect = this.stage.getBoundingClientRect?.();
		for (const group of this._gazeGroups) {
			const p = group.config;
			const bnd = this._gazeBounds(group);
			let tx = 0, ty = 0;
			if (this._pointer.seen && rect && rect.width > 0 && rect.height > 0) {
				const cx = rect.left + rect.width / 2;
				const cy = rect.top + rect.height * p.eyeCenterY;
				const dx = this._pointer.x - cx;
				const dy = this._pointer.y - cy;
				if (Math.hypot(dx, dy) > p.deadzonePx) {
					const nx = clamp(dx / (rect.width / 2), -1, 1);
					const ny = clamp(dy / (rect.height / 2), -1, 1);
					tx = nx >= 0 ? nx * bnd.maxX : nx * -bnd.minX;
					ty = ny >= 0 ? ny * bnd.maxY : ny * -bnd.minY;
				}
			}
			tx *= p.followScale;
			ty *= p.followScale;
			tx = clamp(tx, bnd.minX, bnd.maxX);
			ty = clamp(ty, bnd.minY, bnd.maxY);
			if (bnd.ellipse) {
				const ax = tx >= 0 ? (bnd.maxX || 1) : (-bnd.minX || 1);
				const ay = ty >= 0 ? (bnd.maxY || 1) : (-bnd.minY || 1);
				const nx = tx / ax, ny = ty / ay;
				const r = Math.hypot(nx, ny);
				if (r > 1) { tx /= r; ty /= r; }
			}
			group.target.x = tx;
			group.target.y = ty;
			group.offset.x += (tx - group.offset.x) * p.ease;
			group.offset.y += (ty - group.offset.y) * p.ease;
			group.offset.x = clamp(group.offset.x, bnd.minX, bnd.maxX);
			group.offset.y = clamp(group.offset.y, bnd.minY, bnd.maxY);
			for (const layer of group.layers) {
				const g = this.layerEls.get(layer.id);
				if (!g || this._emotion?.get(layer.id)?.keep || g.getAttribute('visibility') === 'hidden') { if (g) this._setGazeTransform(layer, this._gazeBaseTransform(layer, group)); continue; }
				const dx = group.offset.x;
				const dy = group.offset.y;
				const extra = `translate(${dx.toFixed(3)}, ${dy.toFixed(3)})`;
				this._setGazeTransform(layer, `${this._gazeBaseTransform(layer, group)} ${extra}`.trim());
			}
		}
		if (this._listeners.has('gaze')) this._emit('gaze', this.getGazeState());
	}

	getAnimBindings() {
		return {
			segments: this.segments.describe(),
			autoplay: Array.isArray(this.animations?.play) ? [...this.animations.play] : [],
			active: this.actions.activeNames()
		};
	}

	_pivotOf(layer, pivot) {
		if (pivot === 'place') {
			const href = this._hrefOf(layer, this._resolveVariant(layer));
			const p = this.layout?.parts?.[href]?.place || this.image?.elements?.[href]?.box;
			if (Array.isArray(p) && p.length >= 4) return [p[0] + p[2] / 2, p[1] + p[3] / 2];
		}
		return layer.anchor || [this.canvas.width / 2, 0];
	}

	_basePositionOf(layer) {
		const href = this._hrefOf(layer, this._resolveVariant(layer));
		const p = this.layout?.parts?.[href]?.place || this.image?.elements?.[href]?.box;
		if (Array.isArray(p) && p.length >= 4) return [p[0] + p[2] / 2, p[1] + p[3] / 2];
		return [this.canvas.width / 2, this.canvas.height / 2];
	}

	_blinkTick(t) {
		const b = this._blink;
		if (!b?.enabled || !this._blinkMachines.size) return;
		let changed = false;

		if (b.pattern) {
			const now = ((t % b.pattern.loopMs) + b.pattern.loopMs) % b.pattern.loopMs;
			let states = null;
			for (const step of b.pattern.steps) if (step.at <= now) states = step.states;
			if (states) {
				for (const [id, m] of this._blinkMachines) {
					const want = states[id];
					if ((want === 'open' || want === 'closed') && m.state !== want) {
						m.state = want;
						changed = true;
					}
				}
			}
		} else {
			for (const m of this._blinkMachines.values()) {
				const p = m.timing;
				const tt = t + (Number(p.phaseMs) || 0);
				if (m.state === 'open') {
					if (tt - m.lastAt >= p.intervalMs) {
						m.state = 'closed';
						m.closedAt = tt;
						m.lastAt = tt;
						m.pendingExtra = Math.random() < (p.doubleBlinkChance || 0);
						changed = true;
					}
				} else if (m.state === 'closed') {
					if (tt - m.closedAt < p.closeMs) continue;
					m.state = m.pendingExtra ? 'gap' : 'open';
					m.pendingExtra = false;
					if (m.state === 'gap') m.gapAt = tt;
					changed = true;
				} else if (m.state === 'gap') {
					if (tt - m.gapAt >= p.doubleBlinkGapMs) {
						m.state = 'closed';
						m.closedAt = tt;
						changed = true;
					}
				}
			}
		}
		if (changed) this._applyBlinkVisibility();
	}

	_layersInDrawOrder() {
		const byId = new Map((this.image.layers || []).map((l) => [l.id, l]));
		return (this._layoutOrder || []).map((id) => byId.get(id)).filter(Boolean);
	}

	_mergeLayoutVariants() {
		const bindings = this.layout?.bindings || {};
		const layers = this.image.layers || [];
		const byId = new Map(layers.map((l) => [l.id, l]));
		for (const [id, bind] of Object.entries(bindings)) {
			const layer = byId.get(id);
			if (!layer) continue;
			const variants = bind?.variants && typeof bind.variants === 'object'
				? { ...bind.variants } : null;
			if (!variants) {
				if (!layer.part && bind?.part) layer.part = bind.part;
				continue;
			}
			let def = bind.default;
			if (def == null || !variants[def]) def = Object.keys(variants)[0] || null;
			layer.variants = variants;
			layer.default = def;
			if (!layer.part && def) layer.part = variants[def];
		}
		return this;
	}

	_afterSkeletonChange() { this._renderAllLayers(); return this; }

	listBones()          { return this.skeleton.listBones(); }
	listBoneGroups()     { return this.skeleton.listGroups(); }
	boneOfLayer(id)      { return this.skeleton.boneOfLayer(id); }
	getBoneState(id)     { return this.skeleton.getBoneState(id); }
	getGroupState(id)    { return this.skeleton.getGroupState(id); }
	getSkeletonState()   { return this.skeleton.describe(); }
	skeletonSnapshot()   { return this.skeleton.snapshot(); }
	restoreSkeleton(snap){ this.skeleton.restore(snap); return this._afterSkeletonChange(); }

	setBoneTransform(id, patch = {}) {
		return this.skeleton.setBone(id, patch) ? this._afterSkeletonChange() : false;
	}
	patchBoneTransform(id, patch = {}) {
		return this.skeleton.patchBone(id, patch) ? this._afterSkeletonChange() : false;
	}
	rotateBone(id, deg) { return this.patchBoneTransform(id, { rotation: deg }); }
	setBoneFlip(id, opts = {}) { return this.setBoneTransform(id, opts); }
	flipBoneX(id, on) {
		return on === undefined
			? this.patchBoneTransform(id, { flipX: true })
			: this.setBoneTransform(id, { flipX: !!on });
	}
	flipBoneY(id, on) {
		return on === undefined
			? this.patchBoneTransform(id, { flipY: true })
			: this.setBoneTransform(id, { flipY: !!on });
	}
	setBoneScale(id, sx, sy = sx) { return this.setBoneTransform(id, { scaleX: sx, scaleY: sy }); }
	setBoneTranslate(id, dx, dy) { return this.setBoneTransform(id, { dx, dy }); }
	resetBone(id) { return this.skeleton.resetBone(id) ? this._afterSkeletonChange() : false; }

	setGroupTransform(id, patch = {}) {
		return this.skeleton.setGroup(id, patch) ? this._afterSkeletonChange() : false;
	}
	patchGroupTransform(id, patch = {}) {
		return this.skeleton.patchGroup(id, patch) ? this._afterSkeletonChange() : false;
	}
	rotateGroup(id, deg) { return this.patchGroupTransform(id, { rotation: deg }); }
	setGroupFlip(id, opts = {}) { return this.setGroupTransform(id, opts); }
	flipGroupX(id, on) {
		return on === undefined
			? this.patchGroupTransform(id, { flipX: true })
			: this.setGroupTransform(id, { flipX: !!on });
	}
	flipGroupY(id, on) {
		return on === undefined
			? this.patchGroupTransform(id, { flipY: true })
			: this.setGroupTransform(id, { flipY: !!on });
	}
	setGroupScale(id, sx, sy = sx) { return this.setGroupTransform(id, { scaleX: sx, scaleY: sy }); }
	resetGroup(id) { return this.skeleton.resetGroup(id) ? this._afterSkeletonChange() : false; }

	applySkeletonPatch(patch = {}) {
		this.skeleton.applyPatch(patch);
		return this._afterSkeletonChange();
	}
	resetSkeleton() { this.skeleton.resetAll(); return this._afterSkeletonChange(); }

	listActions() {
		return this.actions.list();
	}

	playAction(name, t) {
		return this.actions.play(name, t ?? this._nowT());
	}

	stopAction(name) {
		return this.actions.end(name, { t: this._nowT() });
	}

	isActionPlaying(name) {
		return this.actions.isPlaying(name);
	}

	playIntroClips(ids) {
		return this.actions.playIntro(ids);
	}

	_resetFigure() {
		this.figureEl?.setAttribute('transform', '');
	}

	pause() {
		this._running = false;
		cancelAnimationFrame(this._rafId);
		return this;
	}

	start() {
		if (this._running) return this;
		this._running = true;
		this._t0 = performance.now() - this._lastFrameT;
		for (const m of this._blinkMachines.values()) {
			m.lastAt = this._lastFrameT + (Number(m.timing.phaseMs) || 0);
		}
		const loop = (now) => {
			if (!this._running) return;
			const t = now - this._t0;
			this._lastFrameT = t;
			this._blinkTick(t);
			this._gazeTick(t);
			this.actions.update(t);
			this._rafId = requestAnimationFrame(loop);
		};
		this._rafId = requestAnimationFrame(loop);
		return this;
	}

	stop() {
		this._running = false;
		cancelAnimationFrame(this._rafId);
		this.actions?.cancelAll();
		this._resetFigure();
		return this;
	}

	destroy() {
		this.stop();
		this._pointerHost?.removeEventListener('pointerdown', this._onPointerDown);
		const target = globalThis.window || globalThis.document;
		target.removeEventListener?.('pointermove', this._onPointerMove);
		target.removeEventListener?.('pointerup', this._onPointerUp);
		target.removeEventListener?.('pointercancel', this._onPointerCancel);
		this._listeners.clear();
		this.layerEls.clear();
		this.layerMap.clear();
		this.segments.clear();
		this._gazeExtras.clear();
		this.skeleton.resetAll();
		this._resetFigure();
		for (const n of this._mountedNodes || []) n.remove();
		this._mountedNodes = [];
		this.paperEl?.remove();
		this.figureEl = null;
		this.paperEl = null;
	}
}