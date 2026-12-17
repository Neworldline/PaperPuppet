const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function zoneParts(date, timeZone) {
	let parts;
	try {
		parts = new Intl.DateTimeFormat('en-GB', {
			timeZone, hourCycle: 'h23',
			weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
			hour: '2-digit', minute: '2-digit'
		}).formatToParts(date);
	} catch {
		return partsFromLocalDate(date);
	}
	const get = (type) => parts.find((p) => p.type === type)?.value;
	const pad = (n) => String(n).padStart(2, '0');
	const year = Number(get('year')), month = Number(get('month')), day = Number(get('day'));
	return {
		weekday: WEEKDAY[get('weekday')] ?? 0,
		minute: Number(get('hour')) * 60 + Number(get('minute')),
		year, month, day,
		dateKey: `${year}-${pad(month)}-${pad(day)}`,
		monthDay: `${pad(month)}-${pad(day)}`
	};
}

function hhmm(s) {
	const m = String(s).match(/^(\d{1,2}):(\d{2})$/);
	if (!m) throw new Error(`时间格式应为 "HH:MM"，实际为 ${s}`);
	const h = Number(m[1]), mi = Number(m[2]);
	if (h > 23 || mi > 59) throw new Error(`时间越界：${s}`);
	return h * 60 + mi;
}

function partsFromLocalDate(date) {
	const pad = (n) => String(n).padStart(2, '0');
	const year = date.getFullYear(), month = date.getMonth() + 1, day = date.getDate();
	return {
		weekday: date.getDay(),
		minute: date.getHours() * 60 + date.getMinutes(),
		year, month, day,
		dateKey: `${year}-${pad(month)}-${pad(day)}`,
		monthDay: `${pad(month)}-${pad(day)}`
	};
}

