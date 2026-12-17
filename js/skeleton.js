const f = (v) => Number(v || 0).toFixed(3);
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);

const BONE_FIELDS = ['rotation', 'dx', 'dy', 'scaleX', 'scaleY', 'flipX', 'flipY'];

function neutralState() {
	return { rotation: 0, dx: 0, dy: 0, scaleX: 1, scaleY: 1, flipX: false, flipY: false };
}

function takePatch(patch = {}) {
	const out = {};
	for (const k of BONE_FIELDS) {
		if (patch[k] === undefined) continue;
		out[k] = (k === 'flipX' || k === 'flipY')
			? !!patch[k]
			: num(patch[k], k === 'scaleX' || k === 'scaleY' ? 1 : 0);
	}
	return out;
}

export class Skeleton {
	constructor(spec = {}, { layerIds = [], canvas = { width: 400, height: 600 } } = {}) {
		this.spec = spec || {};
		this.canvas = canvas || { width: 400, height: 600 };
		this.imageLayerIds = [...layerIds];
		this.bones = new Map();
		this.groups = new Map();
		this.layerBone = new Map();
		this.layerOverrides = new Map();
		this.rootId = null;
		this._cache = new Map();
		this._build();
	}

	_build() {
		const spec = this.spec;
		const W = num(this.canvas?.width, 400);
		const H = num(this.canvas?.height, 600);
		const fallbackRoot = !Array.isArray(spec.bones)
			&& !(spec.bones && typeof spec.bones === 'object');

		let rawBones;
		if (Array.isArray(spec.bones)) {
			rawBones = spec.bones;
		} else if (spec.bones && typeof spec.bones === 'object') {
			rawBones = Object.entries(spec.bones).map(([id, b]) => ({ id, ...b }));
		} else {
			rawBones = [{ id: 'root', parent: null, pivot: [W / 2, H / 2], layers: [] }];
		}

		for (const b of rawBones) {
			const id = b.id;
			if (!id || typeof id !== 'string') throw new Error('骨骼缺少字符串 id');
			if (this.bones.has(id)) throw new Error(`骨骼 id 重复：${id}`);

			const pv = b.pivot;
			if (!Array.isArray(pv) || pv.length !== 2 || !pv.every((v) => Number.isFinite(v))) {
				throw new Error(`骨骼「${id}」必须显式声明 pivot: [x, y]`);
			}

			const node = {
				id,
				parent: b.parent ?? null,
				pivot: [pv[0], pv[1]],
				children: [],
				layers: Array.isArray(b.layers) ? [...b.layers] : [],
				label: b.label || id,
				state: { ...neutralState(), ...takePatch(b) },
				initial: null,
				action: '',
				pivotFromCanvas: fallbackRoot
			};
			node.initial = { ...node.state };
			this.bones.set(id, node);
		}

		for (const b of this.bones.values()) {
			if (b.parent && !this.bones.has(b.parent)) {
				throw new Error(`骨骼「${b.id}」的 parent「${b.parent}」不存在`);
			}
			if (b.parent) this.bones.get(b.parent).children.push(b.id);
		}

		for (const b of this.bones.values()) {
			const seen = new Set([b.id]);
			let p = b.parent;
			while (p) {
				if (seen.has(p)) throw new Error(`骨骼树存在环：${b.id} → ${p}`);
				seen.add(p);
				p = this.bones.get(p).parent;
			}
		}

		const roots = [...this.bones.values()].filter((b) => !b.parent);
		if (!roots.length) throw new Error('骨骼树没有根节点');
		this.rootId = roots[0].id;

		for (const b of this.bones.values()) {
			for (const lid of b.layers) {
				if (this.layerBone.has(lid) && this.layerBone.get(lid) !== b.id) {
					throw new Error(`层「${lid}」同时挂在「${this.layerBone.get(lid)}」与「${b.id}」上`);
				}
				this.layerBone.set(lid, b.id);
			}
		}
		for (const lid of this.imageLayerIds) {
			if (!this.layerBone.has(lid)) this.layerBone.set(lid, this.rootId);
		}
		for (const [id, ov] of Object.entries(spec.layerOverrides || {})) {
			if (ov && typeof ov === 'object') this.layerOverrides.set(id, { ...ov });
		}
		for (const [id, g] of Object.entries(spec.groups || {})) {
			const members = (g.bones || []).filter((bid) => this.bones.has(bid));
			if (!members.length) throw new Error(`骨骼分组「${id}」没有有效成员`);
			const hasPivot = Array.isArray(g.pivot) && g.pivot.length === 2 && g.pivot.every(Number.isFinite);
			const pivot = hasPivot ? [g.pivot[0], g.pivot[1]] : [W / 2, H / 2];
			const group = {
				id,
				label: g.label || id,
				mode: g.mode === 'rigid' ? 'rigid' : 'each',
				members,
				pivot,
				state: { ...neutralState(), ...takePatch(g) },
				initial: null,
				action: '',
				pivotFromCanvas: !hasPivot
			};
			group.initial = { ...group.state };
			this.groups.set(id, group);
		}

		const pose = spec.initialPose || {};
		for (const [id, p] of Object.entries(pose.bones || {})) {
			const b = this.bones.get(id);
			if (b) { Object.assign(b.state, takePatch(p)); b.initial = { ...b.state }; }
		}
		for (const [id, p] of Object.entries(pose.groups || {})) {
			const g = this.groups.get(id);
			if (g) { Object.assign(g.state, takePatch(p)); g.initial = { ...g.state }; }
		}

		this.invalidate();
	}

