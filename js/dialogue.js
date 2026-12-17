import { renderBBCodeDom, hasBBCode } from './sopp_bbcode.js';
//-- 关于为什么专门搞一个BBCode出来：
//--     有下游开发者有格式变化之需求，比如加粗等；
//--     同时网络安全需求不得直接写入HTML……
//--     目前的考量：bbcode提供基础样式解析，有什么复杂场景请使用[container=<id>]和<0的秒数
//--     然后再document.querySelector(......) 通过JS插入目标内容。
//--     表单不建议使用给定的 [prev][next]等，建议全权交给[container]。中途保存请自备。
//--     （我本来就没想过在这里开发表单）
//--     然后，这个文件只负责调度对话相关模块哈，BBCode 解析由 sopp_bbcode.js 负责。
//-- 201207

const COLOR_RE = /^#[0-9a-f]{3,8}$/i;

const LINE_ORDERS = new Set(['sequence', 'random', 'shuffle']);
function normalizeLineOrder(v) {
	return typeof v === 'string' && LINE_ORDERS.has(v) ? v : null;
}

const hasOwn = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);

function normalizeContent(raw) {
	if (raw == null) return null;
	if (Array.isArray(raw)) {
		const list = raw.map((v) => (v == null ? null : String(v)));
		return list.some((v) => v != null && v.trim() !== '') ? list : null;
	}
	const s = String(raw);
	return s.trim() === '' ? null : s;
}

function toSeconds(v) {
	if (v == null || v === '') return null;
	const n = Number(v);
	return Number.isFinite(n) && n !== 0 ? n : null;
}

function holdListOf(raw, count = 1) {
	if (raw == null) return null;
	if (Array.isArray(raw)) return raw.map(toSeconds);
	const one = toSeconds(raw);
	return Array.from({ length: Math.max(1, count) }, () => one);
}

function normalizeHolds(entry, count = 1) {
	return holdListOf(
		entry?.holdSeconds ?? entry?.seconds ?? entry?.durations ?? null, count
	);
}

function holdMsOf(sec, defaultMs) {
	return sec == null ? defaultMs : sec * 1000;
}

function poolNode(lines, path) {
	return String(path || '').split('.')
		.reduce((obj, key) => (obj == null ? undefined : obj[key]), lines);
}

function nodeEntries(node, subKey) {
	if (Array.isArray(node)) return node.filter(isLine);
	if (!node || typeof node !== 'object') return [];
	if (subKey && Array.isArray(node[subKey])) return node[subKey].filter(isLine);
	const out = [];
	for (const v of Object.values(node)) {
		if (Array.isArray(v)) out.push(...v.filter(isLine));
		else if (isLine(v)) out.push(v);
	}
	return out;
}

function isLine(e) {
	if (typeof e === 'string') return true;
	return !!e && typeof e === 'object' && !Array.isArray(e)
		&& (hasOwn(e, 'content') || hasOwn(e, 'emotion'));
}

export class Dialogue {
	constructor({ host, persona, charMs, holdMs, gapMs, expressions,
								enableBbcode = false, buttons = {},
								lineOrder = 'sequence', lineOrderByPool = {} }) {
		if (!host) throw new Error('Dialogue 需要 host 容器');
		if (!persona?.lines || !persona?.triggers) {
			throw new Error('Dialogue 需要完整的 persona.json（lines / triggers）');
		}
		this.host = host;
		this.persona = persona;
		this.charMs = charMs ?? persona.bubble?.charMs ?? 42;
		this.holdMs = holdMs ?? persona.bubble?.holdMs ?? 2600;
		this.gapMs = Number.isFinite(gapMs) ? gapMs : 120;
		this.accent = COLOR_RE.test(persona.bubble?.accent || '')
			? persona.bubble.accent
			: '#443399';

		this.expressions = Array.isArray(expressions)
			? [...new Set(expressions.filter((x) => typeof x === 'string' && x && x !== '--random'))]
			: [];

		this._cursor = new Map();
		this.lineOrder = 'sequence';
		this.lineOrderByPool = Object.create(null);
		this._shuffleBags = new Map();
		this.setLineOrder(lineOrder, lineOrderByPool);
		this._typeTimer = 0;
		this._hideTimer = 0;
		this._seqTimer = 0;
		this._playToken = 0;
		this._currentHoldMs = this.holdMs;
		this._visible = false;
		this.enableBbcode = !!enableBbcode;
		this.buttons = buttons || {};
		this._seqState = null;
		this._onDone = null;
		this._hidden = false;
		this._closed = false;
		this._bbcodeRendered = false;
		this._fadeTimer = 0;
		this.onSequenceEnd = null;

		this._packs = [];
		this._packSignature = '';
		this._packVars = {};

		this.vars = this._buildVars();
		this.bubble = this._createBubble();
	}

