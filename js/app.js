import { CharacterModel, SOPP_DOM } from './character-model.js';
import { Dialogue } from './dialogue.js';
import { sopp_bbcode2html, validateContainerId, SOPP_CONTAINER_PREFIX } from './sopp_bbcode.js';
import { Schedule, ScheduleOverlay, forcedPartsFromQuery, matchesWhen, nowParts } from './schedule.js';

const PATHS = Object.freeze({
	root: new URL('../', import.meta.url),
	config: 'config.json',
	manifest: 'characters/manifest.json',
	characters: 'characters/',
	files: Object.freeze({
		image: 'image.json',
		animations: 'animations.json',
		persona: 'persona.json',
		gaze: 'gaze.json',
		actions: 'actions.json',
		skeleton: 'skeleton.json',
		schedule: 'schedule.json',
		layout: 'layout.json',
		art: 'character.png',
		layoutDefs: 'layout-defs.json',
		artDefs: 'character.svg',
		layoutFlat: 'layout-flat.json',
		artFlat: 'character-flat.svg'
	})
});

const SOURCE_FILES = Object.freeze({
	defs: { layout: PATHS.files.layoutDefs, art: PATHS.files.artDefs },
	flat: { layout: PATHS.files.layoutFlat, art: PATHS.files.artFlat },
	png:  { layout: PATHS.files.layout,    art: PATHS.files.art }
});

const DEFAULT_CONFIG = {
	model: "demo",
	size: [400, 600],
	ignore_mouse: false,
	render: { mode: 'png' },
	gaze: { enabled: true, mode: 'mouse' },
	dialogue: {
		speak: true,
		enable_bbcode: false, 
		lineOrder: 'random',
		lineOrderByPool: {},
		buttons: {
			close: { text: 'Close' },
			hide: { text: 'Hide' },
			next: { text: 'Next' },
			prev: { text: 'Prev' }
		}
	},
	actions: { enabled: true },
	skeleton: { enabled: true },
	schedule: { enabled: true, pollMs: 60000 }
};

const DOM = SOPP_DOM;
const ROOT = PATHS.root;
const STAGE_ID = DOM.stage;

const SOPP_GLOBALS = Object.freeze([
	'sopp_start', 'sopp_pause', 'sopp_quit', 'sopp_reload', 'sopp_switchToCharacter',
	'sopp_applyConfig', 'sopp_getConfig',
	'sopp_nowis', 'sopp_realnow',
	'sopp_setEmotion', 'sopp_clearEmotion', 'sopp_getEmotion',
	'sopp_setExpression', 'sopp_listExpressions', 'sopp_getExpressionMap',
	'sopp_applyContent', 'sopp_say',
	'sopp_setBone', 'sopp_setBoneGroup', 'sopp_rotateBone', 'sopp_rotateBoneGroup',
	'sopp_flipGroupX', 'sopp_getSkeleton', 'sopp_resetSkeleton',
	'sopp_getGazeMode', 'sopp_setGazeMode', 'sopp_getGazeParams', 'sopp_setGazeParams',
	'sopp_getGazeState', 'sopp_setPointer', 'sopp_clearPointer',
	'sopp_lookAt', 'sopp_clearLookAt', 'sopp_setIgnoreMouse', 'sopp_getIgnoreMouse',
	'sopp_setCanvasSize', 'sopp_dialogue_next', 'sopp_dialogue_prev', 'sopp_dialogue_move',
	'sopp_dialogue_close', 'sopp_dialogue_hide', 'sopp_dialogue_show',
	'sopp_bbcode2html', 'sopp_getContainerId', 'sopp', '__sopp'
]);

function mergeConfig(base, patch) {
	const out = Array.isArray(base) ? [...base] : { ...base };
	for (const [k, v] of Object.entries(patch || {})) {
		const prev = base?.[k];
		out[k] = (v && typeof v === 'object' && !Array.isArray(v)
			&& prev && typeof prev === 'object' && !Array.isArray(prev))
			? mergeConfig(prev, v)
			: (Array.isArray(v) ? [...v] : v);
	}
	return out;
}