	_core(pivot, state, action = '') {
		const [px, py] = pivot;
		const rot = num(state.rotation, 0);
		const sx = num(state.scaleX, 1) * (state.flipX ? -1 : 1);
		const sy = num(state.scaleY, 1) * (state.flipY ? -1 : 1);
		const dx = num(state.dx, 0);
		const dy = num(state.dy, 0);
		const parts = [];
		if (dx || dy) parts.push(`translate(${f(dx)}, ${f(dy)})`);
		if (rot || sx !== 1 || sy !== 1 || action) {
			if (px || py) parts.push(`translate(${f(px)}, ${f(py)})`);
			if (rot) parts.push(`rotate(${f(rot)})`);
			if (sx !== 1 || sy !== 1) parts.push(`scale(${f(sx)}, ${f(sy)})`);
			if (action) parts.push(action);
			if (px || py) parts.push(`translate(${f(-px)}, ${f(-py)})`);
		}
		return parts.join(' ');
	}

	_groupActive(g) {
		if (g.action) return true;
		const s = g.state;
		return !!(s.rotation || s.dx || s.dy || s.scaleX !== 1 || s.scaleY !== 1 || s.flipX || s.flipY);
	}

	_groupMatrix(g) {
		return this._core(g.pivot, g.state, g.action);
	}

	worldMatrix(boneId) {
		if (this._cache.has(boneId)) return this._cache.get(boneId);
		const node = this.bones.get(boneId);
		if (!node) return '';

		const chain = [];
		let cur = node;
		let guard = 0;
		while (cur && guard++ < 64) {
			chain.unshift(cur);
			cur = cur.parent ? this.bones.get(cur.parent) : null;
		}

		const prefixes = [];
		for (const g of this.groups.values()) {
			if (g.mode !== 'rigid' || !this._groupActive(g)) continue;
			if (g.members.some((m) => chain.some((n) => n.id === m))) {
				prefixes.push(this._groupMatrix(g));
			}
		}

		const out = [
			...prefixes,
			...chain.map((n) => this._core(n.pivot, n.state, n.action))
		].filter(Boolean).join(' ');
		this._cache.set(boneId, out);
		return out;
	}

	matrixOfLayer(layerId) {
		return this.worldMatrix(this.layerBone.get(layerId) || this.rootId);
	}

	boneOfLayer(layerId) { return this.layerBone.get(layerId) || this.rootId; }
	hasNode(id) { return this.bones.has(id) || this.groups.has(id); }
	hasBone(id) { return this.bones.has(id); }
	hasGroup(id) { return this.groups.has(id); }
	pivotOf(id) {
		const n = this.bones.get(id) || this.groups.get(id);
		return n ? [...n.pivot] : null;
	}

	invalidate() { this._cache.clear(); return this; }

	setCanvas(width, height) {
		const W = num(width, this.canvas?.width || 400);
		const H = num(height, this.canvas?.height || 600);
		this.canvas = { ...(this.canvas || {}), width: W, height: H };
		const root = this.bones.get(this.rootId);
		if (root?.pivotFromCanvas) root.pivot = [W / 2, H / 2];
		for (const g of this.groups.values()) {
			if (g.pivotFromCanvas) g.pivot = [W / 2, H / 2];
		}
		this.invalidate();
		return this;
	}

	setAction(id, str) {
		const n = this.bones.get(id) || this.groups.get(id);
		if (!n) return false;
		n.action = str || '';
		this.invalidate();
		return true;
	}

	listBones() {
		return [...this.bones.values()].map((b) => ({
			id: b.id, label: b.label, parent: b.parent, pivot: [...b.pivot],
			layers: [...b.layers], children: [...b.children], state: { ...b.state }
		}));
	}

	listGroups() {
		return [...this.groups.values()].map((g) => ({
			id: g.id, label: g.label, mode: g.mode, members: [...g.members],
			pivot: [...g.pivot], state: { ...g.state }
		}));
	}

	getBoneState(id) {
		const b = this.bones.get(id);
		return b ? { ...b.state } : null;
	}

	getGroupState(id) {
		const g = this.groups.get(id);
		return g ? { ...g.state } : null;
	}