	_buildVars() {
		const raw = {
			name: this.persona.name || '',
			id: this.persona.id || '',
			...(this.persona.profile || {}),
			...(this.persona.variables || {})
		};
		const vars = {};
		for (const [k, v] of Object.entries(raw)) {
			vars[k] = Array.isArray(v) ? v.join('、') : (v == null ? '' : String(v));
		}
		return vars;
	}

	_createBubble() {
		const el = document.createElement('div');
		el.className = 'sopp_dialogue_bubble';
		el.setAttribute('role', 'status');
		el.setAttribute('dir', 'auto');
		el.setAttribute('aria-live', 'polite');
		el.style.setProperty('--sopp_accent', this.accent);

		if (this.persona.bubble?.showNameplate !== false) {
			const plate = document.createElement('span');
			plate.className = 'sopp_dialogue_nameplate';
			plate.textContent = this.persona.name || this.persona.id || '';
			el.appendChild(plate);
			const br = document.createElement('br');
			el.appendChild(br);
		}

		//-- 小尖角 .sopp_dialogue_tail
		const tail = document.createElement('span');
		tail.className = 'sopp_dialogue_tail';
		el.appendChild(tail);

		//-- BBCode 白名单节点挂这里；纯文本输出时保持为空
		this.richNode = document.createElement('span');
		this.richNode.className = 'sopp_dialogue_text';
		el.appendChild(this.richNode);

		this.textNode = document.createTextNode('');
		el.appendChild(this.textNode);

		this._onBubbleClick = (event) => {
			const target = event.target;
			const btn = target && target.closest
				? target.closest('[data-sopp-action]') : null;
			if (!btn || !this.bubble.contains(btn)) return;
			event.preventDefault();
			this._runAction(btn.getAttribute('data-sopp-action'));
		};
		el.addEventListener('click', this._onBubbleClick);
		this.host.appendChild(el);
		return el;
	}

	_runAction(name) {
		switch (name) {
			case 'next': this.nextSegment(); break;
			case 'prev': this.prevSegment(); break;
			case 'close': this.close(); break;
			case 'hide': this.hide(); break;
			default: break;
		}
	}

	setBbcode(on) { this.enableBbcode = !!on; return this; }
	setButtons(buttons) { this.buttons = buttons || {}; return this; }
	setLineOrder(order, byPool) {
		if (order !== undefined) {
			const v = normalizeLineOrder(order);
			if (!v && order != null) {
				console.warn(`[SOPP] lineOrder「${String(order)}」配置无效。已回退到 sequence`);
			}
			this.lineOrder = v || 'sequence';
		}
		if (byPool !== undefined) {
			const out = Object.create(null);
			for (const [k, v] of Object.entries(byPool || {})) {
				const o = normalizeLineOrder(v);
				if (o) out[k] = o;
				else console.warn(`[SOPP] 台词池「${k}」的 lineOrder「${String(v)}」不支持，已忽略`);
			}
			this.lineOrderByPool = out;
		}
		this._shuffleBags.clear();
		return this;
	}

	getLineOrder() {
		return {
			lineOrder: this.lineOrder,
			byPool: { ...this.lineOrderByPool },
			bags: [...this._shuffleBags].map(([key, b]) => ({ key, left: b.list.length }))
		};
	}

	moveSegment(step = 1) {
		if (!Number.isInteger(step)) return false;
		const st = this._seqState;
		if (!st) return step > 0 ? this.close(false) : false;
		let i = st.i + step;
		if (i >= st.items.length) return this.close(false); //last
		if (i < 0) i = 0; // first
		this._clearSegmentTimers(); // reset timer
		return this._renderSegment(i);
	}

	nextSegment(step = 1) {
		if (!Number.isInteger(step) || step < 0) return false;
		return this.moveSegment(step);
	}

	prevSegment(step = 1) {
		if (!Number.isInteger(step) || step < 0) return false;
		return this.moveSegment(-step);
	}

	close(status=true) {
		this._cancelSequence();
		this._clearTimers();
		this.richNode?.replaceChildren();
		if (this.textNode) this.textNode.nodeValue = '';
		this._lastText = '';
		this._onDone = null;
		this._hidden = false;
		this._closed = true;
		this._bbcodeRendered = false;
		this._finishSpeech();
		this.onSequenceEnd?.();
		return status;
	}