function parseDateSpec(s) {
	const raw = String(s).trim().replace(/\//g, '-');
	const bad = () => { throw new Error(`日期格式应为 "MM-DD" 或 "YYYY-MM-DD"（或月日越界），实际为 ${s}`); };
	const valid = (mo, da) => mo >= 1 && mo <= 12 && da >= 1 && da <= 31;
	const m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
	if (m) {
		const mo = Number(m[2]), da = Number(m[3]);
		if (!valid(mo, da)) bad();
		const key = `${m[1]}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
		return { kind: 'dateKey', key, order: mo * 100 + da };
	}
	const d = raw.match(/^(\d{1,2})-(\d{1,2})$/);
	if (d) {
		const mo = Number(d[1]), da = Number(d[2]);
		if (!valid(mo, da)) bad();
		const key = `${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
		return { kind: 'monthDay', key, order: mo * 100 + da };
	}
	bad();
}

function matchDateSpec(spec, p) {
	const d = parseDateSpec(spec);
	return p[d.kind] === d.key;
}

function matchDateRange(from, to, p) {
	const a = parseDateSpec(from).order, b = parseDateSpec(to).order;
	const x = p.month * 100 + p.day;
	return a <= b ? (x >= a && x <= b) : (x >= a || x <= b);
}

export function forcedDateFromString(text) {
	if (!text) return null;
	const spec = parseDateSpec(text);
	const base = partsFromLocalDate(new Date());
	const monthDay = spec.kind === 'dateKey' ? spec.key.slice(5) : spec.key;
	const [mo, da] = monthDay.split('-').map(Number);
	let weekday = base.weekday;
	if (spec.kind === 'dateKey') {
		weekday = new Date(Number(spec.key.slice(0, 4)), mo - 1, da).getDay();
	}
	return {
		...base, month: mo, day: da, monthDay,
		dateKey: spec.kind === 'dateKey' ? spec.key : `${base.year}-${monthDay}`,
		weekday
	};
}

export function forcedPartsFromQuery({ at, date } = {}) {
	const parts = forcedDateFromString(date) || (at ? partsFromLocalDate(new Date()) : null);
	if (!parts) return null;
	if (at) parts.minute = hhmm(at);
	return parts;
}

function normalizeWhen(when) {
	if (!when) throw new Error('定时规则缺少 when');
	const date = {
		date: when.date || null,
		dates: when.dates || null,
		fromDate: when.fromDate || null,
		toDate: when.toDate || null,
		months: when.months || null,
		days: when.days || null
	};
	const hasTime = when.at != null || when.from != null || when.to != null;
	let from = 0, to = 1440, cross = false, full = false;
	if (!hasTime) {
		full = true;
	} else if (when.at != null) {
		from = hhmm(when.at);
		const dur = Number(when.durationMin ?? 60);
		if (dur >= 1440) { full = true; from = 0; to = 1440; }
		else { to = (from + dur) % 1440; cross = from >= to; }
	} else {
		from = hhmm(when.from);
		to = hhmm(when.to);
		cross = from >= to;
	}
	return { from, to, cross, full, ...date };
}

function checkWhen(win, p) {
	let dateOk = true;
	if (win.months?.length) dateOk = dateOk && win.months.includes(p.month);
	if (dateOk && win.dates?.length) dateOk = win.dates.some((d) => matchDateSpec(d, p));
	if (dateOk && win.date) dateOk = matchDateSpec(win.date, p);
	if (dateOk && win.fromDate) dateOk = matchDateRange(win.fromDate, win.toDate || win.fromDate, p);
	const okDay = (d) => !win.days || win.days.includes(d);
	let timeOk;
	if (win.full) timeOk = okDay(p.weekday);
	else if (!win.cross) timeOk = okDay(p.weekday) && p.minute >= win.from && p.minute < win.to;
	else {
		const prevDay = (p.weekday + 6) % 7;
		timeOk = (p.minute >= win.from && okDay(p.weekday))
					|| (p.minute < win.to && okDay(prevDay));
	}
	return { dateOk: !!dateOk, timeOk: !!timeOk };
}

export function nowParts(timeZone = 'Asia/Shanghai') {
	return zoneParts(new Date(), timeZone);
}

export function matchesWhen(when, parts) {
	const c = checkWhen(normalizeWhen(when), parts || nowParts());
	return c.dateOk && c.timeOk;
}

export class Schedule {
	constructor({ spec, at = null, pollMs = 60000 }) {
		this.spec = spec || {};
		this.timeZone = this.spec.timezone || 'Asia/Shanghai';
		this.pollMs = pollMs;
		this.forcedAt = at;
		this.rules = (this.spec.rules || []).map((r, i) => ({
			...r,
			id: r.id || `rule-${i}`,
			win: normalizeWhen(r.when)
		}));
		this._listeners = new Map();
		this._activeId = null;
		this._stateSig = '__unset__';
		this._currentPacks = [];
		this._timer = 0;
		this._poll = 0;
		this._running = false;
		this._summoned = false;
		this._summonMode = 'none';
		this._summonSeconds = 0;
		this._summonTimer = 0;
		this._onVisibility = () => { if (!document.hidden) this._evaluate(); };
	}

	on(name, fn) {
		if (!this._listeners.has(name)) this._listeners.set(name, new Set());
		this._listeners.get(name).add(fn);
		return this;
	}

	_emit(name, payload) {
		for (const fn of this._listeners.get(name) || []) fn(payload);
	}

	_nowParts() {
		if (this.forcedAt) return this.forcedAt;
		return zoneParts(new Date(), this.timeZone);
	}

	_check(win, p) {
		return checkWhen(win, p);
	}

	_match(win, p) {
		const c = this._check(win, p);
		return c.dateOk && c.timeOk;
	}

	getActive() {
		if (this._summoned) return null;
		const p = this._nowParts();
		return this.rules.find((r) => r.action && this._match(r.win, p)) || null;
	}

	getMatches() {
		const p = this._nowParts();
		return this.rules.filter((r) => this._match(r.win, p));
	}

	nowParts() {
		return this._nowParts();
	}

	getLinePacks() {
		const p = this._nowParts();
		const out = [];
		for (const r of this.rules) {
			if (!r.dialogue || !this._match(r.win, p)) continue;
			const d = r.dialogue;
			out.push({
				id: `schedule:${r.id}`,
				label: r.label || r.id,
				priority: Number(d.priority ?? 0),
				mode: d.mode || 'mix',
				lines: d.lines || {},
				triggers: d.triggers || null,
				variables: d.variables || null,
				hasEmotion: Object.prototype.hasOwnProperty.call(d, 'emotion'),
				...(Object.prototype.hasOwnProperty.call(d, 'emotion') ? { emotion: d.emotion } : {}),
				emotionMode: d.emotionMode || 'random',
				when: r.when
			});
		}
		return out;
	}

	explain() {
		const p = this._nowParts();
		const activeId = this._summoned ? null : (this.getActive()?.id || null);
		return this.rules.map((r) => {
			const c = this._check(r.win, p);
			return {
				id: r.id, label: r.label || r.id, when: r.when,
				matched: c.dateOk && c.timeOk, dateOk: c.dateOk, timeOk: c.timeOk,
				active: activeId === r.id,
				hasDialogue: !!r.dialogue,
				onClick: r.action?.onClick || this.spec.onClick || 'ignore'
			};
		});
	}

	setForced(parts) {
		this.forcedAt = parts || null;
		if (this._running) {
			clearTimeout(this._timer);
			clearInterval(this._poll);
			this._timer = 0;
			this._poll = 0;
			if (!this.forcedAt) {
				this._scheduleNext();
				if (this.pollMs > 0) this._poll = setInterval(() => this._evaluate(), this.pollMs);
			}
		}
		this._forceEvaluate();
		return this;
	}

	setForcedTime(input) {
		return this.setForced(forcedPartsFromQuery(input || {}));
	}
	clearForcedTime() { return this.setForced(null); }
	getForcedTime() { return this.forcedAt; }

	setPollMs(ms) {
		const n = Number(ms);
		this.pollMs = Number.isFinite(n) && n >= 0 ? n : 60000;
		if (this._running) {
			clearInterval(this._poll);
			this._poll = 0;
			if (this.pollMs > 0 && !this.forcedAt) {
				this._poll = setInterval(() => this._evaluate(), this.pollMs);
			}
		}
		return this;
	}
	_forceEvaluate() {
		this._stateSig = '__unset__';
		this._evaluate();
	}

	_summonSecondsFor(rule, action) {
		for (const v of [action?.summonSeconds, rule?.summonSeconds, this.spec.summonSeconds]) {
			const n = Number(v);
			if (v != null && v !== '' && Number.isFinite(n) && n > 0) return n;
		}
		return 6;
	}

	requestSummon(rule, action, behavior) {
		const mode = behavior || action?.onClick || this.spec.onClick || 'summon';
		const cfg = action?.summon || this.spec.summon || {};
		const seconds = this._summonSecondsFor(rule, action);
		const back = mode === 'summon_and_back';
		clearTimeout(this._summonTimer);
		this._summonTimer = 0;
		this._summoned = true;
		this._summonMode = back ? 'back' : 'stay';
		this._summonSeconds = back ? seconds : 0;
		this._emit('summon', {
			rule, action,
			behavior: mode,
			expression: cfg.expression || null,
			seconds, durationMs: seconds * 1000,
			forever: !back
		});
		this._forceEvaluate();
		if (back) this._summonTimer = setTimeout(() => this.resume(), seconds * 1000);
		return true;
	}

	resume() {
		clearTimeout(this._summonTimer);
		this._summonTimer = 0;
		this._summoned = false;
		this._summonMode = 'none';
		this._summonSeconds = 0;
		this._forceEvaluate();
		return this;
	}

	_evaluate() {
		const active = this.getActive();
		const packs = this.getLinePacks();
		const id = active?.id || null;
		const sig = `${id}|${packs.map((p) => p.id).join(',')}|${this._summoned ? this._summonMode : 'time'}`;
		if (sig === this._stateSig) return;
		this._stateSig = sig;
		this._activeId = id;
		this._currentPacks = packs;
		this._emit('change', {
			active: !!active,
			rule: active,
			action: active?.action || null,
			packs,
			at: this._nowParts(),
			reason: this._summoned ? 'summon' : 'time',
			summonMode: this._summoned ? this._summonMode : 'none'
		});
	}

	_boundaries() {
		const set = new Set();
		for (const r of this.rules) {
			set.add(r.win.from);
			set.add(r.win.to % 1440);
		}
		return [...set].filter((n) => Number.isFinite(n) && n >= 0 && n < 1440).sort((a, b) => a - b);
	}

	_scheduleNext() {
		if (this.forcedAt || !this._running) return;
		const p = zoneParts(new Date(), this.timeZone);
		const boundaries = this._boundaries();
		let delta = 1440;
		for (const b of boundaries) {
			let d = (b - p.minute + 1440) % 1440;
			if (d === 0) d = 1440;
			if (d < delta) delta = d;
		}
		const now = new Date();
		const wait = Math.max(1000, delta * 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()));
		this._timer = setTimeout(() => {
			this._evaluate();
			this._scheduleNext();
		}, wait);
	}

	start() {
		if (this._running) return this;
		this._running = true;
		this._stateSig = '__unset__';
		this._evaluate();
		if (!this.forcedAt) {
			this._scheduleNext();
			if (this.pollMs > 0) this._poll = setInterval(() => this._evaluate(), this.pollMs);
			document.addEventListener?.('visibilitychange', this._onVisibility);
		}
		return this;
	}

	stop() {
		this._running = false;
		clearTimeout(this._timer);
		clearTimeout(this._summonTimer);
		clearInterval(this._poll);
		document.removeEventListener?.('visibilitychange', this._onVisibility);
		return this;
	}
}

export function forcedAtFromString(text) {
	if (!text) return null;
	const parts = partsFromLocalDate(new Date());
	parts.minute = hhmm(text);
	return parts;
}

export class ScheduleOverlay {
	constructor(el, assetBase) {
		this.el = el;
		this.assetBase = assetBase;
		this._listeners = new Map();
		this._defaultBehavior = 'ignore';
		this.currentAction = null;
		this.currentRule = null;
		this._onClick = (event) => this.handleClick(event);
		if (this.el?.addEventListener) this.el.addEventListener('click', this._onClick);
		this.hide();
	}

	on(name, fn) {
		if (!this._listeners.has(name)) this._listeners.set(name, new Set());
		this._listeners.get(name).add(fn);
		return this;
	}
	_emit(name, payload) {
		for (const fn of this._listeners.get(name) || []) fn(payload);
	}
	setDefaultBehavior(behavior) {
		if (behavior === 'ignore' || behavior === 'summon' || behavior === 'summon_and_back') {
			this._defaultBehavior = behavior;
		}
		return this;
	}
	get currentBehavior() {
		return this.currentAction?.onClick || this._defaultBehavior;
	}

	show(action, rule = null) {
		const card = document.createElement('div');
		card.className = 'sopp_schedule_card';

		if (!this.el) return;
		while (this.el.firstChild) this.el.removeChild(this.el.firstChild);
		this.currentAction = action || {};
		this.currentRule = rule;
		const behavior = this.currentBehavior;
		this.el.setAttribute?.('data-behavior', behavior);
		if (this.el.style) this.el.style.cursor = behavior === 'ignore' ? 'default' : 'pointer';

		if (action?.art) {
			const img = document.createElement('img');
			img.src = new URL(action.art, this.assetBase).href;
			img.alt = action.text || action.caption || '替身画面';
			this.el.appendChild(img);
		}
		if (action?.text) {
			const p = document.createElement('p');
			p.className = 'sopp_schedule_text';
			p.textContent = action.text;
			card.appendChild(p);
		}
		if (action?.caption) {
			const small = document.createElement('small');
			small.className = 'sopp_schedule_caption';
			small.textContent = action.caption;
			card.appendChild(small);
		}
		const secs = action?.summonSeconds ?? this.currentRule?.summonSeconds ?? null;
		const defaultHint = behavior === 'summon'
			? '点击以喊我回来'
			: behavior === 'summon_and_back'
				? (secs ? `点击以喊我回来（${secs} 秒）` : '点击以喊我回来（但是我会跑）')
				: '';
		const hint = action?.hint || defaultHint;
		if (hint) {
			const h = document.createElement('small');
			h.className = 'sopp_schedule_hint';
			h.textContent = hint;
			card.appendChild(h);
		}
		this.el.appendChild(card);
		this.el.hidden = false;
	}

	handleClick(event) {
		if (this.el?.hidden) return;
		const payload = {
			behavior: this.currentBehavior,
			action: this.currentAction,
			rule: this.currentRule,
			event
		};
		this._emit('click', payload);
		if (payload.behavior === 'summon' || payload.behavior === 'summon_and_back') {
			this._emit('summon', payload);
		}
	}

	hide() {
		if (!this.el) return;
		while (this.el.firstChild) this.el.removeChild(this.el.firstChild);
		this.el.hidden = true;
		this.el.removeAttribute?.('data-behavior');
		this.currentAction = null;
		this.currentRule = null;
	}

	destroy() {
		if (this.el?.removeEventListener) this.el.removeEventListener('click', this._onClick);
		this._listeners.clear();
	}
}