	setBone(id, patch = {}) {
		const b = this.bones.get(id);
		if (!b) return false;
		Object.assign(b.state, takePatch(patch));
		this.invalidate();
		return true;
	}

	patchBone(id, patch = {}) {
		const b = this.bones.get(id);
		if (!b) return false;
		const s = b.state;
		if (Number.isFinite(patch.rotation)) s.rotation += patch.rotation;
		if (Number.isFinite(patch.dx)) s.dx += patch.dx;
		if (Number.isFinite(patch.dy)) s.dy += patch.dy;
		if (Number.isFinite(patch.scaleX)) s.scaleX *= patch.scaleX;
		if (Number.isFinite(patch.scaleY)) s.scaleY *= patch.scaleY;
		if (patch.flipX === true) s.flipX = !s.flipX;
		if (patch.flipY === true) s.flipY = !s.flipY;
		this.invalidate();
		return true;
	}

	resetBone(id) {
		const b = this.bones.get(id);
		if (!b) return false;
		b.state = { ...b.initial };
		b.action = '';
		this.invalidate();
		return true;
	}

	setGroup(id, patch = {}) {
		const g = this.groups.get(id);
		if (!g) return false;
		if (g.mode === 'each') {
			for (const m of g.members) this.setBone(m, patch);
		} else {
			Object.assign(g.state, takePatch(patch));
			this.invalidate();
		}
		return true;
	}

	patchGroup(id, patch = {}) {
		const g = this.groups.get(id);
		if (!g) return false;
		if (g.mode === 'each') {
			for (const m of g.members) this.patchBone(m, patch);
		} else {
			const s = g.state;
			if (Number.isFinite(patch.rotation)) s.rotation += patch.rotation;
			if (Number.isFinite(patch.dx)) s.dx += patch.dx;
			if (Number.isFinite(patch.dy)) s.dy += patch.dy;
			if (Number.isFinite(patch.scaleX)) s.scaleX *= patch.scaleX;
			if (Number.isFinite(patch.scaleY)) s.scaleY *= patch.scaleY;
			if (patch.flipX === true) s.flipX = !s.flipX;
			if (patch.flipY === true) s.flipY = !s.flipY;
			this.invalidate();
		}
		return true;
	}

	resetGroup(id) {
		const g = this.groups.get(id);
		if (!g) return false;
		g.state = { ...g.initial };
		g.action = '';
		if (g.mode === 'each') for (const m of g.members) this.resetBone(m);
		this.invalidate();
		return true;
	}

	rotateBone(id, deg) { return this.patchBone(id, { rotation: deg }); }
	flipBoneX(id, on) {
		return on === undefined ? this.patchBone(id, { flipX: true }) : this.setBone(id, { flipX: !!on });
	}
	flipBoneY(id, on) {
		return on === undefined ? this.patchBone(id, { flipY: true }) : this.setBone(id, { flipY: !!on });
	}
	rotateGroup(id, deg) { return this.patchGroup(id, { rotation: deg }); }
	flipGroupX(id, on) {
		return on === undefined ? this.patchGroup(id, { flipX: true }) : this.setGroup(id, { flipX: !!on });
	}
	flipGroupY(id, on) {
		return on === undefined ? this.patchGroup(id, { flipY: true }) : this.setGroup(id, { flipY: !!on });
	}

	applyPatch(patch = {}) {
		for (const [id, p] of Object.entries(patch.bones || {})) this.setBone(id, p);
		for (const [id, p] of Object.entries(patch.groups || {})) this.setGroup(id, p);
		return this;
	}

	snapshot() {
		return {
			bones: Object.fromEntries([...this.bones].map(([id, b]) => [id, { ...b.state }])),
			groups: Object.fromEntries([...this.groups].map(([id, g]) => [id, { ...g.state }]))
		};
	}

	restore(snap) {
		if (!snap) return this;
		for (const [id, s] of Object.entries(snap.bones || {})) {
			const b = this.bones.get(id);
			if (b) { b.state = { ...b.initial, ...s }; b.action = ''; }
		}
		for (const [id, s] of Object.entries(snap.groups || {})) {
			const g = this.groups.get(id);
			if (g) { g.state = { ...g.initial, ...s }; g.action = ''; }
		}
		this.invalidate();
		return this;
	}

	resetAll() {
		for (const b of this.bones.values()) { b.state = { ...b.initial }; b.action = ''; }
		for (const g of this.groups.values()) { g.state = { ...g.initial }; g.action = ''; }
		this.invalidate();
		return this;
	}

	describe() {
		return {
			rootId: this.rootId,
			bones: this.listBones(),
			groups: this.listGroups(),
			layerBone: Object.fromEntries(this.layerBone),
			transforms: Object.fromEntries([...this.layerBone.keys()]
				.map((id) => [id, this.matrixOfLayer(id)]))
		};
	}
}