	show() {
		if (this._closed) return false;
		this._hidden = false;
		this._show();
		if (!this._bbcodeRendered && this.textNode) {
			this.textNode.nodeValue = this._lastText || '';
		}
		this._scheduleHide();
		return true;
	}

	_clearSegmentTimers() {
		clearTimeout(this._seqTimer);
		this._seqTimer = 0;
		this._clearTimers();
	}

	_scheduleHide() {
		clearTimeout(this._hideTimer);
		this._hideTimer = 0;
		if (this._currentHoldMs < 0) return;
		this._hideTimer = setTimeout(() => {
			this._finishSpeech();
			const cb = this._onDone;
			this._onDone = null;
			cb?.();
		}, this._currentHoldMs);
	}

	_renderSegment(i) {
		const st = this._seqState;
		if (!st || i < 0 || i >= st.items.length) return false;
		st.i = i;
		const it = st.items[i];
		let ctx = st.opts?.context || {};
		if (typeof st.opts?.onSegment === 'function') {
			try { ctx = st.opts.onSegment(it.index, ctx) || ctx; }
			catch {}
		}
		if (it.silent) {
			this._speakSilence({ holdMs: it.holdMs, onDone: () => this._onSegmentDone() });
			return true;
		}
		const text = it.preRendered ? (it.raw ?? '') : this.render(it.raw ?? '', ctx);
		this._speak(text, { holdMs: it.holdMs, onDone: () => this._onSegmentDone() });
		return true;
	}

	_onSegmentDone() {
		const st = this._seqState;
		if (!st) { this.onSequenceEnd?.(); return; }
		if (st.i + 1 < st.items.length) {
			this._seqTimer = setTimeout(() => this._renderSegment(st.i + 1), this.gapMs);
		} else {
			this._seqState = null;
			this.onSequenceEnd?.();
		}
	}

	_setContent(text) {
		this.richNode?.replaceChildren();
		this.textNode.nodeValue = '';
		this._bbcodeRendered = false;
		if (!(this.enableBbcode && hasBBCode(text))) return false;
		try {
			this.richNode.replaceChildren(
				renderBBCodeDom(text, { buttons: this.buttons }, document)
			);
			this._bbcodeRendered = true;
		} catch (err) {
			console.error(err);
			this.richNode.replaceChildren();
			this._lastText = '出错了！';
			this.textNode.nodeValue = '出错了！';
		}
		return true;
	}

	setLinePacks(packs = []) {
		this._packs = (Array.isArray(packs) ? packs : []).map((p, i) => {
			const declared = hasOwn(p, 'hasEmotion');
			const hasEmotion = declared
				? !!p.hasEmotion
				: (hasOwn(p, 'emotion') && p.emotion !== undefined);
			return {
				id: String(p.id || `pack-${i}`),
				label: p.label || p.id || `pack-${i}`,
				priority: Number(p.priority) || 0,
				mode: p.mode || 'override',
				lines: p.lines || {},
				triggers: p.triggers || null,
				variables: p.variables || null,
				hasEmotion,
				emotion: p.emotion,
				emotionMode: p.emotionMode || 'random'
			};
		}).sort((a, b) => b.priority - a.priority);

		this._packSignature = this._packs
			.map((p) => `${p.id}:${p.priority}:${p.mode}`).join('|');
		this._shuffleBags.clear();
		this._packVars = {};
		for (const p of [...this._packs].reverse()) {
			if (p.variables && typeof p.variables === 'object') {
				for (const [k, v] of Object.entries(p.variables)) {
					this._packVars[k] = Array.isArray(v) ? v.join('、') : String(v);
				}
			}
		}
		return this;
	}

	trigger(key) {
		for (const p of this._packs) {
			const cfg = p.triggers?.[key];
			if (cfg) return cfg;
		}
		return this.persona.triggers?.[key] || null;
	}