function canvasOf(image, config) {
	const w = Number(config.size?.[0]) || Number(image.canvas?.width) || 400;
	const h = Number(config.size?.[1]) || Number(image.canvas?.height) || 600;
	return { ...(image.canvas || {}), width: w, height: h, viewBox: `0 0 ${w} ${h}` };
}

function skeletonFileOf(files) {
	const s = files?.skeleton;
	if (s === false || s === null) return null;
	return typeof s === 'string' && s ? s : PATHS.files.skeleton;
}

async function fetchText(path) {
	const res = await fetch(new URL(path, ROOT));
	if (!res.ok) throw new Error(`加载 ${path} 失败：HTTP ${res.status}`);
	return res.text();
}

async function readOptional(path, fallback) {
	try { return JSON.parse(await fetchText(path)); }
	catch { return fallback; }
}

function showError(message) {
	console.error(message);
	//-- 取消注释以启用，让界面直接显示错误信息
	// const tip = document.createElement('div');
	// tip.setAttribute('class', DOM.tooltipError);
	// tip.textContent = `加载失败：${message}`;
	// document.body.appendChild(tip);
}

let sopp_booting = false;

async function boot(options = {}) {
	if (sopp_booting) return false;
	sopp_booting = true;
	try {
		return await bootOnce(options);
	} finally {
		sopp_booting = false;
	}
}


function pageConfig() {
	let raw;
	try {
		raw = typeof sopp_config !== 'undefined' ? sopp_config : globalThis?.sopp_config;
	} catch (err) {
		console.warn('[SOPP] 读前端变量 sopp_config 失败。', err?.message ?? err);
		return null;
	}
	if (raw == null) return null;
	if (typeof raw !== 'object' || Array.isArray(raw)) {
		console.warn('[SOPP] 读前端变量出错：类型错误。');
		return null;
	}
	return raw;
}

async function bootOnce({ configPatch = null, forced = null, character = null } = {}) {
	const diskConfig = await readOptional(PATHS.config, {});
	const config = mergeConfig(mergeConfig(mergeConfig(DEFAULT_CONFIG, diskConfig), pageConfig()), configPatch || {});
	let forcedParts = forced || null;

	const loadText = (p) => fetchText(p);
	const loadJson = (p, fb) => readOptional(p, fb);

	const manifest = JSON.parse(await loadText(PATHS.manifest));
	const wanted = character || config.model;
	const list = manifest.available || [];
	const char = list.find((c) => c.id === wanted)
		|| list.find((c) => c.id === manifest.default)
		|| list[0] || null;
	if (!char) throw new Error('[SOPP] 角色清单里没有可用角色');

	const mode = config.render?.mode || 'png';
	if (!SOURCE_FILES[mode]) throw new Error(`[SOPP] 未知的渲染模式：${mode}`);

	const base = `${PATHS.characters}${char.folder}/`;
	const assetBase = new URL(base, ROOT);
	const files = char.files || {};
	const layoutName = files.layouts?.[mode] || SOURCE_FILES[mode].layout;
	const artName = files.art?.[mode]
		|| SOURCE_FILES[mode].art;

	let layoutText;
	layoutText ??= await loadText(base + layoutName);
	const layout = JSON.parse(layoutText);

	const [imageText, animationsText, personaText] = await Promise.all([
		loadText(base + (files.image || PATHS.files.image)),
		loadText(base + (files.animations || PATHS.files.animations)),
		loadText(base + (files.persona || PATHS.files.persona))
	]);

	const image = JSON.parse(imageText);

	let svgText = null, flatText = null;
	if (image.source.kind === 'svg-defs') {
		svgText = await loadText(base + (files.art?.defs || artName));
	} else if (image.source.kind === 'svg-flat') {
		flatText = await loadText(base + artName);
	}

	const gazeSpec = config.gaze?.enabled === false
		? null
		: await loadJson(base + (files.gaze || PATHS.files.gaze), null);
	const actionsSpec = config.actions?.enabled === false
		? { actions: {} }
		: await loadJson(base + (files.actions || PATHS.files.actions), null);

	const skeletonName = skeletonFileOf(files);
	const skeletonSpec = config.skeleton?.enabled === false || !skeletonName
		? null
		: await loadJson(base + skeletonName, null);

	const animations = JSON.parse(animationsText);
	const persona = JSON.parse(personaText);
	image.canvas = canvasOf(image, config);

	const model = new CharacterModel({
		stage: document.getElementById(STAGE_ID),
		svgText,
		flatText,
		layout,
		assetBase,
		image,
		animations,
		gazeSpec,
		gazeConfig: config.gaze || {},
		actionsSpec,
		skeletonSpec,
		appConfig: config
	});

	const dialogue = new Dialogue({
		host: document.getElementById(DOM.app),
		persona,
		expressions: model.listExpressions(),
		enableBbcode: config.dialogue?.enable_bbcode === true,
		buttons: config.dialogue?.buttons || {},
		lineOrder: config.dialogue?.lineOrder,
		lineOrderByPool: config.dialogue?.lineOrderByPool
	});

	let interactionLock = false;
	dialogue.onSequenceEnd = () => { interactionLock = false; };

	model.mount();

	let speak = config.dialogue?.speak !== false;
	let scheduleRef = null;
	let overlayRef = null;
	const context = (extra = {}) => ({
		region: '',
		expression: model.getExpression(),
		expressionLabel: model.getExpressionLabel(),
		...extra
	});

	function personaDatePacks(parts) {
		return (persona.specialDays || []).map((s, i) => ({ s, i }))
			.filter(({ s }) => s.when && matchesWhen(s.when, parts))
			.map(({ s, i }) => ({
				id: `persona:${s.id || i}`,
				label: s.label || s.id || `special-${i}`,
				priority: Number(s.priority ?? 0),
				mode: s.mode || 'mix',
				lines: s.lines || {},
				triggers: s.triggers || null,
				variables: s.variables || null,
				hasEmotion: Object.prototype.hasOwnProperty.call(s, 'emotion'),
				...(Object.prototype.hasOwnProperty.call(s, 'emotion') ? { emotion: s.emotion } : {}),
				emotionMode: s.emotionMode || 'random'
			}));
	}

	function applyLinePacks(schedulePacks = [], parts) {
		dialogue.setLinePacks([
			...schedulePacks,
			...personaDatePacks(parts || scheduleRef?.nowParts() || forcedParts || nowParts())
		]);
	}

	applyLinePacks([], forcedParts || nowParts());

	function applyDecision(decision, ctx, doSpeak) {
		if (!decision) return null;

		
		const apply = (em) => {
			if (em == null) return;
			try {
				model.applyEmotion(em);
			} catch (err) {
				console.warn('[SOPP] 台词表情应用失败：', err.message);
			}
		};
		const refresh = (c) => {
			c.expression = model.getExpression();
			c.expressionLabel = model.getExpressionLabel();
			return c;
		};

		if (Array.isArray(decision.emotions)) {
			apply(decision.emotions[0]);
			refresh(ctx);
			if (doSpeak) dialogue.perform(decision, ctx, {
				onSegment: (i, c) => {
					if (i > 0) apply(decision.emotions[i]);
					return refresh(c);
				}
			});
		} else {
			apply(decision.emotion);
			refresh(ctx);
			if (doSpeak) dialogue.perform(decision, ctx);
		}
		return decision;
	}

	function dispatch(key, extra = {}) {
		if (interactionLock) return null;
		const ctx = context(extra);
		return applyDecision(dialogue.resolve(key, ctx), ctx, speak);
	}

	function applyContent(entry, opts = {}) {
		interactionLock = entry?.long_interaction === true;
		const ctx = context(opts.context || {});
		const decision = dialogue.resolveEntry(entry, ctx);
		if (!decision) {
			console.warn('[SOPP] applyContent：用法不当');
			return null;
		}
		return applyDecision(decision, ctx, true);
	}

	model.on('tap', (payload) => {
		if (interactionLock) { payload.expressionHandled = true; return; }
		const decision = dispatch(`tap:${payload.region}`, { region: payload.region });
		payload.expressionHandled = !!decision;
	});

	model.on('say', ({ entry }) => {
		if (entry != null) applyContent(entry);
	});

	const buttonHost = document.getElementById(DOM.actionButtons);
	for (const { name, def } of model.listActions()) {
		if (!def.ui?.button) continue;
		const btn = document.createElement('button');
		btn.className = DOM.actionButton;
		btn.type = 'button';
		btn.textContent = def.ui.label || def.label || name;
		btn.setAttribute('aria-label', `${def.label || name}（${char.name}）`);
		btn.addEventListener('click', () => model.playAction(name));
		buttonHost?.appendChild(btn);
	}

	const stageEl = document.getElementById(STAGE_ID);
	const actionButtons = () => Array.from(document.querySelectorAll(`.${DOM.actionButton}`));

	model.start();

	const introAnimation = persona.introAnimation ?? null;
	const resolveIntroAnimation = (spec) => {
		if (typeof spec === 'string') return [spec];
		if (!Array.isArray(spec) || !spec.length) return [];
		const pick = spec[Math.floor(Math.random() * spec.length)];
		if (typeof pick === 'string') return [pick];
		if (Array.isArray(pick)) return pick.filter((x) => typeof x === 'string');
		return [];
	};
	model.playIntroClips(resolveIntroAnimation(introAnimation));
	dispatch('intro');

	
	const scheduleName = files.schedule === false ? null : (files.schedule || PATHS.files.schedule);
	if (config.schedule?.enabled !== false && scheduleName) {
		const spec = await loadJson(base + scheduleName, null);
		if (spec?.rules?.length) {
			const overlay = new ScheduleOverlay(
				document.getElementById(DOM.scheduleOverlay), assetBase
			);
			overlayRef = overlay;
			overlay.setDefaultBehavior(spec.onClick || 'ignore');
			const schedule = new Schedule({
				spec,
				at: forcedParts,
				pollMs: config.schedule?.pollMs ?? 60000
			});
			
			overlay.on('click', ({ behavior, action: act, rule }) => {
				if (behavior === 'summon' || behavior === 'summon_and_back') {
					schedule.requestSummon(rule, act, behavior);
				}
			});
			schedule.on('summon', ({ expression }) => {
				if (!expression) return;
				try { model.setExpression(expression); } catch { /* 角色没配该表情就跳过 */ }
			});
			schedule.on('change', ({ active, action, rule, packs, at }) => {
				applyLinePacks(packs, at);
				if (active) {
					model.stop();
					dialogue.hide();
					stageEl.style.visibility = 'hidden';
					for (const btn of actionButtons()) btn.disabled = true;
					
					overlay.show(action || { text: '角色暂时不在哦～' }, rule);
				} else {
					overlay.hide();
					stageEl.style.visibility = '';
					for (const btn of actionButtons()) btn.disabled = false;
					model.start();
				}
			});
			schedule.start();
			scheduleRef = schedule;
		}
	}

	function quit() {
		scheduleRef?.stop();
		overlayRef?.destroy();
		overlayRef?.hide();
		dialogue.destroy();
		model.destroy();
		for (const btn of actionButtons()) btn.remove();
		document.querySelectorAll(`.${DOM.tooltipError}`).forEach((n) => n.remove());
		stageEl.style.visibility = '';
		const overlayEl = document.getElementById(DOM.scheduleOverlay);
		if (overlayEl) { overlayEl.hidden = true; overlayEl.replaceChildren(); }
		for (const key of SOPP_GLOBALS) delete window[key];
		return true;
	}

	async function reload(opts = {}) {
		if (sopp_booting) return false;
		const latest = window.sopp_reload;
		if (latest && latest !== reload) return latest(opts);
		try {
			quit();
			const ok = await boot({
				character: opts.character || null,
				configPatch: opts.keepConfig ? { ...config } : null,
				forced: opts.keepTime ? forcedParts : null
			});
			return ok !== false;
		} catch (err) {
			try { quit(); } catch {}
			window.sopp_reload = reload;
			showError(`[SOPP] 重启失败：${err?.message ?? err}`);
			return false;
		}
	}

	window.sopp_switchToCharacter = (id, opts = {}) => {
		if (typeof id !== 'string' || !id
				|| !(manifest.available || []).some((c) => c?.id === id)) {
			console.warn(`[SOPP] sopp_switchToCharacter：manifest 里没有角色「${String(id)}」`);
			return false;
		}
		const extra = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
		return reload({ ...extra, character: id });
	};

	function applyConfig(patch = {}) {
		const next = mergeConfig(config, patch || {});
		for (const k of Object.keys(config)) delete config[k];
		Object.assign(config, next);

		const [w, h] = Array.isArray(config.size) ? config.size : [400, 600];
		model.setCanvasSize(Number(w) || 400, Number(h) || 600);
		model.setIgnoreMouse(!!config.ignore_mouse);
		model.applyGazeConfig(config.gaze || {});
		if (patch.dialogue && 'speak' in patch.dialogue) speak = config.dialogue?.speak !== false;
		dialogue.setBbcode(config.dialogue?.enable_bbcode === true);
		dialogue.setButtons(config.dialogue?.buttons || {});
		if (patch.dialogue && ('lineOrder' in patch.dialogue
				|| 'lineOrderByPool' in patch.dialogue)) {
			dialogue.setLineOrder(config.dialogue?.lineOrder ?? 'sequence',
				config.dialogue?.lineOrderByPool ?? {});
		}
		if (Number.isFinite(patch.schedule?.pollMs)) scheduleRef?.setPollMs(patch.schedule.pollMs);
		if (patch.schedule && 'enabled' in patch.schedule) {
			if (config.schedule?.enabled === false) scheduleRef?.stop();
			else scheduleRef?.start();
		}

		const needsReload = ['model', 'render', 'skeleton', 'actions']
			.some((k) => patch[k] !== undefined);
		return needsReload ? { ...config, needsReload: true } : { ...config };
	}

	window.sopp_nowis = (v = {}) => {
		const parts = forcedPartsFromQuery(v && typeof v === 'object' ? v : {}) || null;
		forcedParts = parts;
		if (scheduleRef) scheduleRef.setForced(parts);
		else applyLinePacks([], parts);
		return parts;
	};
	window.sopp_realnow = () => {
		forcedParts = null;
		if (scheduleRef) scheduleRef.setForced(null);
		else applyLinePacks([], nowParts());
		return null;
	};

	window.sopp_quit = quit;
	window.sopp_pause = () => { model.pause(); scheduleRef?.stop(); return true; };
	window.sopp_start = () => { model.start(); scheduleRef?.start(); return true; };
	window.sopp_reload = reload;

	window.sopp_applyConfig = applyConfig;
	window.sopp_getConfig = () => ({ ...config });
	window.sopp_setCanvasSize = (w, h) => model.setCanvasSize(w, h);
	window.sopp_setEmotion = (v) => {
		if (typeof v === 'string') return model.applyEmotion(v);
		if (v && typeof v === 'object' && !Array.isArray(v) && '$expression' in v) {
			return model.applyEmotion(v);
		}
		return model.setEmotion(v);
	};
	window.sopp_setExpression = (name) => { model.setExpression(name); return model.getExpression(); };
	window.sopp_listExpressions = () => model.listExpressions();
	window.sopp_getExpressionMap = (name) => model.getExpressionMap(name);
	window.sopp_clearEmotion = (opts) => model.clearEmotion(opts);
	window.sopp_getEmotion = () => model.getEmotion();

	window.sopp_applyContent = applyContent;
	window.sopp_say = applyContent; 

	window.sopp_dialogue_next = (step=1) => dialogue.nextSegment(step);
	window.sopp_dialogue_prev = (step=1) => dialogue.prevSegment(step);
	window.sopp_dialogue_move = (step=1) => dialogue.moveSegment(step);
	window.sopp_dialogue_close = (status) => dialogue.close(status);
	window.sopp_dialogue_hide = () => dialogue.hide();
	window.sopp_dialogue_show = () => dialogue.show();

	window.sopp_bbcode2html = (src, opts = {}) => sopp_bbcode2html(src, {
		buttons: opts.buttons ?? config.dialogue?.buttons ?? {},
		...opts
	});
	window.sopp_getContainerId = (short) => SOPP_CONTAINER_PREFIX + validateContainerId(short);

	window.sopp_setBone = (id, patch) => model.setBoneTransform(id, patch);
	window.sopp_setBoneGroup = (id, patch) => model.setGroupTransform(id, patch);
	window.sopp_rotateBone = (id, deg) => model.rotateBone(id, deg);
	window.sopp_rotateBoneGroup = (id, deg) => model.rotateGroup(id, deg);
	window.sopp_flipGroupX = (id, on) => model.flipGroupX(id, on);
	window.sopp_getSkeleton = () => model.getSkeletonState();
	window.sopp_resetSkeleton = () => model.resetSkeleton();

	window.sopp_getGazeMode = () => model.getGazeMode();
	window.sopp_setGazeMode = (mode) => model.setGazeMode(mode);
	window.sopp_getGazeParams = () => model.getGazeState().params;
	window.sopp_setGazeParams = (patch, group) => model.setGazeParams(patch, group ?? 'primary');
	window.sopp_getGazeState = () => model.getGazeState();
	window.sopp_setPointer = (x, y) => model.setPointer(x, y);
	window.sopp_clearPointer = () => model.clearPointer();
	window.sopp_lookAt = (x, y) => model.lookAt(x, y);
	window.sopp_clearLookAt = () => model.clearLookAt();
	window.sopp_setIgnoreMouse = (on) => model.setIgnoreMouse(on);
	window.sopp_getIgnoreMouse = () => model.getIgnoreMouse();

	const api = {
		model,
		dialogue,
		schedule: scheduleRef,
		overlay: overlayRef,
		setEmotion: window.sopp_setEmotion,
		setExpression: window.sopp_setExpression,
		listExpressions: window.sopp_listExpressions,
		getExpressionMap: window.sopp_getExpressionMap,
		clearEmotion: window.sopp_clearEmotion,
		getEmotion: window.sopp_getEmotion,
		setBone: window.sopp_setBone,
		setBoneGroup: window.sopp_setBoneGroup,
		rotateBone: window.sopp_rotateBone,
		rotateBoneGroup: window.sopp_rotateBoneGroup,
		flipGroupX: window.sopp_flipGroupX,
		getSkeleton: window.sopp_getSkeleton,
		resetSkeleton: window.sopp_resetSkeleton,
		getGazeMode: window.sopp_getGazeMode,
		setGazeMode: window.sopp_setGazeMode,
		setGazeParams: window.sopp_setGazeParams,
		getGazeState: window.sopp_getGazeState,
		setPointer: window.sopp_setPointer,
		lookAt: window.sopp_lookAt,
		setIgnoreMouse: window.sopp_setIgnoreMouse,
		applyConfig,
		quit,
		reload,
		switchToCharacter: window.sopp_switchToCharacter,
		bbcode2html: window.sopp_bbcode2html,
		getContainerId: window.sopp_getContainerId,
		dialogueNext: window.sopp_dialogue_next,
		dialoguePrev: window.sopp_dialogue_prev,
		dialogueClose: window.sopp_dialogue_close,
		dialogueHide: window.sopp_dialogue_hide,
		dialogueShow: window.sopp_dialogue_show,
		setLineOrder: (order, byPool) => dialogue.setLineOrder(order, byPool),
		getLineOrder: () => dialogue.getLineOrder(),
		applyContent,
		introAnimation,
		playIntroClips: (ids) => model.playIntroClips(ids),
		previewResolve: (entry) => dialogue.resolveEntry(entry, context()),
		resumeSchedule: () => scheduleRef?.resume(),
		config,
		character: char.id,
		source: image.source.kind,
	};
	window.__sopp = api;
	window.sopp = api;
}

console.log('%c[SOPP] 此页面使用了「纸偶/SOPP」虚拟角色呈现程序 ——%c（Cy Sakarwei）\nKeyword: Sakarwei Paper Puppet', 'font-weight:bold', 'background:purple ;color: white');

boot().catch((err) => showError(err.message)); 