	render(text, context = {}) {
		if (Array.isArray(text)) return text.map((t) => this.render(t ?? '', context));
		const vars = { ...this.vars, ...this._packVars, ...context };
		return String(text).replace(/\{([\w.]+)\}/g, (match, key) => {
			const value = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), vars);
			return value === undefined || value === null ? match : String(value);
		});
	}

	_orderOf(path, cfg) {
		return normalizeLineOrder(cfg?.order)
			|| this.lineOrderByPool?.[path]
			|| normalizeLineOrder(this.lineOrder)
			|| 'sequence';
	}

	_pickIndex(order, cursorKey, count, i) {
		if (order === 'random') return Math.floor(Math.random() * count);
		if (order !== 'shuffle') return i % count;
		let bag = this._shuffleBags.get(cursorKey);
		if (!bag || !bag.list.length || bag.count !== count) {
			const list = Array.from({ length: count }, (_, k) => k);
			for (let k = list.length - 1; k > 0; k--) {
				const j = Math.floor(Math.random() * (k + 1));
				[list[k], list[j]] = [list[j], list[k]];
			}
			if (count > 1 && list[0] === bag?.last) [list[0], list[1]] = [list[1], list[0]];
			bag = { list, count, last: bag?.last ?? null };
			this._shuffleBags.set(cursorKey, bag);
		}
		const picked = bag.list.shift();
		bag.last = picked;
		return picked;
	}

	_selectLine(cfg, context) {
		const path = cfg.pool || '';
		const subKey = cfg.indexBy && context[cfg.indexBy] != null
			? String(context[cfg.indexBy]) : '';

		const contribs = [];
		for (const pack of this._packs) {
			const entries = nodeEntries(poolNode(pack.lines, path), subKey);
			if (entries.length) contribs.push({ pack, entries });
		}
		const personaEntries = nodeEntries(poolNode(this.persona.lines, path), subKey);

		let entries;
		if (contribs.length) {
			const mode = contribs[0].pack.mode || 'override';
			const packEntries = contribs.flatMap((c) => c.entries);
			if (mode === 'append') entries = [...personaEntries, ...packEntries];
			else if (mode === 'mix' || mode === 'prepend') entries = [...packEntries, ...personaEntries];
			else entries = packEntries;
		} else {
			entries = personaEntries;
		}
		if (!entries.length) return null;

		const cursorKey = `${path}|${subKey}|${this._packSignature}`;
		const i = this._cursor.get(cursorKey) || 0;
		this._cursor.set(cursorKey, i + 1);
		const index = this._pickIndex(
			this._orderOf(path, cfg), cursorKey, entries.length, i
		);
		return {
			entry: entries[index],
			poolPath: path, subKey, index, cursorKey,
			packId: contribs.length ? contribs[0].pack.id : null
		};
	}

	_normalizeLine(entry) {
		if (typeof entry === 'string') {
			return { content: entry.trim() === '' ? null : entry,
							 holdSeconds: null,
							 hasEmotion: true, emotion: null, emotionBySegment: null,
							 mode: 'random' };
		}
		if (!isLine(entry)) return null;
		const raw = hasOwn(entry, 'content') ? entry.content : null;
		const content = normalizeContent(raw);
		const segmented = Array.isArray(content) && Array.isArray(entry.emotion);
		return {
			content,
			holdSeconds: normalizeHolds(entry, Array.isArray(content) ? content.length : 1),
			hasEmotion: hasOwn(entry, 'emotion'),
			emotion: entry.emotion,
			emotionBySegment: segmented ? entry.emotion : null,
			mode: entry.mode === 'cycle' ? 'cycle' : 'random'
		};
	}

	_cycleGlobal(current) {
		const pool = this.expressions.filter((n) => n !== '--random');
		if (!pool.length) return current || null;
		const i = pool.indexOf(current);
		return pool[(i + 1 + pool.length) % pool.length];
	}

	_randomGlobal(current) {
		const pool = this.expressions.filter((n) => n !== '--random');
		if (!pool.length) return null;
		const choices = pool.filter((n) => n !== current);
		const list = choices.length ? choices : pool;
		return list[Math.floor(Math.random() * list.length)];
	}

	_pickEmotion(spec, mode, cursorKey, context) {
		if (spec === null || spec === undefined) return null;
		const list = Array.isArray(spec) ? spec : [spec];
		if (!list.length) return null;
		let chosen;
		if (mode === 'cycle') {
			const i = this._cursor.get(cursorKey) || 0;
			this._cursor.set(cursorKey, i + 1);
			chosen = list[i % list.length];
		} else {
			chosen = list[Math.floor(Math.random() * list.length)];
		}
		if (chosen === '--cycle') return this._cycleGlobal(context?.expression);
		if (chosen === '--random') return this._randomGlobal(context?.expression);
		if (chosen && typeof chosen === 'object' && !Array.isArray(chosen)
				&& chosen.$expression === '--random') {
			return { ...chosen, $expression: this._randomGlobal(context?.expression) };
		}
		return chosen == null ? null : chosen;
	}

	_decideEmotions(line, sel, context) {
		if (!line.emotionBySegment) return null;
		const base = `${sel.poolPath}|${sel.subKey}|line:${sel.index}|emotion`;
		const list = line.emotionBySegment;
		const count = Array.isArray(line.content) ? line.content.length : 0;
		const out = [];
		for (let i = 0; i < count; i++) {
			const spec = i < list.length ? list[i] : null;
			const key = `${base}|seg:${i}`;
			out.push(Array.isArray(spec)
				? this._pickEmotion(spec, line.mode, key, context)
				: (spec == null ? null : this._pickEmotion([spec], 'random', key, context)));
		}
		return out;
	}

	_decideEmotion(line, sel, context) {
		const key = `${sel.poolPath}|${sel.subKey}|line:${sel.index}|emotion`;
		if (line.hasEmotion) {
			return {
				value: this._pickEmotion(line.emotion, line.mode, key, context),
				source: 'line'
			};
		}
		for (const pack of this._packs) {
			if (!pack.hasEmotion) continue;
			return {
				value: this._pickEmotion(pack.emotion, pack.emotionMode, `${pack.id}|${key}`, context),
				source: `pack:${pack.id}`
			};
		}
		return { value: null }; //-- 不指定表情就不改。至于之前是什么表情，请下游开发者考量。
	}

	resolve(key, context = {}) {
		const cfg = this.trigger(key);
		if (!cfg) return null;
		const sel = this._selectLine(cfg, context);
		if (!sel) return null;
		const line = this._normalizeLine(sel.entry);
		if (!line) return null;
		const emotions = this._decideEmotions(line, sel, context);
		const decided = emotions
			? { value: emotions[0] ?? null, source: 'line:segments' }
			: this._decideEmotion(line, sel, context);
		return {
			key,
			pool: sel.poolPath,
			subKey: sel.subKey,
			index: sel.index,
			pack: sel.packId,
			content: line.content,
			holdSeconds: line.holdSeconds,
			emotion: decided.value,
			emotions,
			emotionMode: line.mode,
			emotionSource: decided.source
		};
	}

	resolveEntry(entry, context = {}) {
		const line = this._normalizeLine(entry);
		if (!line) return null;
		const seq = (this._previewSeq = (this._previewSeq || 0) + 1);
		const sel = {
			poolPath: '__preview', subKey: '', index: seq,
			cursorKey: `preview:${seq}`, packId: null
		};
		const emotions = this._decideEmotions(line, sel, context);
		const decided = emotions
			? { value: emotions[0] ?? null, source: 'line:segments' }
			: this._decideEmotion(line, sel, context);
		return {
			key: 'preview',
			pool: '__preview', subKey: '', index: seq, pack: null,
			content: line.content,
			holdSeconds: line.holdSeconds,
			emotion: decided.value,
			emotions,
			emotionMode: line.mode,
			emotionSource: decided.source
		};
	}

	perform(decision, context = {}, opts = {}) {
		if (!decision) return null;
		if (decision.content == null) {
			this.hide();
			return null;
		}
		return this.say(decision.content, {
			context,
			holdSeconds: decision.holdSeconds ?? null,
			onSegment: opts.onSegment || null
		});
	}

	say(text, opts = {}) {
		this._cancelSequence();
		const count = Array.isArray(text) ? text.length : 1;
		const holds = holdListOf(opts.holdSeconds, count);
		if (Array.isArray(text) && typeof opts.onSegment === 'function')
			return this._speakSequenceSegmented(text, holds, opts);
		const rendered = this.render(text ?? '', opts.context || {});
		if (Array.isArray(rendered)) return this._speakSequence(rendered, holds);
		return this._speak(rendered, { holdMs: holdMsOf(holds?.[0] ?? null, this.holdMs) });
	}

	_speakSequenceSegmented(segments, holds, opts) {
		const items = segments.map((raw, index) => {
			const silent = raw == null || String(raw).trim() === '';
			return {
				index,
				raw: silent ? null : raw,
				silent,
				holdMs: holdMsOf(holds?.[index] ?? null, this.holdMs)
			};
		});
		if (!items.length) { this.close(); return ''; }
		const preview = items.map((it) => this.render(it.raw ?? '', opts.context || {}));
		this._cancelSequence();
		this._seqState = { items, i: 0, opts };
		this._renderSegment(0);
		return preview;
	}

	_speakSequence(segments, holds) {
		const items = segments.map((text, index) => {
			const silent = text == null || String(text).trim() === '';
			return {
				index,
				raw: silent ? '' : String(text),
				preRendered: true,
				silent,
				holdMs: holdMsOf(holds?.[index] ?? null, this.holdMs)
			};
		});
		if (!items.length) { this.close(); return ''; }
		this._cancelSequence();
		this._seqState = { items, i: 0, opts: {} };
		this._renderSegment(0);
		return items.map((it) => it.raw);
	}

	//-- 处理沉默。
	_speakSilence(opts = {}) {
		this._clearTimers();
		this._currentHoldMs = Number.isFinite(opts.holdMs) ? opts.holdMs : this.holdMs;
		this._onDone = opts.onDone || null;
		this._lastText = '';
		this._closed = false;
		this._hidden = false;
		this._bbcodeRendered = false;
		this.richNode?.replaceChildren();
		if (this.textNode) this.textNode.nodeValue = '';
		this._finishSpeech();
		this._scheduleHide();
		return '';
	}

	_speak(text, opts = {}) {
		this._clearTimers();
		this._currentHoldMs = Number.isFinite(opts.holdMs) ? opts.holdMs : this.holdMs;
		this._onDone = opts.onDone || null;
		this._lastText = text;
		this._closed = false;
		this._hidden = false;
		const instant = this._setContent(text);
		this._show();

		//-- 打字机效果的配置以角色为单位。
		//-- 有急事必须立刻显示全部内容的，第一建议改用专门的紧急元素呈现，第二建议sayInstant()。
		if (instant || this.charMs <= 0) {
			if (!instant) this.textNode.nodeValue = text;
			this._scheduleHide();
			return text;
		}

		let i = 0;
		const step = () => {
			this.textNode.nodeValue = text.slice(0, ++i);
			if (i < text.length) {
				this._typeTimer = setTimeout(step, this.charMs);
			} else {
				this._scheduleHide();
			}
		};
		step();
		return text;
	}

	sayInstant(text, holdMs = this.holdMs) {
		this._cancelSequence();
		this._clearTimers();
		const rendered = this.render(text ?? '', {});
		const content = Array.isArray(rendered) ? rendered.join('\n') : rendered;
		this._currentHoldMs = Number.isFinite(holdMs) ? holdMs : this.holdMs;
		this._onDone = null;
		this._lastText = content;
		this._closed = false;
		this._hidden = false;
		const instant = this._setContent(content);
		if (!instant) this.textNode.nodeValue = content;
		this._show();
		this._scheduleHide();
		return content;
	}

	skipTyping() {
		if (!this._typeTimer) return;
		clearTimeout(this._typeTimer);
		this._typeTimer = 0;
		this.textNode.nodeValue = this._lastText;
	}

	_show() {
		this._visible = true;
		this.bubble.classList.add('sopp_dialogue_visible');
		this.bubble.style.visibility = 'visible';
	}

	_finishSpeech() {
		this._visible = false;
		this.bubble.classList.remove('sopp_dialogue_visible');
		clearTimeout(this._fadeTimer);
		this._fadeTimer = setTimeout(() => {
			if (!this._visible) this.bubble.style.visibility = 'hidden';
		}, 230);
	}

	//-- 只隐藏，不清除内容。保留全部内容、冻结计时器、不推进序列；show() 恢复并重启计时。
	hide() {
		this._clearTimers();
		this._hidden = true;
		this._visible = false;
		this.bubble.classList.remove('sopp_dialogue_visible');
		this.bubble.style.visibility = 'hidden';
		return true;
	}

	_cancelSequence() {
		clearTimeout(this._seqTimer);
		this._seqTimer = 0;
		this._playToken++;
		this._seqState = null;
	}

	_clearTimers() {
		clearTimeout(this._typeTimer);
		clearTimeout(this._hideTimer);
		clearTimeout(this._fadeTimer);
		this._typeTimer = 0;
		this._hideTimer = 0;
		this._fadeTimer = 0;
	}

	destroy() {
		this._cancelSequence();
		this._clearTimers();
		this.bubble.removeEventListener?.('click', this._onBubbleClick);
		document.removeEventListener?.('pointerdown', this._onDocPointerDown, true);
		document.removeEventListener?.('click', this._onDocClick, true);
		this.richNode?.replaceChildren();
		this.bubble.remove();
	}
}
